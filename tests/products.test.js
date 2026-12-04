// Adding products to the catalogue: service rules and the HTTP endpoint.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { freshService, tempDbPath, SEED, assertConsistent, expectStock } from './helpers.js';
import { AppError } from '../src/domain/errors.js';

const NEW = { sku: 'K1', name: 'Stapler', physicalStock: 7, priceKzt: 2500, lowStockThreshold: 2 };

const reasonOf = (fn) => {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof AppError, err.message);
    return { status: err.status, code: err.code, ...err.details };
  }
  assert.fail('expected an error');
};

describe('product creation (service)', () => {
  test('creates a product with reserved 0 and available = physical, audited as SEED', () => {
    const { db, service } = freshService();
    const r = service.createProduct({ ...NEW, manager: 'Manager X' });
    assert.equal(r.status, 201);
    assert.deepEqual(
      { ...r.body.product, updatedAt: undefined },
      { sku: 'K1', name: 'Stapler', physicalStock: 7, reservedQty: 0, availableQty: 7, priceKzt: 2500, lowStockThreshold: 2, stockState: 'OK', updatedAt: undefined },
    );
    expectStock(service, { K1: [7, 0, 7], N1: [5, 0, 5] });

    const op = db.prepare('SELECT * FROM operations WHERE id = ?').get(r.body.operationId);
    assert.equal(op.type, 'CREATE_PRODUCT');
    assert.equal(op.outcome, 'SUCCESS');
    assert.equal(op.manager, 'Manager X');
    const mv = db.prepare('SELECT * FROM inventory_movements WHERE operation_id = ?').all(op.id);
    assert.equal(mv.length, 1);
    assert.deepEqual([mv[0].sku, mv[0].movement_type, mv[0].quantity, mv[0].physical_before, mv[0].physical_after, mv[0].reserved_after], ['K1', 'SEED', 7, 0, 7, 0]);
    assertConsistent(db);
  });

  test('a product created with zero stock is recorded and immediately out of stock', () => {
    const { db, service } = freshService();
    const r = service.createProduct({ ...NEW, sku: 'Z0', physicalStock: 0, manager: 'Manager Y' });
    assert.equal(r.body.product.stockState, 'OUT_OF_STOCK');
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM operations WHERE type = 'CREATE_PRODUCT'`).get().n, 1);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM inventory_movements WHERE sku = 'Z0'`).get().n, 0);
    assert.equal(r.body.alerts[0].type, 'OUT_OF_STOCK');
    assertConsistent(db);
  });

  test('new products can be reserved like any other', () => {
    const { db, service } = freshService();
    service.createProduct({ ...NEW, manager: 'Manager X' });
    const r = service.confirmNewOrder({ lines: [{ sku: 'K1', quantity: 5 }], manager: 'Manager X', idempotencyKey: 'k1-order' });
    assert.equal(r.status, 201);
    expectStock(service, { K1: [7, 5, 2] });
    assertConsistent(db);
  });

  test('duplicate SKUs are rejected, including a different letter case', () => {
    const { service } = freshService();
    for (const sku of ['N1', 'n1', ' N1 ']) {
      const e = reasonOf(() => service.createProduct({ ...NEW, sku, manager: 'Manager X' }));
      assert.deepEqual([e.status, e.code, e.reason, e.field], [409, 'PRODUCT_EXISTS', 'PRODUCT_EXISTS', 'sku']);
    }
    service.createProduct({ ...NEW, manager: 'Manager X' });
    const again = reasonOf(() => service.createProduct({ ...NEW, name: 'Other', manager: 'Manager X' }));
    assert.equal(again.reason, 'PRODUCT_EXISTS');
    assert.equal(service.listProducts().length, 4);
  });

  test('invalid data is refused with the failing field and nothing is saved', () => {
    const { db, service } = freshService();
    const cases = [
      [{ sku: '' }, 'sku', 'PRODUCT_SKU_REQUIRED'],
      [{ sku: 'bad sku!' }, 'sku', 'PRODUCT_SKU_INVALID'],
      [{ sku: 'X'.repeat(33) }, 'sku', 'PRODUCT_SKU_INVALID'],
      [{ name: '   ' }, 'name', 'PRODUCT_NAME_REQUIRED'],
      [{ name: 'n'.repeat(121) }, 'name', 'PRODUCT_NAME_TOO_LONG'],
      [{ physicalStock: -1 }, 'physicalStock', 'PRODUCT_NUMBER_INVALID'],
      [{ physicalStock: 1.5 }, 'physicalStock', 'PRODUCT_NUMBER_INVALID'],
      [{ physicalStock: '5' }, 'physicalStock', 'PRODUCT_NUMBER_INVALID'],
      [{ priceKzt: -10 }, 'priceKzt', 'PRODUCT_NUMBER_INVALID'],
      [{ priceKzt: Number.NaN }, 'priceKzt', 'PRODUCT_NUMBER_INVALID'],
      [{ lowStockThreshold: -1 }, 'lowStockThreshold', 'PRODUCT_NUMBER_INVALID'],
      [{ lowStockThreshold: undefined }, 'lowStockThreshold', 'PRODUCT_NUMBER_INVALID'],
    ];
    for (const [patch, field, reason] of cases) {
      const e = reasonOf(() => service.createProduct({ ...NEW, ...patch, manager: 'Manager X' }));
      assert.deepEqual([e.status, e.field, e.reason], [400, field, reason], JSON.stringify(patch));
    }
    assert.equal(service.listProducts().length, 3);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM operations WHERE type = 'CREATE_PRODUCT'`).get().n, 0);
  });

  test('a repeated submit with the same Idempotency-Key creates the product once', () => {
    const { db, service } = freshService();
    const a = service.createProduct({ ...NEW, manager: 'Manager X', idempotencyKey: 'add-k1' });
    const b = service.createProduct({ ...NEW, manager: 'Manager X', idempotencyKey: 'add-k1' });
    assert.equal(a.replayed, false);
    assert.equal(b.replayed, true);
    assert.deepEqual(b.body.product, a.body.product);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM operations WHERE type = 'CREATE_PRODUCT'`).get().n, 1);
    expectStock(service, { K1: [7, 0, 7] });
    const reused = reasonOf(() => service.createProduct({ ...NEW, sku: 'K2', manager: 'Manager X', idempotencyKey: 'add-k1' }));
    assert.equal(reused.code, 'IDEMPOTENCY_KEY_REUSED');
    assertConsistent(db);
  });
});

describe('product creation (HTTP)', () => {
  const dbPath = tempDbPath('products-api');
  const seedPath = path.join(path.dirname(dbPath), 'seed.json');
  fs.writeFileSync(seedPath, JSON.stringify(SEED));
  let app;
  let base;
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
  before(async () => {
    app = createApp({ dbPath, seedPath, reportsDir: path.join(path.dirname(dbPath), 'reports') });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${app.server.address().port}`;
  });
  after(() => app.close());

  test('POST /api/products saves the product; inventory, dashboard, analytics and audit see it', async () => {
    const r = await call('POST', '/api/products', { ...NEW, manager: 'Manager Y' }, { 'Idempotency-Key': 'http-k1' });
    assert.equal(r.status, 201);
    assert.equal(r.body.result, 'PRODUCT_CREATED');

    const products = (await call('GET', '/api/products')).body;
    const k1 = products.find((p) => p.sku === 'K1');
    assert.deepEqual([k1.physicalStock, k1.reservedQty, k1.availableQty], [7, 0, 7]);

    const d = (await call('GET', '/api/dashboard')).body;
    assert.deepEqual([d.totals.products, d.totals.physicalStock, d.totals.availableQty], [4, 17, 17]);
    assert.ok(d.products.some((p) => p.sku === 'K1'));

    const analytics = (await call('GET', '/api/analytics')).body;
    assert.ok(JSON.stringify(analytics).includes('K1'), 'analytics include the new SKU');

    const audit = (await call('GET', '/api/audit?sku=K1')).body;
    assert.equal(audit.total, 1);
    assert.deepEqual([audit.items[0].operationType, audit.items[0].movementType, audit.items[0].quantity, audit.items[0].manager], ['CREATE_PRODUCT', 'SEED', 7, 'Manager Y']);

    const ops = (await call('GET', '/api/operations?type=CREATE_PRODUCT')).body;
    assert.equal(ops.length, 1);
    assert.equal(ops[0].manager, 'Manager Y');

    const replay = await call('POST', '/api/products', { ...NEW, manager: 'Manager Y' }, { 'Idempotency-Key': 'http-k1' });
    assert.equal(replay.status, 201);
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');

    assert.equal((await call('GET', '/api/consistency')).body.ok, true);
  });

  test('duplicate SKU → 409, invalid data → 400 with the field', async () => {
    const dup = await call('POST', '/api/products', { ...NEW, sku: 'k1', manager: 'Manager X' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, 'PRODUCT_EXISTS');
    assert.equal(dup.body.details.field, 'sku');

    const bad = await call('POST', '/api/products', { ...NEW, sku: 'Q9', priceKzt: -1, manager: 'Manager X' });
    assert.equal(bad.status, 400);
    assert.deepEqual([bad.body.details.reason, bad.body.details.field], ['PRODUCT_NUMBER_INVALID', 'priceKzt']);
    assert.equal((await call('GET', '/api/products')).body.length, 4);
  });
});
