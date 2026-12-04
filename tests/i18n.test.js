// Translation integrity: EN/RU/KZ share one key set and placeholders, every
// key referenced by the UI exists, and RU/KZ are really translated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../src/config.js';

const load = (l) => JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public', 'i18n', `${l}.json`), 'utf8'));
const LANGS = { en: load('en'), ru: load('ru'), kz: load('kz') };

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}
const FLAT = Object.fromEntries(Object.entries(LANGS).map(([l, d]) => [l, flatten(d)]));
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('all three languages contain exactly the same keys', () => {
  const en = Object.keys(FLAT.en).sort();
  for (const l of ['ru', 'kz']) {
    const keys = Object.keys(FLAT[l]).sort();
    assert.deepEqual(en.filter((k) => !keys.includes(k)), [], `missing in ${l}`);
    assert.deepEqual(keys.filter((k) => !en.includes(k)), [], `extra in ${l}`);
  }
  assert.ok(en.length > 500, `only ${en.length} keys`);
});

test('every value is a non-empty string with the same placeholders', () => {
  for (const [l, flat] of Object.entries(FLAT)) {
    for (const [k, v] of Object.entries(flat)) {
      assert.equal(typeof v, 'string', `${l}:${k}`);
      assert.ok(v.trim().length > 0, `${l}:${k} is empty`);
      assert.equal(placeholders(v), placeholders(FLAT.en[k]), `${l}:${k} placeholders differ`);
    }
  }
});

test('Hallmark copy rules: no em/en dashes or middle-dot separators in any language', () => {
  for (const [l, flat] of Object.entries(FLAT)) {
    const bad = Object.entries(flat).filter(([, v]) => /[—–·]|--/.test(v)).map(([k]) => k);
    assert.deepEqual(bad, [], `${l} has dashes or middle dots`);
  }
});

test('Russian and Kazakh are translated, not copies of English', () => {
  const sameAllowed = /^(app\.title|common\.(sku|ms)|.*\.pdf|lab\.progress|labEvent\.PAUSE_END)$/;
  for (const l of ['ru', 'kz']) {
    const keys = Object.keys(FLAT.en).filter((k) => /[A-Za-z]{3,}/.test(FLAT.en[k].replace(/\{\w+\}/g, '')) && !sameAllowed.test(k));
    const copies = keys.filter((k) => FLAT[l][k] === FLAT.en[k]);
    assert.ok(copies.length <= 3, `${l} untranslated: ${copies.join(', ')}`);
    // No Latin words left in sentences (SKUs, codes and product names excepted).
    const latin = keys.filter((k) => /\b(the|and|order|stock|manager|reserved|available)\b/i.test(FLAT[l][k].replace(/\{\w+\}/g, '')));
    assert.deepEqual(latin, [], `${l} contains English words`);
  }
});

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sourceFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test('every static key used by the UI and server exists', () => {
  const files = [...sourceFiles(path.join(ROOT_DIR, 'public', 'js')), path.join(ROOT_DIR, 'public', 'index.html'), path.join(ROOT_DIR, 'src', 'experiment', 'print.js'), path.join(ROOT_DIR, 'src', 'server.js'), path.join(ROOT_DIR, 'src', 'util', 'i18n.js')];
  const used = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(?:\bt\(\s*(?:lang,\s*)?|\bL\(|data-i18n(?:-title|-placeholder|-aria)?=")'?([a-zA-Z]+\.[a-zA-Z0-9_.]+)['"]/g)) used.add(m[1]);
  }
  const missing = [...used].filter((k) => !(k in FLAT.en));
  assert.deepEqual(missing, []);
  assert.ok(used.size > 300, `only ${used.size} keys referenced`);
});

test('dynamic key families are complete', () => {
  const families = {
    nav: ['dashboard', 'inventory', 'orders', 'reservations', 'alerts', 'managers', 'lab', 'analytics', 'audit', 'reports', 'settings'],
    status: ['DRAFT', 'RESERVED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED', 'REJECTED'],
    reservationStatus: ['ACTIVE', 'CONSUMED', 'RELEASED'],
    stockState: ['OK', 'LOW_STOCK', 'OUT_OF_STOCK'],
    severity: ['CRITICAL', 'WARNING', 'INFO'],
    alertStatus: ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'],
    alertType: ['LOW_STOCK', 'OUT_OF_STOCK', 'RESERVATION_REJECTED'],
    alertDesc: ['LOW_STOCK', 'OUT_OF_STOCK', 'RESERVATION_REJECTED'],
    movement: ['SEED', 'RESERVE', 'RELEASE', 'FULFILL', 'ADJUST'],
    operation: ['SEED', 'CONFIRM', 'FULFILL', 'CANCEL', 'CREATE_DRAFT', 'UPDATE_DRAFT', 'SCENARIO_RESET', 'UPDATE_THRESHOLD'],
    outcome: ['SUCCESS', 'REJECTED', 'NOOP'],
    event: ['ORDER_CREATED', 'ORDER_UPDATED', 'RESERVATION_REQUESTED', 'RESERVATION_CONFIRMED', 'RESERVATION_REJECTED', 'PARTIAL_FULFILLMENT', 'FULL_FULFILLMENT', 'FULFILLMENT_REJECTED', 'ORDER_CANCELLED', 'CANCEL_NOOP', 'IDEMPOTENT_RETRY'],
    'timeline.op': ['CONFIRM_ORDER', 'CONFIRM_DRAFT', 'FULFILL_ORDER', 'CANCEL_ORDER'],
    live: ['ORDER_CONFIRMED', 'DRAFT_CREATED', 'DRAFT_UPDATED', 'ORDER_FULFILLED', 'ORDER_CANCELLED', 'ORDER_CHANGED', 'PRODUCT_UPDATED', 'ALERT_ACKNOWLEDGED', 'MANAGER_CREATED', 'SCENARIO_RESET', 'DATABASE_RESET', 'EXPERIMENT_FINISHED'],
    'lab.schedules': ['X_BEFORE_Y', 'Y_BEFORE_X', 'CONCURRENT'],
    'lab.op': ['confirm', 'fulfill', 'cancel'],
    'lab.outcome': ['RESERVED', 'REJECTED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED', 'ALREADY_CANCELLED'],
    labEvent: ['SETUP', 'START_BOTH', 'START_ONE', 'REQUEST_SENT', 'RETRY_SENT', 'LOCK_ACQUIRED', 'READ_STOCK', 'PAUSE_START', 'PAUSE_LOCKED', 'PAUSE_END', 'WRITE_START', 'COMMITTED', 'RESULT', 'RESPONSE_LOST', 'IDEMPOTENT_REPLAY'],
    'analytics.bucket': ['minute', 'hour', 'day'],
    'reports.kinds': ['SINGLE', 'COMPARATIVE'],
  };
  // Every rule code the reference checker can emit must be translatable.
  const checker = fs.readFileSync(path.join(ROOT_DIR, 'src', 'checker', 'reference-checker.js'), 'utf8');
  families.violation = [...new Set([...checker.matchAll(/fail\('([A-Z_]+)'/g)].map((m) => m[1]))];
  assert.ok(families.violation.length >= 15);
  for (const m of ['A', 'B', 'C']) families[`lab.modes.${m}`] = ['title', 'short', 'description'];
  for (const s of ['S1', 'S2', 'S3', 'S4']) families[`lab.scenarios.${s}`] = ['name', 'description'];
  for (const [prefix, keys] of Object.entries(families)) for (const k of keys) assert.ok(`${prefix}.${k}` in FLAT.en, `${prefix}.${k}`);
});

test('every validation reason and error code the server can send is translated', () => {
  const src = sourceFiles(path.join(ROOT_DIR, 'src')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  // NOT_IN_ORDER / EXCEEDS_REMAINING are per-line problem markers and
  // SCENARIO_RESET tags timeline data; none is sent as a validation reason.
  const internal = new Set(['NOT_IN_ORDER', 'EXCEEDS_REMAINING', 'SCENARIO_RESET']);
  const reasons = new Set([...src.matchAll(/reason: '([A-Z_]+)'/g)].map((m) => m[1]).filter((r) => !internal.has(r)));
  const codes = new Set([...src.matchAll(/(?:AppError\(\d+, |conflict\()'([A-Z_]+)'/g)].map((m) => m[1]));
  for (const r of reasons) assert.ok(`validation.${r}` in FLAT.en, `validation.${r}`);
  for (const c of codes) assert.ok(`errors.${c}` in FLAT.en, `errors.${c}`);
  assert.ok(reasons.size >= 20);
});
