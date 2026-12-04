// Feature tests: migration, append-only audit, alerts, timeline, scenario
// reset, audit queries, analytics, managers, reservations, dashboard.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { freshService, expectStock, assertConsistent, tempDbPath, SEED } from './helpers.js';
import { openDatabase, migrate, schemaVersion } from '../src/db/database.js';
import { Queries } from '../src/services/queries.js';
import { checkInventory } from '../src/checker/reference-checker.js';
import { toCsv } from '../src/util/csv.js';

const confirm = (service, lines, key, manager = 'Manager X') => service.confirmNewOrder({ lines, manager, idempotencyKey: key });
const alertsOf = (db) => db.prepare('SELECT sku, alert_type AS type, severity, status, available_qty AS available, occurrences FROM stock_alerts ORDER BY id').all().map((r) => ({ ...r }));

describe('migration v1 → v2', () => {
  test('existing v1 data is preserved and linked to managers', () => {
    const db = openDatabase(tempDbPath('migr'));
    migrate(db, { upTo: 1 });
    assert.equal(schemaVersion(db), 1);
    const ts = '2026-12-01T10:00:00.000Z';
    db.exec(`
      INSERT INTO products VALUES ('N1','Notebook',5,4,1200,'${ts}'), ('P1','Pen set',3,0,800,'${ts}');
      INSERT INTO orders (id, seq, status, manager, total_kzt, created_at, updated_at) VALUES ('ORD-00001',1,'RESERVED','Manager Q',4800,'${ts}','${ts}');
      INSERT INTO order_items (order_id, sku, ordered_qty, unit_price_kzt) VALUES ('ORD-00001','N1',4,1200);
      INSERT INTO inventory_reservations (order_id, order_item_id, sku, reserved_qty, status, created_at) VALUES ('ORD-00001',1,'N1',4,'ACTIVE','${ts}');
      INSERT INTO operations (type, outcome, manager, created_at) VALUES ('SEED','SUCCESS','system','${ts}');
      INSERT INTO operations (type, outcome, order_id, manager, request_key, created_at) VALUES ('CONFIRM','SUCCESS','ORD-00001','Manager Q','k1','${ts}');
      INSERT INTO inventory_movements (operation_id, sku, movement_type, quantity, physical_before, physical_after, reserved_before, reserved_after, created_at)
        VALUES (1,'N1','SEED',5,0,5,0,0,'${ts}'), (1,'P1','SEED',3,0,3,0,0,'${ts}');
      INSERT INTO inventory_movements (operation_id, order_id, order_item_id, sku, movement_type, quantity, physical_before, physical_after, reserved_before, reserved_after, created_at)
        VALUES (2,'ORD-00001',1,'N1','RESERVE',4,5,5,0,4,'${ts}');`);
    migrate(db);
    assert.equal(schemaVersion(db), 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory_movements').get().n, 3);
    assert.deepEqual({ ...db.prepare('SELECT physical_stock, reserved_qty, low_stock_threshold FROM products WHERE sku = ?').get('N1') }, {
      physical_stock: 5,
      reserved_qty: 4,
      low_stock_threshold: 1,
    });
    const order = db.prepare('SELECT o.manager, m.name FROM orders o JOIN managers m ON m.id = o.manager_id').get();
    assert.equal(order.name, 'Manager Q');
    assert.deepEqual(db.prepare('SELECT name FROM managers ORDER BY name').all().map((r) => r.name), ['Manager Q', 'Manager X', 'Manager Y', 'system']);
    assert.equal(checkInventory(db).ok, true, JSON.stringify(checkInventory(db).violations));
    migrate(db); // idempotent
    assert.equal(schemaVersion(db), 2);
  });
});

describe('append-only audit', () => {
  test('movements and order events cannot be updated or deleted', () => {
    const { service, db } = freshService();
    confirm(service, [{ sku: 'N1', quantity: 1 }], 'k');
    assert.throws(() => db.exec('UPDATE inventory_movements SET quantity = 99'), /AUDIT_APPEND_ONLY/);
    assert.throws(() => db.exec('DELETE FROM inventory_movements'), /AUDIT_APPEND_ONLY/);
    assert.throws(() => db.exec('UPDATE order_events SET description = 1'), /AUDIT_APPEND_ONLY/);
    assert.throws(() => db.exec('DELETE FROM order_events'), /AUDIT_APPEND_ONLY/);
  });
});

describe('stock alerts', () => {
  test('low stock, out of stock, rejection, dedupe, acknowledge and resolve', () => {
    const { service, db } = freshService(); // N1 threshold 1 (test seed default)
    service.updateProduct({ sku: 'N1', lowStockThreshold: 2, manager: 'Manager X' });
    assert.deepEqual(alertsOf(db), []);

    const o1 = confirm(service, [{ sku: 'N1', quantity: 3 }], 'a1'); // avail 2 ≤ 2
    assert.deepEqual(alertsOf(db), [{ sku: 'N1', type: 'LOW_STOCK', severity: 'WARNING', status: 'OPEN', available: 2, occurrences: 1 }]);

    confirm(service, [{ sku: 'N1', quantity: 1 }], 'a2'); // avail 1, still LOW — updated, not duplicated
    assert.equal(alertsOf(db).length, 1);
    assert.equal(alertsOf(db)[0].available, 1);

    confirm(service, [{ sku: 'N1', quantity: 1 }], 'a3'); // avail 0
    assert.deepEqual(alertsOf(db).map((a) => [a.type, a.severity, a.status]), [
      ['LOW_STOCK', 'WARNING', 'RESOLVED'],
      ['OUT_OF_STOCK', 'CRITICAL', 'OPEN'],
    ]);

    // Two rejections for N1 → ONE unresolved rejection alert with 2 occurrences.
    confirm(service, [{ sku: 'N1', quantity: 1 }], 'r1', 'Manager Y');
    confirm(service, [{ sku: 'N1', quantity: 2 }, { sku: 'F1', quantity: 1 }], 'r2', 'Manager Y');
    const rej = alertsOf(db).filter((a) => a.type === 'RESERVATION_REJECTED');
    assert.deepEqual(rej, [{ sku: 'N1', type: 'RESERVATION_REJECTED', severity: 'CRITICAL', status: 'OPEN', available: 0, occurrences: 2 }]);
    assert.throws(() => db.prepare(`INSERT INTO stock_alerts (sku, alert_type, severity, status, available_qty, threshold, created_at, updated_at) VALUES ('N1','OUT_OF_STOCK','CRITICAL','OPEN',0,2,'x','x')`).run(), /UNIQUE/);

    const out = db.prepare(`SELECT id FROM stock_alerts WHERE alert_type = 'OUT_OF_STOCK'`).get().id;
    const ack = service.acknowledgeAlert({ alertId: out, manager: 'Manager Y' });
    assert.equal(ack.body.alert.status, 'ACKNOWLEDGED');
    assert.equal(ack.body.alert.acknowledged_by, 'Manager Y');

    // Releasing stock resolves everything for N1; history stays.
    service.cancelOrder({ orderId: o1.body.order.id, manager: 'Manager X', idempotencyKey: 'c1' }); // avail 3 > 2
    const n1 = alertsOf(db).filter((a) => a.sku === 'N1');
    assert.ok(n1.every((a) => a.status === 'RESOLVED'), JSON.stringify(n1));
    assert.equal(n1.length, 3);
    const q = new Queries(db);
    assert.equal(q.alerts({ status: 'UNRESOLVED' }).total, 0);
    assert.equal(q.alerts().total, 3);
    assertConsistent(db);
  });

  test('changing a threshold re-evaluates alerts immediately', () => {
    const { service, db } = freshService();
    const r = service.updateProduct({ sku: 'P1', lowStockThreshold: 3, manager: 'Manager X' }); // avail 3 ≤ 3
    assert.deepEqual(r.body.alerts.map((a) => [a.type, a.change]), [['LOW_STOCK', 'OPENED']]);
    service.updateProduct({ sku: 'P1', lowStockThreshold: 0, manager: 'Manager X' });
    assert.equal(alertsOf(db)[0].status, 'RESOLVED');
    assert.throws(() => service.updateProduct({ sku: 'P1', lowStockThreshold: -1, manager: 'X' }), (e) => e.details.reason === 'STOCK_NUMBER_INVALID');
    assert.throws(() => service.updateProduct({ sku: 'P1', lowStockThreshold: 1.5, manager: 'X' }), (e) => e.status === 400);
  });
});

describe('order timeline', () => {
  test('records every step chronologically with manager and request ids', () => {
    const { service } = freshService();
    const { body } = confirm(service, [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }], 'k-1');
    const id = body.order.id;
    confirm(service, [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }], 'k-1'); // replay
    service.fulfillOrder({ orderId: id, lines: [{ sku: 'N1', quantity: 1 }], manager: 'Manager Y', idempotencyKey: 'f-1' });
    assert.throws(() => service.fulfillOrder({ orderId: id, lines: [{ sku: 'P1', quantity: 5 }], manager: 'Manager Y', idempotencyKey: 'f-2' }));
    service.cancelOrder({ orderId: id, manager: 'Manager X', idempotencyKey: 'c-1' });
    service.cancelOrder({ orderId: id, manager: 'Manager X', idempotencyKey: 'c-2' });
    const tl = service.getOrder(id, { withTimeline: true }).timeline;
    assert.deepEqual(tl.map((e) => e.type), [
      'ORDER_CREATED',
      'RESERVATION_REQUESTED',
      'RESERVATION_CONFIRMED',
      'IDEMPOTENT_RETRY',
      'PARTIAL_FULFILLMENT',
      'FULFILLMENT_REJECTED',
      'ORDER_CANCELLED',
      'CANCEL_NOOP',
    ]);
    assert.deepEqual(tl.map((e) => e.manager), ['Manager X', 'Manager X', 'Manager X', 'Manager X', 'Manager Y', 'Manager Y', 'Manager X', 'Manager X']);
    assert.equal(tl[2].requestKey, 'k-1');
    assert.ok(tl[2].operationId > 0);
    assert.deepEqual(tl[4].data.changes, [{ sku: 'N1', physicalDelta: -1, reservedDelta: -1 }]);
    assert.deepEqual(tl[6].data.released, [{ sku: 'N1', quantity: 3 }, { sku: 'P1', quantity: 1 }]);
    for (let i = 1; i < tl.length; i++) assert.ok(tl[i].id > tl[i - 1].id && tl[i].createdAt >= tl[i - 1].createdAt);
  });

  test('rejected reservations and draft edits appear in the timeline', () => {
    const { service } = freshService();
    const d = service.createDraft({ lines: [{ sku: 'F1', quantity: 1 }], manager: 'Manager Y' });
    const id = d.body.order.id;
    service.updateDraft({ orderId: id, lines: [{ sku: 'F1', quantity: 3 }], manager: 'Manager Y' });
    const c = service.confirmDraft({ orderId: id, manager: 'Manager Y', idempotencyKey: 'cd' });
    assert.equal(c.status, 409);
    assert.deepEqual(service.listOrderEvents(id).map((e) => e.type), ['ORDER_CREATED', 'ORDER_UPDATED', 'RESERVATION_REQUESTED', 'RESERVATION_REJECTED']);
    assert.deepEqual(service.listOrderEvents(id)[3].data.shortages.map((s) => [s.sku, s.shortage]), [['F1', 1]]);
    assert.throws(() => service.updateDraft({ orderId: id, lines: [{ sku: 'F1', quantity: 1 }], manager: 'Y' }), (e) => e.code === 'INVALID_ORDER_STATE');
  });
});

describe('scenario reset', () => {
  test('cancels active orders, restores stock via ADJUST, keeps all history', () => {
    const { service, db } = freshService();
    const a = confirm(service, [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 2 }], 's1');
    service.fulfillOrder({ orderId: a.body.order.id, lines: [{ sku: 'N1', quantity: 1 }, { sku: 'P1', quantity: 2 }], manager: 'Manager X', idempotencyKey: 'sf' });
    const b = confirm(service, [{ sku: 'F1', quantity: 2 }], 's2', 'Manager Y');
    service.fulfillOrder({ orderId: b.body.order.id, lines: [{ sku: 'F1', quantity: 2 }], manager: 'Manager Y', idempotencyKey: 'sf2' }); // FULFILLED stays
    expectStock(service, { N1: [4, 3, 1], P1: [1, 0, 1], F1: [0, 0, 0] });
    const movesBefore = db.prepare('SELECT COUNT(*) AS n FROM inventory_movements').get().n;
    const ordersBefore = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;

    const r = service.scenarioReset({ manager: 'Manager X', defaults: { N1: 5, P1: 3, F1: 2 } });
    assert.deepEqual(r.body.cancelledOrders, [{ orderId: a.body.order.id, released: [{ sku: 'N1', quantity: 3 }] }]);
    assert.deepEqual(r.body.adjustments, [
      { sku: 'F1', from: 0, to: 2 },
      { sku: 'N1', from: 4, to: 5 },
      { sku: 'P1', from: 1, to: 3 },
    ]);
    expectStock(service, { N1: [5, 0, 5], P1: [3, 0, 3], F1: [2, 0, 2] });
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM inventory_reservations WHERE status = 'ACTIVE'`).get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, ordersBefore, 'orders kept');
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(b.body.order.id).status, 'FULFILLED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory_movements').get().n, movesBefore + 4, 'audit appended, never deleted');
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM operations WHERE type = 'SCENARIO_RESET'`).get().n, 1);
    assert.equal(service.listOrderEvents(a.body.order.id).at(-1).data.reason, 'SCENARIO_RESET');
    assertConsistent(db);
  });

  test('custom initial stock and validation', () => {
    const { service, db } = freshService();
    service.scenarioReset({ manager: 'Manager X', stock: { N1: 10, F1: 0 }, defaults: { N1: 5, P1: 3, F1: 2 } });
    expectStock(service, { N1: [10, 0, 10], P1: [3, 0, 3], F1: [0, 0, 0] });
    assert.throws(() => service.scenarioReset({ manager: 'X', stock: { N1: -1 } }), (e) => e.details.reason === 'STOCK_NUMBER_INVALID');
    assert.throws(() => service.scenarioReset({ manager: 'X', stock: { ZZ: 1 } }), (e) => e.details.reason === 'SKU_UNKNOWN');
    assertConsistent(db);
  });
});

describe('read models', () => {
  function populated() {
    const ctx = freshService();
    const { service } = ctx;
    const a = confirm(service, [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }], 'q1', 'Manager X');
    confirm(service, [{ sku: 'N1', quantity: 3 }, { sku: 'F1', quantity: 1 }], 'q2', 'Manager Y'); // rejected N1
    confirm(service, [{ sku: 'F1', quantity: 1 }], 'q3', 'Manager Y');
    service.fulfillOrder({ orderId: a.body.order.id, lines: [{ sku: 'N1', quantity: 2 }], manager: 'Manager X', idempotencyKey: 'qf' });
    return { ...ctx, q: new Queries(ctx.db), orderA: a.body.order.id };
  }

  test('audit log: filters, search, sorting, pagination and CSV', () => {
    const { q } = populated();
    const all = q.audit({ pageSize: 100 });
    assert.equal(all.total, 7); // 3 SEED + RESERVE N1, P1 (q1) + RESERVE F1 (q3) + FULFILL N1
    const byType = q.audit({ type: 'RESERVE' });
    assert.equal(byType.total, 3);
    assert.equal(q.audit({ manager: 'Manager Y' }).total, 1);
    assert.equal(q.audit({ sku: 'N1' }).total, 3);
    assert.equal(q.audit({ q: 'q3' }).total, 1); // idempotency key search
    const p1 = q.audit({ pageSize: 2, page: 1, sort: 'id', dir: 'asc' });
    const p2 = q.audit({ pageSize: 2, page: 2, sort: 'id', dir: 'asc' });
    assert.equal(p1.items.length, 2);
    assert.ok(p1.items[1].id < p2.items[0].id);
    assert.equal(p1.items[0].movementType, 'SEED');
    const fut = q.audit({ from: '2999-01-01' });
    assert.equal(fut.total, 0);
    assert.throws(() => q.audit({ from: 'not-a-date' }), (e) => e.details.reason === 'DATE_INVALID');
    const f = q.audit({ type: 'FULFILL' }).items[0];
    assert.deepEqual([f.physicalBefore, f.physicalAfter, f.reservedBefore, f.reservedAfter, f.availableBefore, f.availableAfter], [5, 3, 4, 2, 1, 1]);
    assert.equal(f.idempotencyKey, 'qf');
    assert.equal(f.operationStatus, 'SUCCESS');
    const csv = toCsv([{ key: 'sku', label: 'SKU' }, { key: 'manager', label: 'Менеджер' }, { key: 'x', label: 'f' }], [{ sku: 'N1', manager: 'a,"b"', x: '=cmd' }]);
    assert.equal(csv, '﻿SKU,Менеджер,f\r\nN1,"a,""b""",\'=cmd\r\n');
  });

  test('dashboard, reservations and managers come from the database', () => {
    const { q } = populated();
    const d = q.dashboard();
    assert.deepEqual(
      [d.totals.physicalStock, d.totals.reservedQty, d.totals.availableQty, d.totals.activeOrders, d.totals.rejectedOrders, d.totals.pendingReservationUnits],
      [8, 4, 4, 2, 1, 4],
    );
    assert.deepEqual(d.lowStock.map((p) => [p.sku, p.stockState]), [['F1', 'LOW_STOCK'], ['N1', 'LOW_STOCK']]);
    const r = q.reservations({ status: 'ACTIVE' });
    assert.deepEqual(r.items.map((x) => [x.sku, x.remainingQty]).sort(), [['F1', 1], ['N1', 2], ['P1', 1]]);
    const mgrs = Object.fromEntries(q.managers().map((m) => [m.name, m]));
    assert.deepEqual([mgrs['Manager X'].reservations, mgrs['Manager Y'].reservations, mgrs['Manager Y'].rejections], [1, 1, 1]);
  });

  test('analytics are computed from recorded operations', () => {
    const { q } = populated();
    const a = q.analytics();
    assert.deepEqual(a.topReserved.map((r) => [r.sku, r.units]), [['N1', 4], ['F1', 1], ['P1', 1]]);
    assert.deepEqual(a.topRejected.map((r) => [r.sku, r.rejections, r.short_units]), [['N1', 1, 2]]);
    assert.deepEqual(a.topFulfilled.map((r) => [r.sku, r.units]), [['N1', 2]]);
    assert.deepEqual(a.reservationRates, { confirmed: 2, rejected: 1, successRate: 2 / 3, rejectionRate: 1 / 3 });
    assert.equal(a.range.bucket, 'minute');
    assert.ok(a.availability.length >= 6);
    const x = a.managerActivity.find((m) => m.manager === 'Manager X');
    assert.deepEqual([x.reservations, x.fulfilments], [1, 1]);
    assert.equal(q.analytics({ from: '2999-01-01' }).topReserved.length, 0);
    assert.throws(() => q.analytics({ from: '2026-12-10', to: '2026-12-01' }), (e) => e.details.reason === 'DATE_RANGE_INVALID');
  });

  test('order list is paginated and filterable', () => {
    const { service } = populated();
    const page = service.listOrders({ pageSize: 2 });
    assert.equal(page.total, 3);
    assert.equal(page.items.length, 2);
    assert.equal(service.listOrders({ status: 'REJECTED' }).total, 1);
    assert.equal(service.listOrders({ manager: 'Manager Y' }).total, 2);
    assert.equal(service.listOrders({ q: 'P1' }).total, 1);
  });

  test('managers can be created once', () => {
    const { service } = freshService();
    assert.equal(service.createManager({ name: 'Manager Z' }).status, 201);
    assert.throws(() => service.createManager({ name: 'Manager Z' }), (e) => e.code === 'MANAGER_EXISTS');
    assert.throws(() => service.createManager({ name: '   ' }), (e) => e.details.reason === 'MANAGER_INVALID');
  });
});

test('seed is only the default: thresholds come from seed data', () => {
  const { service } = freshService();
  assert.deepEqual(service.listProducts().map((p) => p.lowStockThreshold), [1, 1, 1]);
  assert.equal(SEED.products.length, 3);
});
