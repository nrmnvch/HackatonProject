// Business-rule tests for the production service (Mode C).
// Initial data: N1 Notebook 5 × 1200 KZT, P1 Pen set 3 × 800 KZT, F1 Folder 2 × 600 KZT.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { freshService, expectStock, assertConsistent, movementCount } from './helpers.js';
import { LostResponseError } from '../src/domain/errors.js';

const X_ORDER = [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }];
const Y_ORDER = [{ sku: 'N1', quantity: 3 }, { sku: 'F1', quantity: 1 }];

describe('initial state', () => {
  test('seed loads exact initial inventory with zero reservations', () => {
    const { service, db } = freshService();
    expectStock(service, { N1: [5, 0, 5], P1: [3, 0, 3], F1: [2, 0, 2] });
    assert.deepEqual(service.listProducts().map((p) => p.priceKzt), [600, 1200, 800]); // F1, N1, P1
    assertConsistent(db);
  });
});

describe('order confirmation', () => {
  test('successful multi-product order reserves all lines, physical stock unchanged', () => {
    const { service, db } = freshService();
    const r = service.confirmNewOrder({ lines: X_ORDER, manager: 'Manager X', idempotencyKey: 'k-1' });
    assert.equal(r.status, 201);
    assert.equal(r.body.result, 'RESERVED');
    assert.match(r.body.order.id, /^ORD-\d{5}$/);
    assert.equal(r.body.order.status, 'RESERVED');
    assert.equal(r.body.order.totalKzt, 4 * 1200 + 1 * 800); // 5600
    assert.deepEqual(r.body.order.items.map((i) => [i.sku, i.orderedQty, i.fulfilledQty, i.remainingReservedQty]), [
      ['N1', 4, 0, 4],
      ['P1', 1, 0, 1],
    ]);
    expectStock(service, { N1: [5, 4, 1], P1: [3, 1, 2], F1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('insufficient stock rejects the order with exact SKU and shortage', () => {
    const { service, db } = freshService();
    const r = service.confirmNewOrder({ lines: [{ sku: 'N1', quantity: 6 }], manager: 'X', idempotencyKey: 'k-1' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'INSUFFICIENT_STOCK');
    assert.equal(r.body.order.status, 'REJECTED');
    assert.deepEqual(r.body.shortages, [{ sku: 'N1', name: 'Notebook', requested: 6, available: 5, shortage: 1 }]);
    expectStock(service, { N1: [5, 0, 5], P1: [3, 0, 3], F1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('atomic rejection: last line unavailable ⇒ no other line is reserved', () => {
    const { service, db } = freshService();
    const before = movementCount(db);
    const r = service.confirmNewOrder({
      lines: [{ sku: 'N1', quantity: 2 }, { sku: 'P1', quantity: 1 }, { sku: 'F1', quantity: 3 }],
      manager: 'X',
      idempotencyKey: 'k-1',
    });
    assert.equal(r.status, 409);
    assert.deepEqual(r.body.shortages.map((s) => [s.sku, s.shortage]), [['F1', 1]]);
    expectStock(service, { N1: [5, 0, 5], P1: [3, 0, 3], F1: [2, 0, 2] });
    assert.equal(movementCount(db), before, 'no inventory movement written');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory_reservations').get().n, 0);
    assertConsistent(db);
  });

  test('duplicate SKU lines are merged before the availability check', () => {
    const { service, db } = freshService();
    // 3 + 3 = 6 N1 > 5 available: must be rejected even though each line alone fits.
    const rejected = service.confirmNewOrder({
      lines: [{ sku: 'N1', quantity: 3 }, { sku: 'N1', quantity: 3 }],
      manager: 'X',
      idempotencyKey: 'k-1',
    });
    assert.equal(rejected.status, 409);
    assert.deepEqual(rejected.body.shortages.map((s) => [s.sku, s.requested, s.shortage]), [['N1', 6, 1]]);
    // 2 + 2 = 4 fits and becomes ONE order line.
    const ok = service.confirmNewOrder({
      lines: [{ sku: 'N1', quantity: 2 }, { sku: 'P1', quantity: 1 }, { sku: 'N1', quantity: 2 }],
      manager: 'X',
      idempotencyKey: 'k-2',
    });
    assert.equal(ok.status, 201);
    assert.deepEqual(ok.body.order.items.map((i) => [i.sku, i.orderedQty]), [['N1', 4], ['P1', 1]]);
    expectStock(service, { N1: [5, 4, 1], P1: [3, 1, 2], F1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('invalid quantities and SKUs are rejected without side effects', () => {
    const { service, db } = freshService();
    const bad = [0, -1, 1.5, '2', null, NaN, Infinity, 2_000_000];
    for (const quantity of bad) {
      assert.throws(
        () => service.confirmNewOrder({ lines: [{ sku: 'N1', quantity }], manager: 'X', idempotencyKey: `bad-${quantity}` }),
        (e) => e.status === 400 && e.code === 'VALIDATION_ERROR',
        `quantity ${String(quantity)}`,
      );
    }
    assert.throws(() => service.confirmNewOrder({ lines: [{ sku: 'ZZ9', quantity: 1 }], manager: 'X', idempotencyKey: 'bad-sku' }), (e) => e.status === 400);
    assert.throws(() => service.confirmNewOrder({ lines: [], manager: 'X', idempotencyKey: 'empty' }), (e) => e.status === 400);
    assert.throws(() => service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: '' }), (e) => e.status === 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM idempotency_requests').get().n, 0);
    expectStock(service, { N1: [5, 0, 5], P1: [3, 0, 3], F1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('draft orders do not touch inventory until confirmed', () => {
    const { service, db } = freshService();
    const d = service.createDraft({ lines: Y_ORDER, manager: 'Y' });
    assert.equal(d.body.order.status, 'DRAFT');
    expectStock(service, { N1: [5, 0, 5], F1: [2, 0, 2] });
    const c = service.confirmDraft({ orderId: d.body.order.id, manager: 'Y', idempotencyKey: 'confirm-draft' });
    assert.equal(c.status, 201);
    assert.equal(c.body.order.id, d.body.order.id);
    expectStock(service, { N1: [5, 3, 2], P1: [3, 0, 3], F1: [2, 1, 1] });
    assert.throws(() => service.confirmDraft({ orderId: d.body.order.id, manager: 'Y', idempotencyKey: 'again' }), (e) => e.code === 'INVALID_ORDER_STATE');
    assertConsistent(db);
  });
});

describe('cancellation', () => {
  test('cancel releases all reservations; physical stock unchanged', () => {
    const { service, db } = freshService();
    const { body } = service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'k-1' });
    const c = service.cancelOrder({ orderId: body.order.id, manager: 'X', idempotencyKey: 'c-1' });
    assert.equal(c.body.result, 'CANCELLED');
    assert.deepEqual(c.body.released, [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }]);
    assert.equal(c.body.order.status, 'CANCELLED');
    expectStock(service, { N1: [5, 0, 5], P1: [3, 0, 3], F1: [2, 0, 2] });
    const movements = service.listMovements({ orderId: body.order.id });
    assert.deepEqual(movements.map((m) => [m.movementType, m.sku, m.reservedChange, m.physicalChange]).sort(), [
      ['RELEASE', 'N1', -4, 0],
      ['RELEASE', 'P1', -1, 0],
      ['RESERVE', 'N1', 4, 0],
      ['RESERVE', 'P1', 1, 0],
    ]);
    assertConsistent(db);
  });

  test('duplicate cancellation (same key and new key) never releases twice', () => {
    const { service, db } = freshService();
    const { body } = service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'k-1' });
    // A second order holds stock so a double release would be visible.
    service.confirmNewOrder({ lines: [{ sku: 'N1', quantity: 1 }], manager: 'Y', idempotencyKey: 'k-2' });
    service.cancelOrder({ orderId: body.order.id, manager: 'X', idempotencyKey: 'c-1' });
    const movesAfterFirst = movementCount(db);
    const same = service.cancelOrder({ orderId: body.order.id, manager: 'X', idempotencyKey: 'c-1' });
    assert.equal(same.replayed, true);
    assert.equal(same.body.result, 'CANCELLED');
    const other = service.cancelOrder({ orderId: body.order.id, manager: 'X', idempotencyKey: 'c-2' });
    assert.equal(other.body.result, 'ALREADY_CANCELLED');
    assert.deepEqual(other.body.released, []);
    assert.equal(movementCount(db), movesAfterFirst);
    expectStock(service, { N1: [5, 1, 4], P1: [3, 0, 3], F1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('rejected and fulfilled orders cannot be cancelled', () => {
    const { service, db } = freshService();
    const rej = service.confirmNewOrder({ lines: [{ sku: 'F1', quantity: 9 }], manager: 'X', idempotencyKey: 'k-1' });
    assert.throws(() => service.cancelOrder({ orderId: rej.body.order.id, manager: 'X', idempotencyKey: 'c-1' }), (e) => e.code === 'INVALID_ORDER_STATE');
    const ok = service.confirmNewOrder({ lines: [{ sku: 'F1', quantity: 2 }], manager: 'X', idempotencyKey: 'k-2' });
    service.fulfillOrder({ orderId: ok.body.order.id, lines: [{ sku: 'F1', quantity: 2 }], manager: 'X', idempotencyKey: 'f-1' });
    assert.throws(() => service.cancelOrder({ orderId: ok.body.order.id, manager: 'X', idempotencyKey: 'c-2' }), (e) => e.code === 'INVALID_ORDER_STATE');
    expectStock(service, { F1: [0, 0, 0] });
    assertConsistent(db);
  });
});

describe('fulfilment', () => {
  test('full fulfilment decreases physical and reserved stock', () => {
    const { service, db } = freshService();
    const { body } = service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'k-1' });
    const f = service.fulfillOrder({ orderId: body.order.id, lines: X_ORDER, manager: 'X', idempotencyKey: 'f-1' });
    assert.equal(f.body.result, 'FULFILLED');
    assert.deepEqual(f.body.order.items.map((i) => [i.sku, i.orderedQty, i.fulfilledQty, i.remainingReservedQty]), [
      ['N1', 4, 4, 0],
      ['P1', 1, 1, 0],
    ]);
    expectStock(service, { N1: [1, 0, 1], P1: [2, 0, 2], F1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('partial fulfilment tracks ordered, fulfilled and remaining quantities', () => {
    const { service, db } = freshService();
    const { body } = service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'k-1' });
    const f = service.fulfillOrder({ orderId: body.order.id, lines: [{ sku: 'N1', quantity: 1 }], manager: 'X', idempotencyKey: 'f-1' });
    assert.equal(f.body.result, 'PARTIALLY_FULFILLED');
    assert.deepEqual(f.body.order.items.map((i) => [i.sku, i.orderedQty, i.fulfilledQty, i.remainingReservedQty]), [
      ['N1', 4, 1, 3],
      ['P1', 1, 0, 1],
    ]);
    expectStock(service, { N1: [4, 3, 1], P1: [3, 1, 2], F1: [2, 0, 2] });
    assertConsistent(db);
    // Completing the rest makes it FULFILLED.
    const done = service.fulfillOrder({ orderId: body.order.id, lines: [{ sku: 'N1', quantity: 3 }, { sku: 'P1', quantity: 1 }], manager: 'X', idempotencyKey: 'f-2' });
    assert.equal(done.body.result, 'FULFILLED');
    expectStock(service, { N1: [1, 0, 1], P1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('fulfilment exceeding remaining quantity on ANY line issues nothing', () => {
    const { service, db } = freshService();
    const { body } = service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'k-1' });
    const before = movementCount(db);
    assert.throws(
      () => service.fulfillOrder({ orderId: body.order.id, lines: [{ sku: 'N1', quantity: 2 }, { sku: 'P1', quantity: 2 }], manager: 'X', idempotencyKey: 'f-1' }),
      (e) => e.status === 409 && e.code === 'FULFILLMENT_EXCEEDS_REMAINING' && e.details.problems[0].sku === 'P1',
    );
    assert.throws(
      () => service.fulfillOrder({ orderId: body.order.id, lines: [{ sku: 'F1', quantity: 1 }], manager: 'X', idempotencyKey: 'f-2' }),
      (e) => e.code === 'FULFILLMENT_EXCEEDS_REMAINING',
    );
    assert.equal(movementCount(db), before);
    expectStock(service, { N1: [5, 4, 1], P1: [3, 1, 2] });
    assertConsistent(db);
  });

  test('cancellation after partial fulfilment releases only the unfulfilled remainder', () => {
    const { service, db } = freshService();
    const { body } = service.confirmNewOrder({ lines: [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 2 }], manager: 'X', idempotencyKey: 'k-1' });
    service.fulfillOrder({ orderId: body.order.id, lines: [{ sku: 'N1', quantity: 1 }, { sku: 'P1', quantity: 2 }], manager: 'X', idempotencyKey: 'f-1' });
    expectStock(service, { N1: [4, 3, 1], P1: [1, 0, 1] });
    const c = service.cancelOrder({ orderId: body.order.id, manager: 'X', idempotencyKey: 'c-1' });
    assert.deepEqual(c.body.released, [{ sku: 'N1', quantity: 3 }]); // P1 was fully issued
    assert.deepEqual(c.body.order.items.map((i) => [i.sku, i.orderedQty, i.fulfilledQty, i.releasedQty, i.remainingReservedQty]), [
      ['N1', 4, 1, 3, 0],
      ['P1', 2, 2, 0, 0],
    ]);
    // Issued units are NOT restored: physical stays 4 and 1.
    expectStock(service, { N1: [4, 0, 4], P1: [1, 0, 1], F1: [2, 0, 2] });
    assert.throws(() => service.fulfillOrder({ orderId: body.order.id, lines: [{ sku: 'N1', quantity: 1 }], manager: 'X', idempotencyKey: 'f-2' }), (e) => e.code === 'INVALID_ORDER_STATE');
    assertConsistent(db);
  });

  test('duplicate fulfilment request (same key) does not change inventory twice', () => {
    const { service, db } = freshService();
    const { body } = service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'k-1' });
    const args = { orderId: body.order.id, lines: [{ sku: 'N1', quantity: 1 }], manager: 'X', idempotencyKey: 'f-1' };
    const first = service.fulfillOrder(args);
    const moves = movementCount(db);
    const second = service.fulfillOrder(args);
    assert.equal(second.replayed, true);
    assert.deepEqual(second.body, first.body);
    assert.equal(movementCount(db), moves);
    expectStock(service, { N1: [4, 3, 1], P1: [3, 1, 2] });
    assertConsistent(db);
  });
});

describe('idempotency', () => {
  test('repeated key + same payload returns the original order and reserves once', () => {
    const { service, db } = freshService();
    const first = service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'same' });
    const moves = movementCount(db);
    // Line order and split lines do not change the payload meaning.
    const again = service.confirmNewOrder({
      lines: [{ sku: 'P1', quantity: 1 }, { sku: 'N1', quantity: 1 }, { sku: 'N1', quantity: 3 }],
      manager: 'X',
      idempotencyKey: 'same',
    });
    assert.equal(again.replayed, true);
    assert.equal(again.status, 201);
    assert.equal(again.body.order.id, first.body.order.id);
    assert.equal(movementCount(db), moves);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
    expectStock(service, { N1: [5, 4, 1], P1: [3, 1, 2], F1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('a repeated rejected request returns the same rejection', () => {
    const { service } = freshService();
    const a = service.confirmNewOrder({ lines: [{ sku: 'F1', quantity: 3 }], manager: 'X', idempotencyKey: 'r' });
    const b = service.confirmNewOrder({ lines: [{ sku: 'F1', quantity: 3 }], manager: 'X', idempotencyKey: 'r' });
    assert.equal(b.replayed, true);
    assert.equal(b.status, 409);
    assert.equal(b.body.order.id, a.body.order.id);
  });

  test('same key with a different payload is a conflict and changes nothing', () => {
    const { service, db } = freshService();
    service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'same' });
    const moves = movementCount(db);
    assert.throws(
      () => service.confirmNewOrder({ lines: [{ sku: 'N1', quantity: 1 }], manager: 'X', idempotencyKey: 'same' }),
      (e) => e.status === 409 && e.code === 'IDEMPOTENCY_KEY_REUSED',
    );
    assert.throws(
      () => service.cancelOrder({ orderId: 'ORD-00001', manager: 'X', idempotencyKey: 'same' }),
      (e) => e.code === 'IDEMPOTENCY_KEY_REUSED',
    );
    assert.equal(movementCount(db), moves);
    expectStock(service, { N1: [5, 4, 1], P1: [3, 1, 2], F1: [2, 0, 2] });
    assertConsistent(db);
  });

  test('lost response after commit: retry returns the original result, inventory unchanged', () => {
    const { service, db } = freshService();
    let committed;
    assert.throws(
      () => service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'lost', simulateLostResponse: true }),
      (e) => {
        committed = e.committedResult;
        return e instanceof LostResponseError;
      },
    );
    // The commit happened even though the client saw an error.
    expectStock(service, { N1: [5, 4, 1], P1: [3, 1, 2], F1: [2, 0, 2] });
    const moves = movementCount(db);
    const retry = service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 'lost' });
    assert.equal(retry.replayed, true);
    assert.equal(retry.status, 201);
    assert.equal(retry.body.order.id, committed.body.order.id);
    assert.equal(movementCount(db), moves);
    expectStock(service, { N1: [5, 4, 1], P1: [3, 1, 2], F1: [2, 0, 2] });
    assertConsistent(db);
  });
});

describe('inventory consistency after every operation', () => {
  test('long mixed sequence stays consistent at each step', () => {
    const { service, db } = freshService();
    const steps = [
      () => service.confirmNewOrder({ lines: X_ORDER, manager: 'X', idempotencyKey: 's1' }), // ORD-1 N1 4 P1 1
      () => service.confirmNewOrder({ lines: Y_ORDER, manager: 'Y', idempotencyKey: 's2' }), // rejected N1
      () => service.confirmNewOrder({ lines: [{ sku: 'F1', quantity: 2 }, { sku: 'P1', quantity: 2 }], manager: 'Y', idempotencyKey: 's3' }), // ORD-3
      () => service.fulfillOrder({ orderId: 'ORD-00001', lines: [{ sku: 'N1', quantity: 2 }], manager: 'X', idempotencyKey: 's4' }),
      () => service.fulfillOrder({ orderId: 'ORD-00003', lines: [{ sku: 'F1', quantity: 2 }, { sku: 'P1', quantity: 2 }], manager: 'Y', idempotencyKey: 's5' }),
      () => service.cancelOrder({ orderId: 'ORD-00001', manager: 'X', idempotencyKey: 's6' }),
      () => service.confirmNewOrder({ lines: [{ sku: 'N1', quantity: 3 }], manager: 'Y', idempotencyKey: 's7' }),
      () => service.cancelOrder({ orderId: 'ORD-00001', manager: 'X', idempotencyKey: 's8' }),
    ];
    for (const step of steps) {
      step();
      assertConsistent(db);
    }
    // N1: 5 − 2 issued = 3 physical, 3 reserved by ORD-00004.
    // P1: 3 − 2 issued = 1, F1: 2 − 2 issued = 0.
    expectStock(service, { N1: [3, 3, 0], P1: [1, 0, 1], F1: [0, 0, 0] });
  });

  test('the production schema refuses reserved > physical even if logic were bypassed', () => {
    const { db } = freshService();
    assert.throws(() => db.prepare(`UPDATE products SET reserved_qty = 6 WHERE sku = 'N1'`).run(), /CHECK constraint/);
    assert.throws(() => db.prepare(`UPDATE products SET physical_stock = -1 WHERE sku = 'N1'`).run(), /CHECK constraint/);
  });
});
