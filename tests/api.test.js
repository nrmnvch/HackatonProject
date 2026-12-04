// End-to-end tests through the real HTTP server.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { tempDbPath, SEED } from './helpers.js';

const dbPath = tempDbPath('api');
const seedPath = path.join(path.dirname(dbPath), 'seed.json');
fs.writeFileSync(seedPath, JSON.stringify(SEED));
const reportsDir = path.join(path.dirname(dbPath), 'reports');

let app;
let base;
async function start() {
  app = createApp({ dbPath, seedPath, reportsDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
}

async function call(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}
const avail = async () => Object.fromEntries((await call('GET', '/api/products')).body.map((p) => [p.sku, [p.physicalStock, p.reservedQty, p.availableQty]]));

describe('HTTP API', () => {
  before(start);
  after(() => app.close());

  test('inventory and dashboard reflect the seed', async () => {
    assert.deepEqual(await avail(), { F1: [2, 0, 2], N1: [5, 0, 5], P1: [3, 0, 3] });
    const d = await call('GET', '/api/dashboard');
    assert.deepEqual(
      [d.body.totals.products, d.body.totals.physicalStock, d.body.totals.reservedQty, d.body.totals.availableQty],
      [3, 10, 0, 10],
    );
  });

  test('two managers submit competing orders at the same moment: exactly one wins', async () => {
    const [x, y] = await Promise.all([
      call('POST', '/api/orders', { manager: 'Manager X', lines: [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }] }, { 'Idempotency-Key': 'api-x' }),
      call('POST', '/api/orders', { manager: 'Manager Y', lines: [{ sku: 'N1', quantity: 3 }, { sku: 'F1', quantity: 1 }] }, { 'Idempotency-Key': 'api-y' }),
    ]);
    assert.deepEqual([x.status, y.status].sort(), [201, 409]);
    const s = await avail();
    if (x.status === 201) assert.deepEqual(s, { F1: [2, 0, 2], N1: [5, 4, 1], P1: [3, 1, 2] });
    else assert.deepEqual(s, { F1: [2, 1, 1], N1: [5, 3, 2], P1: [3, 0, 3] });
    const loser = x.status === 409 ? x : y;
    assert.equal(loser.body.error, 'INSUFFICIENT_STOCK');
    assert.equal(loser.body.shortages[0].sku, 'N1');
    const consistency = await call('GET', '/api/consistency');
    assert.equal(consistency.body.ok, true, JSON.stringify(consistency.body.violations));
  });

  test('missing Idempotency-Key and invalid quantities are rejected', async () => {
    const noKey = await call('POST', '/api/orders', { lines: [{ sku: 'P1', quantity: 1 }] });
    assert.equal(noKey.status, 400);
    for (const quantity of [0, -2, 1.5, '1']) {
      const r = await call('POST', '/api/orders', { lines: [{ sku: 'P1', quantity }] }, { 'Idempotency-Key': `q-${quantity}` });
      assert.equal(r.status, 400, `quantity ${quantity}`);
    }
    const badJson = await fetch(`${base}/api/orders`, { method: 'POST', body: '{oops', headers: { 'Idempotency-Key': 'bj' } });
    assert.equal(badJson.status, 400);
  });

  test('lost response: connection drops after commit, retry with same key returns the same order', async () => {
    await call('POST', '/api/admin/reset', { confirm: true });
    const body = { manager: 'Manager X', lines: [{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }] };
    await assert.rejects(
      fetch(`${base}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'lost-1', 'X-Simulate-Lost-Response': '1' },
        body: JSON.stringify(body),
      }),
    );
    assert.deepEqual(await avail(), { F1: [2, 0, 2], N1: [5, 4, 1], P1: [3, 1, 2] }, 'committed despite lost response');
    const retry = await call('POST', '/api/orders', body, { 'Idempotency-Key': 'lost-1' });
    assert.equal(retry.status, 201);
    assert.equal(retry.headers.get('idempotent-replayed'), 'true');
    assert.equal(retry.body.order.id, 'ORD-00001');
    assert.deepEqual(await avail(), { F1: [2, 0, 2], N1: [5, 4, 1], P1: [3, 1, 2] }, 'retry changed nothing');
    const conflict = await call('POST', '/api/orders', { ...body, lines: [{ sku: 'N1', quantity: 1 }] }, { 'Idempotency-Key': 'lost-1' });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error, 'IDEMPOTENCY_KEY_REUSED');
  });

  test('fulfil partially, cancel, and read the audit log', async () => {
    const f = await call('POST', '/api/orders/ORD-00001/fulfill', { manager: 'Manager X', lines: [{ sku: 'N1', quantity: 1 }] }, { 'Idempotency-Key': 'f-1' });
    assert.equal(f.status, 200);
    assert.equal(f.body.order.status, 'PARTIALLY_FULFILLED');
    const c = await call('POST', '/api/orders/ORD-00001/cancel', { manager: 'Manager X' }, { 'Idempotency-Key': 'c-1' });
    assert.deepEqual(c.body.released, [{ sku: 'N1', quantity: 3 }, { sku: 'P1', quantity: 1 }]);
    assert.deepEqual(await avail(), { F1: [2, 0, 2], N1: [4, 0, 4], P1: [3, 0, 3] });
    const audit = await call('GET', '/api/audit?orderId=ORD-00001');
    assert.equal(audit.body.total, 5);
    assert.deepEqual(audit.body.items.map((m) => m.movementType).sort(), ['FULFILL', 'RELEASE', 'RELEASE', 'RESERVE', 'RESERVE']);
    const fulfil = audit.body.items.find((m) => m.movementType === 'FULFILL');
    assert.deepEqual([fulfil.physicalBefore, fulfil.physicalAfter, fulfil.reservedBefore, fulfil.reservedAfter], [5, 4, 4, 3]);
    const order = await call('GET', '/api/orders/ORD-00001');
    assert.equal(order.body.status, 'CANCELLED');
    assert.equal(order.body.movements.length, 5);
  });

  test('data persists across an application restart', async () => {
    await app.close();
    await start();
    const order = await call('GET', '/api/orders/ORD-00001');
    assert.equal(order.status, 200);
    assert.equal(order.body.status, 'CANCELLED');
    assert.deepEqual(await avail(), { F1: [2, 0, 2], N1: [4, 0, 4], P1: [3, 0, 3] });
    // Idempotency keys persist too.
    const replay = await call('POST', '/api/orders/ORD-00001/cancel', { manager: 'Manager X' }, { 'Idempotency-Key': 'c-1' });
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');
    assert.equal((await call('GET', '/api/consistency')).body.ok, true);
  });

  test('reset reloads the seed file', async () => {
    const r = await call('POST', '/api/admin/reset', { confirm: true });
    assert.equal(r.status, 200);
    assert.deepEqual(await avail(), { F1: [2, 0, 2], N1: [5, 0, 5], P1: [3, 0, 3] });
    assert.equal((await call('GET', '/api/orders')).body.total, 0);
  });
});
