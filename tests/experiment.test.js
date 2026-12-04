// The comparative experiment must show the naive modes failing and Mode C
// passing every one of its 12 runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runExperiment } from '../src/experiment/runner.js';
import { SEED } from './helpers.js';

test('comparative experiment: Mode C 12/12, Modes A and B fail', { timeout: 180000 }, async () => {
  const report = await runExperiment({ seed: SEED, pauseMs: 100 });
  assert.equal(report.runs.length, 36);
  const { A, B, C } = report.summary;
  assert.equal(C.correct, 12, JSON.stringify(report.runs.filter((r) => r.mode === 'C' && !r.correct), null, 1));
  assert.equal(C.oversoldUnits, 0);
  assert.equal(C.duplicateModifications, 0);
  assert.ok(A.correct < 12 && A.oversoldUnits > 0, 'Mode A oversells');
  assert.ok(B.correct < 12, 'Mode B fails under concurrency / retries');
  const bRace = report.runs.find((r) => r.mode === 'B' && r.scenarioId === 'S1' && r.schedule === 'CONCURRENT');
  assert.equal(bRace.correct, false);
  assert.ok(bRace.oversoldUnits > 0);
  // Sequential competing orders are handled correctly by Mode B: the bug is the race.
  for (const schedule of ['X_BEFORE_Y', 'Y_BEFORE_X']) {
    assert.equal(report.runs.find((r) => r.mode === 'B' && r.scenarioId === 'S1' && r.schedule === schedule).correct, true);
  }
});
