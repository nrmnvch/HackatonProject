// Concurrency Lab / comparative experiment runner.
//
// Every run uses a FRESH sandbox database file (never the production one),
// seeded from the seed data (optionally with custom initial stock). Manager X
// and Manager Y are separate worker threads with separate SQLite connections.
// Modes A and B therefore can never touch production inventory.
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../db/database.js';
import { InventoryService } from '../services/inventory-service.js';
import { checkInventory } from '../checker/reference-checker.js';
import { expectedOutcomes } from '../checker/reference-model.js';
import { MODES, SCENARIOS, SCHEDULES } from './scenarios.js';
import { validationError } from '../domain/errors.js';

const WORKER_URL = new URL('./worker.js', import.meta.url);
const now = () => performance.timeOrigin + performance.now();
export const MAX_PAUSE_MS = 2000;

function startWorker(workerData) {
  const worker = new Worker(WORKER_URL, { workerData });
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));
  const done = new Promise((resolve, reject) => {
    worker.on('message', (msg) => {
      if (msg.type === 'ready') resolveReady();
      else if (msg.type === 'done') resolve(msg);
      else if (msg.type === 'error') reject(new Error(`Worker failed: ${msg.message}`));
    });
    worker.on('error', reject);
    worker.on('exit', (code) => code !== 0 && reject(new Error(`Worker exited with ${code}`)));
  });
  return { ready, done };
}

const release = (signal) => {
  const v = new Int32Array(signal);
  Atomics.store(v, 0, 1);
  Atomics.notify(v, 0);
};

async function runActors({ dbPath, mode, scenario, schedule, refs, pauseMs, mark }) {
  const data = (actor, signal) => ({ dbPath, mode, steps: scenario.actors[actor], refs, pauseMs, signal, manager: `Manager ${actor}`, actor });
  if (schedule === 'CONCURRENT') {
    // Both sessions block on ONE shared start signal.
    const shared = new SharedArrayBuffer(4);
    const x = startWorker(data('X', shared));
    const y = startWorker(data('Y', shared));
    await Promise.all([x.ready, y.ready]);
    mark('START_SIGNAL', 'both');
    release(shared);
    const [rx, ry] = await Promise.all([x.done, y.done]);
    return { X: rx, Y: ry };
  }
  const order = schedule === 'X_BEFORE_Y' ? ['X', 'Y'] : ['Y', 'X'];
  const out = {};
  for (const actor of order) {
    const signal = new SharedArrayBuffer(4);
    const w = startWorker(data(actor, signal));
    await w.ready;
    mark('START_SIGNAL', actor);
    release(signal);
    out[actor] = await w.done;
  }
  return out;
}

const stockSnapshot = (db) =>
  db
    .prepare('SELECT sku, physical_stock AS physical, reserved_qty AS reserved FROM products ORDER BY sku')
    .all()
    .map((r) => ({ sku: r.sku, physical: r.physical, reserved: r.reserved, available: r.physical - r.reserved }));

function describeOutcomes(outcomes) {
  return Object.entries(outcomes)
    .map(([id, o]) => `${id} ${o.outcome}${o.sameAsOriginal === undefined ? '' : o.sameAsOriginal ? ' (same order)' : ' (NEW order)'}`)
    .join(', ');
}
const describeStock = (stock) =>
  Object.entries(stock)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([sku, s]) => `${sku} avail ${s.physical - s.reserved}`)
    .join(' · ');
const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

/** Seed with optional custom initial stock { SKU: qty }. */
export function experimentSeed(seed, initialStock) {
  if (!initialStock) return seed;
  if (typeof initialStock !== 'object' || Array.isArray(initialStock)) {
    throw validationError('initialStock must be an object of { SKU: quantity }', { reason: 'STOCK_NUMBER_INVALID', field: 'initialStock' });
  }
  const known = new Set(seed.products.map((p) => p.sku));
  for (const [sku, q] of Object.entries(initialStock)) {
    if (!known.has(sku)) throw validationError(`Unknown SKU: ${sku}`, { reason: 'SKU_UNKNOWN', sku });
    if (!Number.isInteger(q) || q < 0 || q > 1000) {
      throw validationError(`Initial stock for ${sku} must be a whole number between 0 and 1000`, { reason: 'STOCK_NUMBER_INVALID', sku, field: 'initialStock', value: q });
    }
  }
  return { ...seed, products: seed.products.map((p) => ({ ...p, physicalStock: initialStock[p.sku] ?? p.physicalStock })) };
}

export function validatePause(pauseMs) {
  if (pauseMs === undefined) return 150;
  if (!Number.isInteger(pauseMs) || pauseMs < 0 || pauseMs > MAX_PAUSE_MS) {
    throw validationError(`pauseMs must be a whole number between 0 and ${MAX_PAUSE_MS}`, { reason: 'PAUSE_INVALID', max: MAX_PAUSE_MS, value: pauseMs });
  }
  return pauseMs;
}

export async function runOne({ seed, scenario, mode, schedule, pauseMs = 150, workDir }) {
  const ownDir = !workDir;
  const dir = workDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'businesstech-lab-'));
  const dbPath = path.join(dir, `${scenario.id}-${mode}-${schedule}.db`);
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(dbPath + ext, { force: true });
  // Baseline schema (no reserved<=physical CHECK) for every mode — see schema.js.
  const db = initDatabase(dbPath, { seed, strict: false, forceReset: true });
  const timeline = [];
  const mark = (type, actor, detail = null) => timeline.push({ actor, step: null, type, t: now(), detail });
  try {
    const startedAt = now();
    const setupService = new InventoryService(db);
    const refs = {};
    for (const s of scenario.setup) {
      const r = setupService.confirmNewOrder({ lines: s.lines, manager: s.manager, idempotencyKey: s.key });
      refs[s.ref] = r.body.order.id;
      mark('SETUP', 'system', { ref: s.ref, orderId: r.body.order.id, lines: s.lines, outcome: r.body.result });
    }
    const initialInventory = stockSnapshot(db);

    const actors = await runActors({ dbPath, mode, scenario, schedule, refs, pauseMs, mark });
    const finishedAt = now();
    for (const a of ['X', 'Y']) timeline.push(...actors[a].events);
    timeline.sort((a, b) => a.t - b.t);

    // Actual committed outcomes per step.
    const actualOutcomes = {};
    for (const actor of ['X', 'Y']) {
      scenario.actors[actor].forEach((step, i) => {
        const r = actors[actor].results[i];
        const entry = { outcome: r.outcome };
        if (step.retryOf !== undefined) entry.sameAsOriginal = r.orderId === actors[actor].results[step.retryOf].orderId;
        actualOutcomes[`${actor}${i + 1}`] = entry;
      });
    }
    const check = checkInventory(db, seed);
    const finalInventory = stockSnapshot(db);
    const actualStock = Object.fromEntries(finalInventory.map((s) => [s.sku, { physical: s.physical, reserved: s.reserved }]));

    // Counted from the sandbox database, not from what the workers claimed.
    const actorKeys = ['X', 'Y'].flatMap((a) => scenario.actors[a].filter((s) => s.op === 'confirm').map((s) => s.key));
    const orderRows = actorKeys.length
      ? db.prepare(`SELECT status FROM orders WHERE request_key IN (${actorKeys.map(() => '?').join(',')})`).all(...actorKeys)
      : [];
    const successfulReservations = orderRows.filter((o) => o.status !== 'REJECTED' && o.status !== 'DRAFT').length;
    const rejectedReservations = orderRows.filter((o) => o.status === 'REJECTED').length;

    const allowed = expectedOutcomes(seed, scenario, schedule);
    const matched = allowed.find(
      (e) =>
        JSON.stringify(sortKeys(e.stock)) === JSON.stringify(sortKeys(actualStock)) &&
        Object.entries(e.outcomes).every(([id, o]) => JSON.stringify(o) === JSON.stringify(actualOutcomes[id])),
    );
    const t0 = timeline.length ? Math.min(startedAt, timeline[0].t) : startedAt;
    return {
      scenarioId: scenario.id,
      scenario: scenario.name,
      mode,
      schedule,
      pauseMs,
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date(finishedAt).toISOString(),
      durationMs: Math.round(finishedAt - startedAt),
      xRequest: scenario.actors.X,
      yRequest: scenario.actors.Y,
      setup: scenario.setup,
      initialInventory,
      finalInventory,
      inventory: finalInventory,
      expected: allowed.map((e) => `${describeOutcomes(e.outcomes)} ⇒ ${describeStock(e.stock)}`),
      expectedOutcomes: allowed,
      actual: `${describeOutcomes(actualOutcomes)} ⇒ ${describeStock(actualStock)}`,
      actualOutcomes,
      successfulReservations,
      rejectedReservations,
      oversoldUnits: check.oversoldUnits,
      duplicateModifications: check.duplicateModifications,
      matchesReferenceModel: !!matched,
      consistencyOk: check.ok,
      correct: !!matched && check.ok,
      violations: check.violations,
      steps: { X: actors.X.results, Y: actors.Y.results },
      timeline: timeline.map((e, i) => ({ seq: i + 1, ...e, at: new Date(e.t).toISOString(), offsetMs: Math.round((e.t - t0) * 10) / 10 })),
    };
  } finally {
    db.close();
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(dbPath + ext, { force: true });
    if (ownDir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function summarize(runs, modes = [...new Set(runs.map((r) => r.mode))]) {
  return Object.fromEntries(
    modes.map((m) => {
      const r = runs.filter((x) => x.mode === m);
      const correct = r.filter((x) => x.correct).length;
      return [
        m,
        {
          label: MODES.find((x) => x.id === m).label,
          correct,
          failed: r.length - correct,
          total: r.length,
          correctnessPct: r.length ? Math.round((correct / r.length) * 1000) / 10 : null,
          oversoldUnits: r.reduce((a, x) => a + x.oversoldUnits, 0),
          oversellingIncidents: r.filter((x) => x.oversoldUnits > 0).length,
          duplicateModifications: r.reduce((a, x) => a + x.duplicateModifications, 0),
          duplicateIncidents: r.filter((x) => x.duplicateModifications > 0).length,
        },
      ];
    }),
  );
}

export async function runExperiment({
  seed,
  pauseMs = 150,
  modes = MODES.map((m) => m.id),
  scenarios = SCENARIOS,
  schedules = SCHEDULES.map((s) => s.id),
  onProgress,
} = {}) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'businesstech-exp-'));
  const started = Date.now();
  const runs = [];
  const total = modes.length * scenarios.length * schedules.length;
  try {
    for (const mode of modes) {
      for (const scenario of scenarios) {
        for (const schedule of schedules) {
          const run = await runOne({ seed, scenario, mode, schedule, pauseMs, workDir });
          runs.push(run);
          onProgress?.(run, { done: runs.length, total });
        }
      }
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  return {
    generatedAt: new Date().toISOString(),
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    pauseMs,
    seed,
    scenarios: SCENARIOS.map(({ id, name, description }) => ({ id, name, description })),
    schedules: SCHEDULES,
    summary: summarize(runs, modes),
    runs,
  };
}
