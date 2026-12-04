// Concurrency Lab: persisted runs with timelines, and the live HTTP features
// (SSE updates, CSV/print exports, scenario reset endpoint).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runOne, runExperiment } from '../src/experiment/runner.js';
import { scenarioById, SCENARIOS } from '../src/experiment/scenarios.js';
import { ExperimentStore } from '../src/experiment/store.js';
import { initDatabase } from '../src/db/database.js';
import { createApp } from '../src/server.js';
import { SEED, tempDbPath } from './helpers.js';

describe('Concurrency Lab runs', () => {
  test('Mode C concurrent run: second session waits for the lock, timeline is persisted', async () => {
    const run = await runOne({ seed: SEED, scenario: scenarioById('S1'), mode: 'C', schedule: 'CONCURRENT', pauseMs: 120 });
    assert.equal(run.correct, true);
    assert.equal(run.successfulReservations, 1);
    assert.equal(run.rejectedReservations, 1);
    assert.deepEqual(run.initialInventory.find((i) => i.sku === 'N1'), { sku: 'N1', physical: 5, reserved: 0, available: 5 });
    const locks = run.timeline.filter((e) => e.type === 'LOCK_ACQUIRED');
    assert.equal(locks.length, 2);
    // The second lock holder saw the first one's reservation (no stale read).
    const seen = locks.map((l) => l.detail.stock.find((s) => s.sku === 'N1').available).sort((a, b) => b - a);
    assert.equal(seen[0], 5);
    assert.ok(seen[1] === 1 || seen[1] === 2, `second session saw ${seen[1]}`);
    assert.ok(locks[1].offsetMs - locks[0].offsetMs >= 100, 'second lock waited for the first pause');

    const db = initDatabase(tempDbPath('store'), { seed: SEED });
    const store = new ExperimentStore(db);
    const report = { pauseMs: 120, seed: SEED, startedAt: run.startedAt, generatedAt: run.finishedAt, durationMs: run.durationMs, runs: [run] };
    const { runIds } = store.save(report, { kind: 'SINGLE' });
    const loaded = store.getRun(runIds[0]);
    assert.equal(loaded.timeline.length, run.timeline.length);
    assert.deepEqual(loaded.finalInventory, run.finalInventory);
    assert.equal(loaded.correct, true);
  });

  test('Mode B concurrent run: both sessions read the same stock before either writes', async () => {
    const run = await runOne({ seed: SEED, scenario: scenarioById('S1'), mode: 'B', schedule: 'CONCURRENT', pauseMs: 120 });
    const reads = run.timeline.filter((e) => e.type === 'READ_STOCK');
    const writes = run.timeline.filter((e) => e.type === 'WRITE_START');
    assert.equal(reads.length, 2);
    assert.ok(Math.max(...reads.map((e) => e.offsetMs)) < Math.min(...writes.map((e) => e.offsetMs)));
    assert.equal(run.successfulReservations, 2);
    assert.equal(run.oversoldUnits, 2);
    assert.equal(run.correct, false);
  });

  test('custom initial stock changes the expectation: with 7×N1 both S1 orders fit', async () => {
    const seed = { ...SEED, products: SEED.products.map((p) => (p.sku === 'N1' ? { ...p, physicalStock: 7 } : p)) };
    const run = await runOne({ seed, scenario: scenarioById('S1'), mode: 'C', schedule: 'CONCURRENT', pauseMs: 0 });
    assert.equal(run.successfulReservations, 2);
    assert.equal(run.correct, true);
  });
});

describe('HTTP: live updates, lab, exports, reset', () => {
  const dbPath = tempDbPath('lab-api');
  const seedPath = path.join(path.dirname(dbPath), 'seed.json');
  fs.writeFileSync(seedPath, JSON.stringify(SEED));
  let app;
  let base;
  before(async () => {
    app = createApp({ dbPath, seedPath, reportsDir: path.join(path.dirname(dbPath), 'reports') });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${app.server.address().port}`;
  });
  after(() => app.close());
  const post = (url, body, headers = {}) =>
    fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  test('a change by Manager X is pushed to Manager Y over SSE', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/stream`, { signal: ctrl.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const waitFor = async (needle) => {
      while (!buf.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
      }
    };
    await waitFor('event: hello');
    const r = await post('/api/orders', { manager: 'Manager X', lines: [{ sku: 'P1', quantity: 1 }] }, { 'Idempotency-Key': 'sse-1' });
    assert.equal(r.status, 201);
    await waitFor('event: change');
    const data = JSON.parse(buf.split('event: change\ndata: ')[1].split('\n')[0]);
    assert.deepEqual([data.kind, data.manager, data.orderId, data.result], ['ORDER_CONFIRMED', 'Manager X', 'ORD-00001', 'RESERVED']);
    ctrl.abort();
  });

  test('single lab run via API is persisted with its timeline', async () => {
    const r = await post('/api/lab/runs', { scenarioId: 'S2', mode: 'C', schedule: 'X_BEFORE_Y', pauseMs: 20 });
    assert.equal(r.status, 201);
    const run = await r.json();
    assert.equal(run.correct, true);
    assert.ok(run.timeline.some((e) => e.type === 'LOCK_ACQUIRED' && e.actor === 'X'));
    const again = await (await fetch(`${base}/api/lab/runs/${run.id}`)).json();
    assert.equal(again.id, run.id);
    const bad = await post('/api/lab/runs', { scenarioId: 'S9', mode: 'C', schedule: 'X_BEFORE_Y' });
    assert.equal(bad.status, 400);
    const badPause = await post('/api/lab/runs', { scenarioId: 'S1', mode: 'C', schedule: 'X_BEFORE_Y', pauseMs: 99999 });
    assert.equal((await badPause.json()).details.reason, 'PAUSE_INVALID');
    // Lab runs never touch the production inventory.
    const products = await (await fetch(`${base}/api/products`)).json();
    assert.deepEqual(products.map((p) => [p.sku, p.reservedQty]), [['F1', 0], ['N1', 0], ['P1', 1]]);
  });

  test('scenario reset endpoint requires confirmation and keeps history', async () => {
    assert.equal((await post('/api/scenario/reset', { manager: 'Manager X' })).status, 400);
    const r = await post('/api/scenario/reset', { manager: 'Manager X', confirm: true });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.cancelledOrders.length, 1);
    const audit = await (await fetch(`${base}/api/audit?type=RELEASE`)).json();
    assert.equal(audit.total, 1);
    assert.equal((await (await fetch(`${base}/api/consistency`)).json()).ok, true);
  });

  test('comparative batch: summary, CSV and printable report in Russian and Kazakh', { timeout: 120000 }, async () => {
    const r = await post('/api/lab/batches', { pauseMs: 60 });
    assert.equal(r.status, 201);
    const batch = await r.json();
    assert.equal(batch.runs.length, 36);
    assert.equal(batch.summary.C.correct, 12);
    assert.equal(batch.summary.C.correctnessPct, 100);
    assert.ok(batch.summary.A.oversellingIncidents > 0);
    assert.ok(batch.summary.B.failed > 0);

    const csv = await fetch(`${base}/api/reports/batches/${batch.batch.id}/runs.csv?lang=ru`);
    assert.match(csv.headers.get('content-disposition'), /attachment; filename="experiment-\d+-runs\.csv"/);
    const bytes = new Uint8Array(await csv.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM for Excel');
    const text = new TextDecoder().decode(bytes);
    assert.equal(text.trim().split('\r\n').length, 37);
    assert.match(text, /Сценарий/);

    const kz = await (await fetch(`${base}/api/reports/batches/${batch.batch.id}/print?lang=kz`)).text();
    assert.match(kz, /<html lang="kk">/);
    assert.match(kz, /Салыстырмалы/);
    const auditCsv = await (await fetch(`${base}/api/audit/export.csv?lang=kz`)).text();
    assert.match(auditCsv.split('\r\n')[0], /Менеджер/);
    const list = await (await fetch(`${base}/api/reports/batches`)).json();
    assert.ok(list.total >= 2);
  });
});

test('all 36 combinations exist', () => {
  assert.equal(SCENARIOS.length * 3 * 3, 36);
  assert.equal(typeof runExperiment, 'function');
});
