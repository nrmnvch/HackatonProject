// Database schema (SQLite). Applied as versioned migrations by database.js.
//
// Source of truth for stock:
//   products.physical_stock  — units physically in the warehouse
//   products.reserved_qty    — counter of units promised to active orders
// The counter is always changed in the same transaction as the order line /
// reservation rows it summarises, and the independent reference checker
// verifies counter == SUM(active remaining reservations) after every operation.
//
// `strict` adds the defence-in-depth constraint reserved_qty <= physical_stock.
// The comparative experiment runs ALL modes (A, B and C) against the baseline
// schema without that constraint, so Mode C's correctness has to come from its
// transaction and locking logic, not from the database rejecting an oversell.

export const ORDER_STATUSES = [
  'DRAFT',
  'RESERVED',
  'PARTIALLY_FULFILLED',
  'FULFILLED',
  'CANCELLED',
  'REJECTED',
];

export function migrations({ strict = true } = {}) {
  const statusList = ORDER_STATUSES.map((s) => `'${s}'`).join(',');
  return [
    {
      version: 1,
      name: 'initial schema',
      sql: `
CREATE TABLE products (
  sku            TEXT    PRIMARY KEY CHECK (length(sku) BETWEEN 1 AND 32),
  name           TEXT    NOT NULL CHECK (length(name) > 0),
  physical_stock INTEGER NOT NULL CHECK (physical_stock >= 0),
  reserved_qty   INTEGER NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  price_kzt      INTEGER NOT NULL CHECK (price_kzt >= 0),
  updated_at     TEXT    NOT NULL
  ${strict ? ', CHECK (reserved_qty <= physical_stock)' : ''}
);

CREATE TABLE orders (
  id               TEXT    PRIMARY KEY,
  seq              INTEGER NOT NULL UNIQUE,
  status           TEXT    NOT NULL CHECK (status IN (${statusList})),
  manager          TEXT    NOT NULL,
  total_kzt        INTEGER NOT NULL CHECK (total_kzt >= 0),
  rejection_reason TEXT,
  request_key      TEXT,
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL,
  confirmed_at     TEXT,
  cancelled_at     TEXT
);
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_orders_created ON orders(created_at);

CREATE TABLE order_items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id       TEXT    NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sku            TEXT    NOT NULL REFERENCES products(sku),
  ordered_qty    INTEGER NOT NULL CHECK (ordered_qty > 0),
  unit_price_kzt INTEGER NOT NULL CHECK (unit_price_kzt >= 0),
  fulfilled_qty  INTEGER NOT NULL DEFAULT 0 CHECK (fulfilled_qty >= 0),
  released_qty   INTEGER NOT NULL DEFAULT 0 CHECK (released_qty >= 0),
  CHECK (fulfilled_qty + released_qty <= ordered_qty),
  UNIQUE (order_id, sku)
);
CREATE INDEX idx_order_items_sku ON order_items(sku);

-- One row per reserved order line. ACTIVE while units are held,
-- CONSUMED when fully issued, RELEASED when the remainder was released.
CREATE TABLE inventory_reservations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      TEXT    NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_item_id INTEGER NOT NULL UNIQUE REFERENCES order_items(id) ON DELETE CASCADE,
  sku           TEXT    NOT NULL REFERENCES products(sku),
  reserved_qty  INTEGER NOT NULL CHECK (reserved_qty > 0),
  status        TEXT    NOT NULL CHECK (status IN ('ACTIVE','CONSUMED','RELEASED')),
  created_at    TEXT    NOT NULL,
  closed_at     TEXT
);
CREATE INDEX idx_reservations_sku_status ON inventory_reservations(sku, status);

-- One row per business operation (confirm, fulfil, cancel, reject, ...).
CREATE TABLE operations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  type        TEXT    NOT NULL,
  outcome     TEXT    NOT NULL CHECK (outcome IN ('SUCCESS','REJECTED','NOOP')),
  order_id    TEXT    REFERENCES orders(id) ON DELETE CASCADE,
  manager     TEXT,
  request_key TEXT,
  message     TEXT,
  created_at  TEXT    NOT NULL
);
CREATE INDEX idx_operations_order ON operations(order_id);
CREATE INDEX idx_operations_request_key ON operations(request_key);

-- Audit log: every change to physical stock or reservations.
CREATE TABLE inventory_movements (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id    INTEGER NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
  order_id        TEXT    REFERENCES orders(id) ON DELETE CASCADE,
  order_item_id   INTEGER REFERENCES order_items(id) ON DELETE CASCADE,
  sku             TEXT    NOT NULL REFERENCES products(sku),
  movement_type   TEXT    NOT NULL CHECK (movement_type IN ('SEED','RESERVE','RELEASE','FULFILL')),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  physical_before INTEGER NOT NULL,
  physical_after  INTEGER NOT NULL,
  reserved_before INTEGER NOT NULL,
  reserved_after  INTEGER NOT NULL,
  created_at      TEXT    NOT NULL
);
CREATE INDEX idx_movements_order ON inventory_movements(order_id);
CREATE INDEX idx_movements_sku ON inventory_movements(sku);

CREATE TABLE idempotency_requests (
  idempotency_key TEXT    PRIMARY KEY CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  operation       TEXT    NOT NULL,
  request_hash    TEXT    NOT NULL,
  response_status INTEGER NOT NULL,
  response_body   TEXT    NOT NULL,
  order_id        TEXT    REFERENCES orders(id) ON DELETE CASCADE,
  created_at      TEXT    NOT NULL
);
`,
    },
    {
      version: 2,
      name: 'managers, thresholds, alerts, order timeline, experiment records, append-only audit',
      // Preserves all v1 data: columns are added, inventory_movements is
      // rebuilt by copying every row.
      sql: `
ALTER TABLE products ADD COLUMN low_stock_threshold INTEGER NOT NULL DEFAULT 1 CHECK (low_stock_threshold >= 0);

CREATE TABLE managers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT    NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 64),
  created_at     TEXT    NOT NULL,
  last_active_at TEXT
);
INSERT INTO managers (name, created_at)
  SELECT manager, MIN(created_at) FROM (
    SELECT manager, created_at FROM orders
    UNION ALL SELECT manager, created_at FROM operations WHERE manager IS NOT NULL
  ) GROUP BY manager;
INSERT OR IGNORE INTO managers (name, created_at) VALUES
  ('Manager X', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Manager Y', strftime('%Y-%m-%dT%H:%M:%fZ','now'));

ALTER TABLE orders ADD COLUMN manager_id INTEGER REFERENCES managers(id);
UPDATE orders SET manager_id = (SELECT id FROM managers m WHERE m.name = orders.manager);
ALTER TABLE operations ADD COLUMN manager_id INTEGER REFERENCES managers(id);
UPDATE operations SET manager_id = (SELECT id FROM managers m WHERE m.name = operations.manager);
CREATE INDEX idx_orders_manager ON orders(manager_id);
CREATE INDEX idx_operations_manager ON operations(manager_id);
CREATE INDEX idx_operations_created ON operations(created_at);
CREATE INDEX idx_operations_type ON operations(type, outcome);

-- Guard flag: only an explicit full database reset may purge audit rows.
CREATE TABLE system_flags (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
INSERT INTO system_flags (name, value) VALUES ('allow_audit_purge', 0);

-- Rebuild movements to allow ADJUST (scenario reset / stock correction).
CREATE TABLE inventory_movements_v2 (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id    INTEGER NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
  order_id        TEXT    REFERENCES orders(id) ON DELETE CASCADE,
  order_item_id   INTEGER REFERENCES order_items(id) ON DELETE CASCADE,
  sku             TEXT    NOT NULL REFERENCES products(sku),
  movement_type   TEXT    NOT NULL CHECK (movement_type IN ('SEED','RESERVE','RELEASE','FULFILL','ADJUST')),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  physical_before INTEGER NOT NULL,
  physical_after  INTEGER NOT NULL,
  reserved_before INTEGER NOT NULL,
  reserved_after  INTEGER NOT NULL,
  created_at      TEXT    NOT NULL
);
INSERT INTO inventory_movements_v2 SELECT * FROM inventory_movements;
DROP TABLE inventory_movements;
ALTER TABLE inventory_movements_v2 RENAME TO inventory_movements;
CREATE INDEX idx_movements_order ON inventory_movements(order_id);
CREATE INDEX idx_movements_sku ON inventory_movements(sku);
CREATE INDEX idx_movements_created ON inventory_movements(created_at);
CREATE INDEX idx_movements_operation ON inventory_movements(operation_id);

-- Persistent, chronological order timeline.
CREATE TABLE order_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     TEXT    NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  operation_id INTEGER REFERENCES operations(id) ON DELETE CASCADE,
  event_type   TEXT    NOT NULL CHECK (event_type IN (
                 'ORDER_CREATED','ORDER_UPDATED','RESERVATION_REQUESTED','RESERVATION_CONFIRMED',
                 'RESERVATION_REJECTED','PARTIAL_FULFILLMENT','FULL_FULFILLMENT','FULFILLMENT_REJECTED',
                 'ORDER_CANCELLED','CANCEL_NOOP','IDEMPOTENT_RETRY')),
  manager_id   INTEGER REFERENCES managers(id),
  manager      TEXT,
  request_key  TEXT,
  description  TEXT    NOT NULL,
  data         TEXT,
  created_at   TEXT    NOT NULL
);
CREATE INDEX idx_order_events_order ON order_events(order_id, id);

CREATE TABLE stock_alerts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sku             TEXT    NOT NULL REFERENCES products(sku) ON DELETE CASCADE,
  alert_type      TEXT    NOT NULL CHECK (alert_type IN ('LOW_STOCK','OUT_OF_STOCK','RESERVATION_REJECTED')),
  severity        TEXT    NOT NULL CHECK (severity IN ('INFO','WARNING','CRITICAL')),
  status          TEXT    NOT NULL CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  available_qty   INTEGER NOT NULL,
  threshold       INTEGER NOT NULL,
  requested_qty   INTEGER,
  order_id        TEXT    REFERENCES orders(id) ON DELETE SET NULL,
  occurrences     INTEGER NOT NULL DEFAULT 1 CHECK (occurrences >= 1),
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL,
  acknowledged_at TEXT,
  acknowledged_by TEXT,
  resolved_at     TEXT
);
-- At most one unresolved alert per SKU and condition.
CREATE UNIQUE INDEX ux_alerts_unresolved ON stock_alerts(sku, alert_type) WHERE status <> 'RESOLVED';
CREATE INDEX idx_alerts_status ON stock_alerts(status, created_at);

CREATE TABLE experiment_batches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT    NOT NULL CHECK (kind IN ('SINGLE','COMPARATIVE')),
  pause_ms    INTEGER NOT NULL CHECK (pause_ms >= 0),
  initial_stock TEXT  NOT NULL,
  started_at  TEXT    NOT NULL,
  finished_at TEXT    NOT NULL,
  duration_ms INTEGER NOT NULL,
  total_runs  INTEGER NOT NULL,
  correct_runs INTEGER NOT NULL,
  started_by  TEXT
);
CREATE TABLE experiment_runs (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id                INTEGER NOT NULL REFERENCES experiment_batches(id) ON DELETE CASCADE,
  scenario_id             TEXT    NOT NULL,
  scenario_name           TEXT    NOT NULL,
  mode                    TEXT    NOT NULL CHECK (mode IN ('A','B','C')),
  schedule                TEXT    NOT NULL CHECK (schedule IN ('X_BEFORE_Y','Y_BEFORE_X','CONCURRENT')),
  pause_ms                INTEGER NOT NULL,
  started_at              TEXT    NOT NULL,
  finished_at             TEXT    NOT NULL,
  duration_ms             INTEGER NOT NULL,
  x_request               TEXT    NOT NULL,
  y_request               TEXT    NOT NULL,
  initial_inventory       TEXT    NOT NULL,
  final_inventory         TEXT    NOT NULL,
  expected                TEXT    NOT NULL,
  actual                  TEXT    NOT NULL,
  step_results            TEXT    NOT NULL,
  successful_reservations INTEGER NOT NULL,
  rejected_reservations   INTEGER NOT NULL,
  oversold_units          INTEGER NOT NULL,
  duplicate_modifications INTEGER NOT NULL,
  matches_reference_model INTEGER NOT NULL CHECK (matches_reference_model IN (0,1)),
  consistency_ok          INTEGER NOT NULL CHECK (consistency_ok IN (0,1)),
  correct                 INTEGER NOT NULL CHECK (correct IN (0,1)),
  violations              TEXT    NOT NULL
);
CREATE INDEX idx_experiment_runs_batch ON experiment_runs(batch_id);
CREATE TABLE experiment_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     INTEGER NOT NULL REFERENCES experiment_runs(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  actor      TEXT    NOT NULL,
  step       INTEGER,
  event_type TEXT    NOT NULL,
  at         TEXT    NOT NULL,
  offset_ms  REAL    NOT NULL,
  detail     TEXT,
  UNIQUE (run_id, seq)
);

-- Audit records are append-only through the application.
CREATE TRIGGER trg_movements_no_update BEFORE UPDATE ON inventory_movements
BEGIN SELECT RAISE(ABORT, 'AUDIT_APPEND_ONLY: inventory movements cannot be modified'); END;
CREATE TRIGGER trg_movements_no_delete BEFORE DELETE ON inventory_movements
WHEN (SELECT value FROM system_flags WHERE name = 'allow_audit_purge') = 0
BEGIN SELECT RAISE(ABORT, 'AUDIT_APPEND_ONLY: inventory movements cannot be deleted'); END;
CREATE TRIGGER trg_order_events_no_update BEFORE UPDATE ON order_events
BEGIN SELECT RAISE(ABORT, 'AUDIT_APPEND_ONLY: order events cannot be modified'); END;
CREATE TRIGGER trg_order_events_no_delete BEFORE DELETE ON order_events
WHEN (SELECT value FROM system_flags WHERE name = 'allow_audit_purge') = 0
BEGIN SELECT RAISE(ABORT, 'AUDIT_APPEND_ONLY: order events cannot be deleted'); END;
`,
    },
  ];
}
