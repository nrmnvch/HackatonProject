// Read models: dashboard, audit log, reservations, alerts, managers, analytics.
// Every number here is computed from persisted rows — nothing is cached or invented.
import { isoOrUndefined, paging } from '../domain/validation.js';
import { validationError } from '../domain/errors.js';
import { movementDto, stockState } from './inventory-service.js';

const plain = (r) => ({ ...r });

export class Queries {
  constructor(db) {
    this.db = db;
  }

  products() {
    return this.db.prepare('SELECT * FROM products ORDER BY sku').all().map((p) => ({
      sku: p.sku,
      name: p.name,
      physicalStock: p.physical_stock,
      reservedQty: p.reserved_qty,
      availableQty: p.physical_stock - p.reserved_qty,
      priceKzt: p.price_kzt,
      lowStockThreshold: p.low_stock_threshold,
      stockState: stockState(p),
      updatedAt: p.updated_at,
    }));
  }

  /** Latest operations; `type` optionally narrows to a comma-separated list of operation types. */
  operations({ limit = 20, type } = {}) {
    const lim = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 500);
    const types = typeof type === 'string' && type ? type.split(',').map((x) => x.trim()).filter(Boolean) : [];
    const where = types.length ? `WHERE type IN (${types.map(() => '?').join(',')})` : '';
    return this.db.prepare(`SELECT * FROM operations ${where} ORDER BY id DESC LIMIT ?`).all(...types, lim).map((o) => ({
      id: o.id,
      type: o.type,
      outcome: o.outcome,
      orderId: o.order_id,
      manager: o.manager,
      idempotencyKey: o.request_key,
      message: o.message,
      createdAt: o.created_at,
    }));
  }

  dashboard() {
    const products = this.products();
    const sum = (f) => products.reduce((s, p) => s + p[f], 0);
    const counts = Object.fromEntries(this.db.prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').all().map((r) => [r.status, r.n]));
    const pending = this.db
      .prepare(
        `SELECT COUNT(*) AS lines, COALESCE(SUM(i.ordered_qty - i.fulfilled_qty - i.released_qty), 0) AS units
           FROM inventory_reservations r JOIN order_items i ON i.id = r.order_item_id WHERE r.status = 'ACTIVE'`,
      )
      .get();
    const recentOrders = this.db
      .prepare('SELECT id, status, manager, total_kzt, created_at, updated_at FROM orders ORDER BY seq DESC LIMIT 8')
      .all()
      .map((o) => ({ id: o.id, status: o.status, manager: o.manager, totalKzt: o.total_kzt, createdAt: o.created_at, updatedAt: o.updated_at }));
    return {
      totals: {
        products: products.length,
        physicalStock: sum('physicalStock'),
        reservedQty: sum('reservedQty'),
        availableQty: sum('availableQty'),
        inventoryValueKzt: products.reduce((s, p) => s + p.physicalStock * p.priceKzt, 0),
        activeOrders: (counts.RESERVED || 0) + (counts.PARTIALLY_FULFILLED || 0),
        pendingReservationLines: pending.lines,
        pendingReservationUnits: pending.units,
        fulfilledOrders: counts.FULFILLED || 0,
        cancelledOrders: counts.CANCELLED || 0,
        rejectedOrders: counts.REJECTED || 0,
        draftOrders: counts.DRAFT || 0,
        lowStockProducts: products.filter((p) => p.stockState !== 'OK').length,
        openAlerts: this.db.prepare(`SELECT COUNT(*) AS n FROM stock_alerts WHERE status <> 'RESOLVED'`).get().n,
      },
      orderCounts: counts,
      products,
      lowStock: products.filter((p) => p.stockState !== 'OK'),
      alerts: this.alerts({ status: 'UNRESOLVED', pageSize: 5 }).items,
      recentOperations: this.operations({ limit: 10 }),
      recentMovements: this.audit({ pageSize: 8, excludeSeed: true }).items,
      recentOrders,
      recentReservations: this.reservations({ pageSize: 6 }).items,
    };
  }

  // ─────────────────────────────── audit ───────────────────────────────

  auditWhere({ q, sku, manager, type, operationType, orderId, status, from, to, excludeSeed } = {}) {
    const where = [];
    const args = [];
    const add = (sql, ...a) => {
      where.push(sql);
      args.push(...a);
    };
    if (sku) add('m.sku = ?', sku);
    if (manager) add('o.manager = ?', manager);
    if (type) add('m.movement_type = ?', type);
    if (operationType) add('o.type = ?', operationType);
    if (orderId) add('m.order_id = ?', orderId);
    if (status) add('o.outcome = ?', status);
    const f = isoOrUndefined(from, 'from');
    const t = isoOrUndefined(to, 'to');
    if (f) add('m.created_at >= ?', f);
    if (t) add('m.created_at <= ?', t);
    if (excludeSeed) add(`m.movement_type <> 'SEED'`);
    if (q) {
      const like = `%${q}%`;
      add(
        `(m.sku LIKE ? OR m.order_id LIKE ? OR o.manager LIKE ? OR o.request_key LIKE ? OR o.type LIKE ? OR m.movement_type LIKE ?
          OR CAST(m.id AS TEXT) = ? OR ('OP-' || o.id) = ?)`,
        like, like, like, like, like, like, q, q.toUpperCase(),
      );
    }
    return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
  }

  static AUDIT_SORT = {
    id: 'm.id',
    createdAt: 'm.created_at',
    sku: 'm.sku',
    type: 'm.movement_type',
    quantity: 'm.quantity',
    manager: 'o.manager',
    orderId: 'm.order_id',
  };

  audit(params = {}) {
    const { sql, args } = this.auditWhere(params);
    const col = Queries.AUDIT_SORT[params.sort] ?? 'm.id';
    const dir = String(params.dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const pg = paging(params, { defaultSize: 25, maxSize: 500 });
    const base = `FROM inventory_movements m JOIN operations o ON o.id = m.operation_id ${sql}`;
    const total = this.db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...args).n;
    const items = this.db
      .prepare(`SELECT m.*, o.type AS operation_type, o.manager, o.request_key, o.outcome ${base} ORDER BY ${col} ${dir}, m.id ${dir} LIMIT ? OFFSET ?`)
      .all(...args, pg.limit, pg.offset)
      .map(movementDto);
    return { items, total, page: pg.page, pageSize: pg.pageSize };
  }

  auditAll(params = {}) {
    const { sql, args } = this.auditWhere(params);
    return this.db
      .prepare(
        `SELECT m.*, o.type AS operation_type, o.manager, o.request_key, o.outcome
           FROM inventory_movements m JOIN operations o ON o.id = m.operation_id ${sql} ORDER BY m.id`,
      )
      .all(...args)
      .map(movementDto);
  }

  auditFacets() {
    return {
      managers: this.db.prepare(`SELECT DISTINCT manager FROM operations WHERE manager IS NOT NULL ORDER BY manager`).all().map((r) => r.manager),
      types: ['SEED', 'RESERVE', 'RELEASE', 'FULFILL', 'ADJUST'],
    };
  }

  // ──────────────────────────── reservations ────────────────────────────

  reservations({ status, sku, manager, page, pageSize } = {}) {
    const where = [];
    const args = [];
    if (status) {
      where.push('r.status = ?');
      args.push(status);
    }
    if (sku) {
      where.push('r.sku = ?');
      args.push(sku);
    }
    if (manager) {
      where.push('o.manager = ?');
      args.push(manager);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pg = paging({ page, pageSize }, { defaultSize: 25 });
    const base = `FROM inventory_reservations r JOIN order_items i ON i.id = r.order_item_id JOIN orders o ON o.id = r.order_id JOIN products p ON p.sku = r.sku ${w}`;
    const total = this.db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...args).n;
    const items = this.db
      .prepare(
        `SELECT r.*, i.ordered_qty, i.fulfilled_qty, i.released_qty, o.status AS order_status, o.manager, p.name ${base}
          ORDER BY r.id DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, pg.limit, pg.offset)
      .map((r) => ({
        id: r.id,
        orderId: r.order_id,
        orderStatus: r.order_status,
        sku: r.sku,
        name: r.name,
        manager: r.manager,
        reservedQty: r.reserved_qty,
        fulfilledQty: r.fulfilled_qty,
        releasedQty: r.released_qty,
        remainingQty: r.status === 'ACTIVE' ? r.ordered_qty - r.fulfilled_qty - r.released_qty : 0,
        status: r.status,
        createdAt: r.created_at,
        closedAt: r.closed_at,
      }));
    const summary = Object.fromEntries(this.db.prepare('SELECT status, COUNT(*) AS n FROM inventory_reservations GROUP BY status').all().map((r) => [r.status, r.n]));
    return { items, total, page: pg.page, pageSize: pg.pageSize, summary };
  }

  // ─────────────────────────────── alerts ───────────────────────────────

  alerts({ status, severity, sku, page, pageSize } = {}) {
    const where = [];
    const args = [];
    if (status === 'UNRESOLVED') where.push(`a.status <> 'RESOLVED'`);
    else if (status) {
      where.push('a.status = ?');
      args.push(status);
    }
    if (severity) {
      where.push('a.severity = ?');
      args.push(severity);
    }
    if (sku) {
      where.push('a.sku = ?');
      args.push(sku);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pg = paging({ page, pageSize }, { defaultSize: 25 });
    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM stock_alerts a ${w}`).get(...args).n;
    const items = this.db
      .prepare(
        `SELECT a.*, p.name, p.physical_stock - p.reserved_qty AS current_available, p.low_stock_threshold AS current_threshold
           FROM stock_alerts a JOIN products p ON p.sku = a.sku ${w}
          ORDER BY CASE a.status WHEN 'OPEN' THEN 0 WHEN 'ACKNOWLEDGED' THEN 1 ELSE 2 END,
                   CASE a.severity WHEN 'CRITICAL' THEN 0 WHEN 'WARNING' THEN 1 ELSE 2 END, a.updated_at DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...args, pg.limit, pg.offset)
      .map((a) => ({
        id: a.id,
        sku: a.sku,
        name: a.name,
        type: a.alert_type,
        severity: a.severity,
        status: a.status,
        availableQty: a.available_qty,
        threshold: a.threshold,
        requestedQty: a.requested_qty,
        currentAvailable: a.current_available,
        currentThreshold: a.current_threshold,
        orderId: a.order_id,
        occurrences: a.occurrences,
        createdAt: a.created_at,
        updatedAt: a.updated_at,
        acknowledgedAt: a.acknowledged_at,
        acknowledgedBy: a.acknowledged_by,
        resolvedAt: a.resolved_at,
      }));
    const counts = Object.fromEntries(this.db.prepare('SELECT status, COUNT(*) AS n FROM stock_alerts GROUP BY status').all().map((r) => [r.status, r.n]));
    return { items, total, page: pg.page, pageSize: pg.pageSize, counts };
  }

  // ────────────────────────────── managers ──────────────────────────────

  managers() {
    return this.db
      .prepare(
        `SELECT m.*,
           (SELECT COUNT(*) FROM orders o WHERE o.manager_id = m.id) AS orders,
           (SELECT COUNT(*) FROM orders o WHERE o.manager_id = m.id AND o.status IN ('RESERVED','PARTIALLY_FULFILLED')) AS active_orders,
           (SELECT COUNT(*) FROM operations p WHERE p.manager_id = m.id) AS operations,
           (SELECT COUNT(*) FROM operations p WHERE p.manager_id = m.id AND p.type = 'CONFIRM' AND p.outcome = 'SUCCESS') AS reservations,
           (SELECT COUNT(*) FROM operations p WHERE p.manager_id = m.id AND p.type = 'CONFIRM' AND p.outcome = 'REJECTED') AS rejections,
           (SELECT MAX(created_at) FROM operations p WHERE p.manager_id = m.id) AS last_operation_at
         FROM managers m WHERE m.name <> 'system' ORDER BY m.name`,
      )
      .all()
      .map((m) => ({
        id: m.id,
        name: m.name,
        createdAt: m.created_at,
        lastActiveAt: m.last_operation_at ?? m.last_active_at,
        orders: m.orders,
        activeOrders: m.active_orders,
        operations: m.operations,
        reservations: m.reservations,
        rejections: m.rejections,
      }));
  }

  // ────────────────────────────── analytics ──────────────────────────────

  analytics({ from, to } = {}) {
    const f = isoOrUndefined(from, 'from') ?? '0000';
    const t = isoOrUndefined(to, 'to') ?? '9999';
    if (f > t) throw validationError('from must be before to', { reason: 'DATE_RANGE_INVALID' });
    const range = this.db
      .prepare(`SELECT MIN(created_at) AS a, MAX(created_at) AS b FROM operations WHERE type <> 'SEED' AND created_at BETWEEN ? AND ?`)
      .get(f, t);
    const spanMs = range.a ? Date.parse(range.b) - Date.parse(range.a) : 0;
    const bucket = spanMs <= 3 * 3600e3 ? { len: 16, unit: 'minute' } : spanMs <= 4 * 86400e3 ? { len: 13, unit: 'hour' } : { len: 10, unit: 'day' };

    const movementTotals = (type) =>
      this.db
        .prepare(
          `SELECT m.sku, p.name, SUM(m.quantity) AS units, COUNT(DISTINCT m.order_id) AS orders
             FROM inventory_movements m JOIN products p ON p.sku = m.sku
            WHERE m.movement_type = ? AND m.created_at BETWEEN ? AND ? GROUP BY m.sku ORDER BY units DESC, m.sku`,
        )
        .all(type, f, t)
        .map(plain);

    const rejected = this.db
      .prepare(
        `SELECT s.value ->> 'sku' AS sku, p.name, COUNT(*) AS rejections,
                SUM(s.value ->> 'shortage') AS short_units, SUM(s.value ->> 'requested') AS requested_units
           FROM orders o, json_each(o.rejection_reason, '$.shortages') s JOIN products p ON p.sku = (s.value ->> 'sku')
          WHERE o.status = 'REJECTED' AND o.updated_at BETWEEN ? AND ?
          GROUP BY 1 ORDER BY rejections DESC, short_units DESC`,
      )
      .all(f, t)
      .map(plain);

    const movementHistory = this.db
      .prepare(
        `SELECT substr(created_at, 1, ${bucket.len}) AS bucket, movement_type AS type, SUM(quantity) AS units, COUNT(*) AS movements
           FROM inventory_movements WHERE movement_type <> 'SEED' AND created_at BETWEEN ? AND ? GROUP BY 1, 2 ORDER BY 1`,
      )
      .all(f, t)
      .map(plain);

    const reservationTrend = this.db
      .prepare(
        `SELECT substr(created_at, 1, ${bucket.len}) AS bucket,
                SUM(outcome = 'SUCCESS') AS confirmed, SUM(outcome = 'REJECTED') AS rejected
           FROM operations WHERE type = 'CONFIRM' AND created_at BETWEEN ? AND ? GROUP BY 1 ORDER BY 1`,
      )
      .all(f, t)
      .map(plain);

    const orders = this.db
      .prepare(`SELECT status, COUNT(*) AS n FROM orders WHERE created_at BETWEEN ? AND ? GROUP BY status`)
      .all(f, t);
    const byStatus = Object.fromEntries(orders.map((r) => [r.status, r.n]));
    const accepted = (byStatus.RESERVED || 0) + (byStatus.PARTIALLY_FULFILLED || 0) + (byStatus.FULFILLED || 0) + (byStatus.CANCELLED || 0);

    const confirms = this.db
      .prepare(`SELECT SUM(outcome = 'SUCCESS') AS ok, SUM(outcome = 'REJECTED') AS rejected FROM operations WHERE type = 'CONFIRM' AND created_at BETWEEN ? AND ?`)
      .get(f, t);
    const ok = confirms.ok || 0;
    const rej = confirms.rejected || 0;

    // Available stock after every change, per SKU (starts from the state before the range).
    const availability = this.db
      .prepare(
        `SELECT sku, created_at AS at, physical_after - reserved_after AS available, physical_after AS physical, reserved_after AS reserved
           FROM inventory_movements WHERE created_at BETWEEN ? AND ? ORDER BY id`,
      )
      .all(f, t)
      .map(plain);

    const managerActivity = this.db
      .prepare(
        `SELECT manager, type, outcome, COUNT(*) AS n FROM operations
          WHERE manager IS NOT NULL AND manager <> 'system' AND created_at BETWEEN ? AND ? GROUP BY 1, 2, 3 ORDER BY manager`,
      )
      .all(f, t)
      .map(plain);
    const managers = {};
    for (const r of managerActivity) {
      const m = (managers[r.manager] ??= { manager: r.manager, reservations: 0, rejections: 0, fulfilments: 0, cancellations: 0, other: 0, total: 0 });
      if (r.type === 'CONFIRM') r.outcome === 'SUCCESS' ? (m.reservations += r.n) : (m.rejections += r.n);
      else if (r.type === 'FULFILL' && r.outcome === 'SUCCESS') m.fulfilments += r.n;
      else if (r.type === 'CANCEL' && r.outcome === 'SUCCESS') m.cancellations += r.n;
      else m.other += r.n;
      m.total += r.n;
    }

    return {
      range: { from: f === '0000' ? null : f, to: t === '9999' ? null : t, firstActivity: range.a, lastActivity: range.b, bucket: bucket.unit },
      topReserved: movementTotals('RESERVE'),
      topRejected: rejected,
      topFulfilled: movementTotals('FULFILL'),
      topCancelled: movementTotals('RELEASE'),
      movementHistory,
      reservationTrend,
      orderStatus: byStatus,
      completion: {
        fulfilled: byStatus.FULFILLED || 0,
        accepted,
        rate: accepted ? (byStatus.FULFILLED || 0) / accepted : null,
      },
      reservationRates: { confirmed: ok, rejected: rej, successRate: ok + rej ? ok / (ok + rej) : null, rejectionRate: ok + rej ? rej / (ok + rej) : null },
      availability,
      managerActivity: Object.values(managers).sort((a, b) => b.total - a.total),
    };
  }
}
