// Real concurrency: each manager is a worker thread with its own SQLite
// connection to the same database file; both wait on one start signal.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runOne } from '../src/experiment/runner.js';
import { scenarioById } from '../src/experiment/scenarios.js';
import { SEED } from './helpers.js';

const workDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'businesstech-conc-'));
const avail = (run) => Object.fromEntries(run.inventory.map((i) => [i.sku, i.available]));
const phys = (run) => Object.fromEntries(run.inventory.map((i) => [i.sku, i.physical]));

describe('two concurrent competing orders (Mode C)', () => {
  for (let i = 1; i <= 5; i++) {
    test(`exactly one of X(4×N1,1×P1) / Y(3×N1,1×F1) is reserved — attempt ${i}`, async () => {
      const run = await runOne({ seed: SEED, scenario: scenarioById('S2'), mode: 'C', schedule: 'CONCURRENT', pauseMs: 100, workDir: workDir() });
      const [x] = run.steps.X;
      const [y] = run.steps.Y;
      const outcomes = [x.outcome, y.outcome].sort();
      assert.deepEqual(outcomes, ['REJECTED', 'RESERVED']);
      if (x.outcome === 'RESERVED') assert.deepEqual(avail(run), { F1: 2, N1: 1, P1: 2 });
      else assert.deepEqual(avail(run), { F1: 1, N1: 2, P1: 3 });
      assert.deepEqual(phys(run), { F1: 2, N1: 5, P1: 3 }, 'reservation never changes physical stock');
      assert.equal(run.oversoldUnits, 0);
      assert.deepEqual(run.violations, []);
      assert.equal(run.correct, true);
    });
  }

  test('the same idempotency key sent by two sessions at once creates one order', async () => {
    const lines = [{ sku: 'N1', quantity: 2 }];
    const scenario = {
      id: 'T-dup',
      name: 'same key twice',
      setup: [],
      actors: { X: [{ op: 'confirm', key: 'shared-key', manager: 'Manager X', lines }], Y: [{ op: 'confirm', key: 'shared-key', manager: 'Manager X', lines }] },
    };
    const run = await runOne({ seed: SEED, scenario, mode: 'C', schedule: 'CONCURRENT', pauseMs: 100, workDir: workDir() });
    assert.equal(run.steps.X[0].orderId, run.steps.Y[0].orderId);
    assert.equal([run.steps.X[0], run.steps.Y[0]].filter((s) => s.replayed).length, 1);
    assert.deepEqual(avail(run), { F1: 2, N1: 3, P1: 3 });
    assert.equal(run.duplicateModifications, 0);
    assert.equal(run.correct, true);
  });
});

describe('naive Mode B really races (control)', () => {
  test('both competing orders are accepted ⇒ N1 oversold by 2', async () => {
    const run = await runOne({ seed: SEED, scenario: scenarioById('S2'), mode: 'B', schedule: 'CONCURRENT', pauseMs: 100, workDir: workDir() });
    assert.deepEqual([run.steps.X[0].outcome, run.steps.Y[0].outcome], ['RESERVED', 'RESERVED']);
    assert.equal(run.oversoldUnits, 2);
    assert.equal(run.correct, false);
  });
});
