import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { initDatabase, loadSeedFile, resetAndSeed, schemaVersion } from './db/database.js';
import { InventoryService } from './services/inventory-service.js';
import { Queries } from './services/queries.js';
import { checkInventory } from './checker/reference-checker.js';
import { AppError, LostResponseError, validationError } from './domain/errors.js';
import { ExperimentStore } from './experiment/store.js';
import { SCENARIOS, SCHEDULES, MODES, scenarioById } from './experiment/scenarios.js';
import { experimentSeed, runExperiment, runOne, validatePause } from './experiment/runner.js';
import { writeReport } from './experiment/report.js';
import { renderPrintableReport } from './experiment/print.js';
import { toCsv } from './util/csv.js';
import { t, normalizeLang, describe } from './util/i18n.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const MAX_BODY = 100 * 1024;

function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
    ...headers,
  });
  res.end(data);
}

function sendFile(res, { body, type, filename, inline = false }) {
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new AppError(400, 'VALIDATION_ERROR', 'Body must be a JSON object', { reason: 'BODY_NOT_OBJECT' }));
        }
        resolve(parsed);
      } catch {
        reject(new AppError(400, 'INVALID_JSON', 'Body is not valid JSON', { reason: 'INVALID_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const file = path.resolve(config.publicDir, rel);
  if (!file.startsWith(config.publicDir + path.sep)) return sendJson(res, 403, { error: 'FORBIDDEN', message: 'Forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) {
      if (!path.extname(rel)) return serveStatic(req, res, '/'); // SPA fallback
      return sendJson(res, 404, { error: 'NOT_FOUND', message: 'File not found' });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const AUDIT_COLUMNS = [
  'id', 'createdAt', 'operationId', 'operationType', 'operationStatus', 'movementType', 'sku', 'quantity',
  'physicalBefore', 'physicalAfter', 'physicalChange', 'reservedBefore', 'reservedAfter', 'reservedChange',
  'availableBefore', 'availableAfter', 'orderId', 'manager', 'idempotencyKey',
];

export function createApp({ dbPath = config.dbPath, seedPath = config.seedPath, reportsDir = config.reportsDir } = {}) {
  const seed = loadSeedFile(seedPath);
  const db = initDatabase(dbPath, { seed });
  const service = new InventoryService(db);
  const queries = new Queries(db);
  const store = new ExperimentStore(db);
  const sseClients = new Set();
  let labBusy = false;

  const broadcast = (event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify({ ...data, at: new Date().toISOString() })}\n\n`;
    for (const res of sseClients) res.write(msg);
  };
  const heartbeat = setInterval(() => {
    for (const res of sseClients) res.write(': ping\n\n');
  }, 25000);
  heartbeat.unref();

  const commandOptions = (req, body) => ({
    manager: body.manager ?? req.headers['x-manager'],
    idempotencyKey: req.headers['idempotency-key'] ?? body.idempotencyKey,
    simulateLostResponse: req.headers['x-simulate-lost-response'] === '1' || body.simulateLostResponse === true,
  });

  async function withLab(fn) {
    if (labBusy) throw new AppError(409, 'LAB_BUSY', 'Another experiment is running, please wait', { reason: 'LAB_BUSY' });
    labBusy = true;
    try {
      return await fn();
    } finally {
      labBusy = false;
    }
  }

  async function route(req, res, url) {
    const { pathname, searchParams: sp } = url;
    const qp = Object.fromEntries(sp);
    const method = req.method;
    const m = (re) => pathname.match(re);
    const lang = normalizeLang(qp.lang);
    let match;

    if (method === 'GET') {
      if (pathname === '/api/health') return sendJson(res, 200, { ok: true });
      if (pathname === '/api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`event: hello\ndata: ${JSON.stringify({ clients: sseClients.size + 1 })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }
      if (pathname === '/api/meta') {
        return sendJson(res, 200, { schemaVersion: schemaVersion(db), seed, modes: MODES, schedules: SCHEDULES, scenarios: SCENARIOS, liveClients: sseClients.size });
      }
      if (pathname === '/api/products') return sendJson(res, 200, service.listProducts());
      if (pathname === '/api/dashboard') return sendJson(res, 200, queries.dashboard());
      if (pathname === '/api/orders') return sendJson(res, 200, service.listOrders(qp));
      if ((match = m(/^\/api\/orders\/([A-Za-z0-9-]+)$/))) {
        const order = service.getOrder(match[1], { withTimeline: true });
        return sendJson(res, 200, { ...order, movements: service.listMovements({ orderId: match[1] }) });
      }
      if (pathname === '/api/reservations') return sendJson(res, 200, queries.reservations(qp));
      if (pathname === '/api/alerts') return sendJson(res, 200, queries.alerts(qp));
      if (pathname === '/api/managers') return sendJson(res, 200, queries.managers());
      if (pathname === '/api/audit') return sendJson(res, 200, queries.audit(qp));
      if (pathname === '/api/audit/facets') return sendJson(res, 200, queries.auditFacets());
      if (pathname === '/api/audit/export.csv') {
        const rows = queries.auditAll(qp);
        const cols = AUDIT_COLUMNS.map((c) => ({ key: c, label: t(lang, `csv.audit.${c}`) }));
        return sendFile(res, { body: toCsv(cols, rows), type: 'text/csv; charset=utf-8', filename: `audit-log-${new Date().toISOString().slice(0, 10)}.csv` });
      }
      if (pathname === '/api/operations') return sendJson(res, 200, queries.operations(qp));
      if (pathname === '/api/analytics') return sendJson(res, 200, queries.analytics(qp));
      if (pathname === '/api/consistency') return sendJson(res, 200, checkInventory(db, seed));
      if (pathname === '/api/seed') return sendJson(res, 200, loadSeedFile(seedPath));
      if (pathname === '/api/lab/scenarios') return sendJson(res, 200, { scenarios: SCENARIOS, modes: MODES, schedules: SCHEDULES });
      if ((match = m(/^\/api\/lab\/runs\/(\d+)$/))) return sendJson(res, 200, store.getRun(Number(match[1])));
      if (pathname === '/api/reports/batches') return sendJson(res, 200, store.listBatches(qp));
      if ((match = m(/^\/api\/reports\/batches\/(\d+)$/))) return sendJson(res, 200, store.getBatch(Number(match[1])));
      if ((match = m(/^\/api\/reports\/batches\/(\d+)\/runs\.csv$/))) {
        const { runs } = store.getBatch(Number(match[1]));
        const L = (k) => t(lang, `csv.runs.${k}`);
        const cols = [
          { label: L('runId'), key: 'id' },
          { label: L('batchId'), key: 'batchId' },
          { label: L('startedAt'), key: 'startedAt' },
          { label: L('finishedAt'), key: 'finishedAt' },
          { label: L('scenario'), value: (r) => `${r.scenarioId} ${t(lang, `lab.scenarios.${r.scenarioId}.name`)}` },
          { label: L('mode'), key: 'mode' },
          { label: L('schedule'), value: (r) => t(lang, `lab.schedules.${r.schedule}`) },
          { label: L('pauseMs'), key: 'pauseMs' },
          { label: L('xRequest'), value: (r) => describe.steps(lang, r.xRequest) },
          { label: L('yRequest'), value: (r) => describe.steps(lang, r.yRequest) },
          { label: L('expected'), value: (r) => r.expectedOutcomes.map((e) => `${describe.outcomes(lang, e.outcomes)} => ${describe.stock(lang, e.stock)}`).join(` | ${t(lang, 'lab.or')} | `) },
          { label: L('actual'), value: (r) => `${describe.outcomes(lang, r.actualOutcomes)} => ${describe.stock(lang, Object.fromEntries(r.finalInventory.map((i) => [i.sku, i])))}` },
          { label: L('initialInventory'), value: (r) => describe.inventory(r.initialInventory) },
          { label: L('finalInventory'), value: (r) => describe.inventory(r.finalInventory) },
          { label: L('successfulReservations'), key: 'successfulReservations' },
          { label: L('rejectedReservations'), key: 'rejectedReservations' },
          { label: L('oversoldUnits'), key: 'oversoldUnits' },
          { label: L('duplicateModifications'), key: 'duplicateModifications' },
          { label: L('durationMs'), key: 'durationMs' },
          { label: L('correct'), value: (r) => (r.correct ? t(lang, 'lab.correctYes') : t(lang, 'lab.correctNo')) },
          { label: L('violations'), value: (r) => r.violations.map((v) => (typeof v === 'string' ? v : t(lang, `violation.${v.rule}`, { ...v.params, status: v.params?.status ? t(lang, `status.${v.params.status}`) : undefined, type: v.params?.type ? t(lang, `movement.${v.params.type}`) : undefined }))).join(' | ') },
        ];
        return sendFile(res, { body: toCsv(cols, runs), type: 'text/csv; charset=utf-8', filename: `experiment-${match[1]}-runs.csv` });
      }
      if ((match = m(/^\/api\/reports\/batches\/(\d+)\/print$/))) {
        const html = renderPrintableReport(store.getBatch(Number(match[1])), lang);
        return sendFile(res, { body: html, type: 'text/html; charset=utf-8', filename: `experiment-${match[1]}.html`, inline: true });
      }
      if (pathname === '/api/experiment/report') {
        const latest = store.latestComparative();
        if (!latest) return sendJson(res, 404, { error: 'NOT_FOUND', message: 'No experiment has been run yet' });
        return sendJson(res, 200, latest);
      }
      if (pathname.startsWith('/api/')) throw new AppError(404, 'NOT_FOUND', `No route GET ${pathname}`);
      return serveStatic(req, res, pathname);
    }

    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const body = await readBody(req);
      let result;
      let change = null; // what to broadcast to other sessions
      if (method === 'POST' && pathname === '/api/orders') {
        result = service.confirmNewOrder({ lines: body.lines, ...commandOptions(req, body) });
        change = 'ORDER_CONFIRMED';
      } else if (method === 'POST' && pathname === '/api/orders/drafts') {
        result = service.createDraft({ lines: body.lines, manager: body.manager ?? req.headers['x-manager'] });
        change = 'DRAFT_CREATED';
      } else if (method === 'PUT' && (match = m(/^\/api\/orders\/([A-Za-z0-9-]+)$/))) {
        result = service.updateDraft({ orderId: match[1], lines: body.lines, manager: body.manager ?? req.headers['x-manager'] });
        change = 'DRAFT_UPDATED';
      } else if (method === 'POST' && (match = m(/^\/api\/orders\/([A-Za-z0-9-]+)\/confirm$/))) {
        result = service.confirmDraft({ orderId: match[1], ...commandOptions(req, body) });
        change = 'ORDER_CONFIRMED';
      } else if (method === 'POST' && (match = m(/^\/api\/orders\/([A-Za-z0-9-]+)\/fulfill$/))) {
        result = service.fulfillOrder({ orderId: match[1], lines: body.lines, ...commandOptions(req, body) });
        change = 'ORDER_FULFILLED';
      } else if (method === 'POST' && (match = m(/^\/api\/orders\/([A-Za-z0-9-]+)\/cancel$/))) {
        result = service.cancelOrder({ orderId: match[1], ...commandOptions(req, body) });
        change = 'ORDER_CANCELLED';
      } else if (method === 'POST' && pathname === '/api/products') {
        result = service.createProduct({
          sku: body.sku,
          name: body.name,
          physicalStock: body.physicalStock,
          priceKzt: body.priceKzt,
          lowStockThreshold: body.lowStockThreshold,
          manager: body.manager ?? req.headers['x-manager'],
          idempotencyKey: req.headers['idempotency-key'] ?? body.idempotencyKey,
        });
        change = 'PRODUCT_CREATED';
      } else if (method === 'PATCH' && (match = m(/^\/api\/products\/([A-Za-z0-9_-]+)$/))) {
        result = service.updateProduct({ sku: match[1], lowStockThreshold: body.lowStockThreshold, manager: body.manager ?? req.headers['x-manager'] });
        change = 'PRODUCT_UPDATED';
      } else if (method === 'POST' && (match = m(/^\/api\/alerts\/(\d+)\/acknowledge$/))) {
        result = service.acknowledgeAlert({ alertId: Number(match[1]), manager: body.manager ?? req.headers['x-manager'] });
        change = 'ALERT_ACKNOWLEDGED';
      } else if (method === 'POST' && pathname === '/api/managers') {
        result = service.createManager({ name: body.name });
        change = 'MANAGER_CREATED';
      } else if (method === 'POST' && pathname === '/api/scenario/reset') {
        if (body.confirm !== true) throw validationError('Send {"confirm": true} to reset the scenario', { reason: 'CONFIRMATION_REQUIRED' });
        const defaults = Object.fromEntries(loadSeedFile(seedPath).products.map((p) => [p.sku, p.physicalStock]));
        result = service.scenarioReset({ stock: body.stock ?? {}, manager: body.manager ?? req.headers['x-manager'], defaults });
        change = 'SCENARIO_RESET';
      } else if (method === 'POST' && pathname === '/api/admin/reset') {
        if (body.confirm !== 'DELETE ALL DATA' && body.confirm !== true) {
          throw validationError('Send {"confirm": true} to wipe the database', { reason: 'CONFIRMATION_REQUIRED' });
        }
        resetAndSeed(db, loadSeedFile(seedPath));
        result = { status: 200, body: { result: 'RESET', products: service.listProducts() } };
        change = 'DATABASE_RESET';
      } else if (method === 'POST' && pathname === '/api/lab/runs') {
        const scenario = scenarioById(body.scenarioId);
        if (!scenario) throw validationError('Unknown scenario', { reason: 'SCENARIO_UNKNOWN' });
        if (!MODES.some((x) => x.id === body.mode)) throw validationError('Unknown mode', { reason: 'MODE_UNKNOWN' });
        if (!SCHEDULES.some((x) => x.id === body.schedule)) throw validationError('Unknown schedule', { reason: 'SCHEDULE_UNKNOWN' });
        const pauseMs = validatePause(body.pauseMs);
        const runSeed = experimentSeed(loadSeedFile(seedPath), body.initialStock);
        const saved = await withLab(async () => {
          const started = Date.now();
          const run = await runOne({ seed: runSeed, scenario, mode: body.mode, schedule: body.schedule, pauseMs });
          const report = { pauseMs, seed: runSeed, startedAt: new Date(started).toISOString(), generatedAt: new Date().toISOString(), durationMs: Date.now() - started, runs: [run] };
          return store.save(report, { kind: 'SINGLE', startedBy: body.manager ?? null, initialStock: body.initialStock ?? null });
        });
        result = { status: 201, body: store.getRun(saved.runIds[0]) };
        change = 'EXPERIMENT_FINISHED';
      } else if (method === 'POST' && (pathname === '/api/lab/batches' || pathname === '/api/experiment/run')) {
        const pauseMs = validatePause(body.pauseMs);
        const runSeed = experimentSeed(loadSeedFile(seedPath), body.initialStock);
        const saved = await withLab(async () => {
          const report = await runExperiment({
            seed: runSeed,
            pauseMs,
            onProgress: (run, p) => broadcast('lab-progress', { ...p, scenarioId: run.scenarioId, mode: run.mode, schedule: run.schedule, correct: run.correct }),
          });
          writeReport(report, reportsDir);
          return store.save(report, { kind: 'COMPARATIVE', startedBy: body.manager ?? null, initialStock: body.initialStock ?? null });
        });
        result = { status: 201, body: store.getBatch(saved.batchId) };
        change = 'EXPERIMENT_FINISHED';
      } else {
        throw new AppError(404, 'NOT_FOUND', `No route ${method} ${pathname}`);
      }
      if (change && !result.replayed && result.status < 500) {
        broadcast('change', {
          kind: change,
          manager: body.manager ?? req.headers['x-manager'] ?? null,
          orderId: result.body?.order?.id ?? null,
          result: result.body?.result ?? result.body?.error ?? null,
          tabId: req.headers['x-tab-id'] ?? null,
        });
      }
      return sendJson(res, result.status, result.body, result.replayed ? { 'Idempotent-Replayed': 'true' } : {});
    }
    throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      await route(req, res, url);
    } catch (err) {
      if (err instanceof LostResponseError) {
        // The transaction is committed: tell the other sessions, then drop the
        // connection so this client never sees the response (network failure).
        broadcast('change', { kind: 'ORDER_CHANGED', manager: req.headers['x-manager'] ?? null, orderId: err.committedResult.body?.order?.id ?? null, tabId: req.headers['x-tab-id'] ?? null });
        req.socket.destroy();
        return;
      }
      if (err instanceof AppError) return sendJson(res, err.status, err.toJSON());
      if (/AUDIT_APPEND_ONLY/.test(err.message)) return sendJson(res, 409, { error: 'AUDIT_APPEND_ONLY', message: err.message });
      console.error(err);
      sendJson(res, 500, { error: 'INTERNAL_ERROR', message: 'Unexpected server error' });
    }
  });

  const close = () =>
    new Promise((resolve) => {
      clearInterval(heartbeat);
      for (const res of sseClients) res.end();
      sseClients.clear();
      server.close(() => {
        db.close();
        resolve();
      });
      server.closeAllConnections?.();
    });

  return { server, db, service, queries, store, close };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = createApp();
  server.listen(config.port, () => {
    console.log(`BusinessTech inventory running at http://localhost:${config.port}`);
    console.log(`Database: ${config.dbPath}`);
  });
}
