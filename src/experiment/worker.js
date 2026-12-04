// One manager session = one worker thread with its OWN database connection.
// Waits on a shared start signal, executes its steps in order and records a
// timestamped event stream (epoch ms, comparable across threads).
import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase } from '../db/database.js';
import { InventoryService } from '../services/inventory-service.js';
import { NaiveProcessor } from './naive-processor.js';
import { AppError, LostResponseError } from '../domain/errors.js';

const { dbPath, mode, steps, refs, pauseMs, signal, manager, actor } = workerData;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms) => {
  if (ms > 0) Atomics.wait(sleepCell, 0, 0, ms);
};
const now = () => performance.timeOrigin + performance.now();

const events = [];
let currentStep = null;
const emit = (type, detail = null) => events.push({ actor, step: currentStep, type, t: now(), detail });

const db = openDatabase(dbPath);
const exec = mode === 'C' ? makeAtomicExecutor() : makeNaiveExecutor();

function makeAtomicExecutor() {
  // The pause is applied while the write lock is held: the other session
  // must wait instead of reading the same stale values.
  const service = new InventoryService(db, {
    hooks: {
      afterLockedRead: (ctx) => {
        emit('LOCK_ACQUIRED', {
          locked: true,
          stock: ctx.products
            ? [...ctx.products.values()].map((p) => ({ sku: p.sku, physical: p.physical_stock, reserved: p.reserved_qty, available: p.physical_stock - p.reserved_qty }))
            : null,
        });
        if (pauseMs > 0) {
          emit('PAUSE_START', { ms: pauseMs, holdingLock: true });
          sleep(pauseMs);
          emit('PAUSE_END');
        }
      },
    },
  });
  return (step) => {
    const orderId = step.orderRef ? refs[step.orderRef] : undefined;
    const args = { manager: step.manager ?? manager, idempotencyKey: step.key, simulateLostResponse: !!step.lostResponse };
    let lost = false;
    let res;
    try {
      if (step.op === 'confirm') res = service.confirmNewOrder({ ...args, lines: step.lines });
      else if (step.op === 'fulfill') res = service.fulfillOrder({ ...args, orderId, lines: step.lines });
      else res = service.cancelOrder({ ...args, orderId });
    } catch (err) {
      if (err instanceof LostResponseError) {
        lost = true;
        res = err.committedResult;
      } else if (err instanceof AppError) {
        return { outcome: 'REJECTED', orderId, httpStatus: err.status, message: err.message, code: err.code, lost: false };
      } else throw err;
    }
    if (res.replayed) emit('IDEMPOTENT_REPLAY', { orderId: res.body.order?.id });
    return {
      outcome: res.body.result,
      orderId: res.body.order?.id,
      httpStatus: res.status,
      message: res.body.message || null,
      shortages: res.body.shortages || null,
      replayed: !!res.replayed,
      lost,
    };
  };
}

function makeNaiveExecutor() {
  const p = new NaiveProcessor(db, { mode, pauseMs, sleep, emit });
  return (step) => {
    const orderId = step.orderRef ? refs[step.orderRef] : undefined;
    const common = { manager: step.manager ?? manager, requestKey: step.key };
    let r;
    if (step.op === 'confirm') r = p.confirm({ ...common, lines: step.lines });
    else if (step.op === 'fulfill') r = p.fulfill({ ...common, orderId, lines: step.lines });
    else r = p.cancel({ ...common, orderId });
    // Naive modes have no idempotency: a "lost" response is simply not seen
    // by the client, which then sends the request again.
    return { outcome: r.result, orderId: r.orderId, message: r.message || null, shortages: r.shortages || null, replayed: false, lost: !!step.lostResponse };
  };
}

const signalView = new Int32Array(signal);
parentPort.postMessage({ type: 'ready' });
Atomics.wait(signalView, 0, 0); // common start signal
const results = [];
try {
  for (const [i, step] of steps.entries()) {
    currentStep = i + 1;
    const started = now();
    emit(step.retryOf !== undefined ? 'RETRY_SENT' : 'REQUEST_SENT', { op: step.op, lines: step.lines ?? null, orderRef: step.orderRef ?? null, key: step.key });
    const r = exec(step);
    if (r.lost) emit('RESPONSE_LOST', { committedOutcome: r.outcome, orderId: r.orderId });
    else emit('RESULT', { outcome: r.outcome, orderId: r.orderId, shortages: r.shortages, replayed: r.replayed });
    results.push({ ...r, startedAt: started, ms: Math.round((now() - started) * 10) / 10 });
  }
  parentPort.postMessage({ type: 'done', results, events });
} catch (err) {
  parentPort.postMessage({ type: 'error', message: err.message, results, events });
} finally {
  db.close();
}
