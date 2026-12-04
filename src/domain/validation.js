import { createHash } from 'node:crypto';
import { validationError } from './errors.js';

export const MAX_LINES = 100;
export const MAX_QUANTITY = 1_000_000;
export const SKU_RE = /^[A-Za-z0-9_-]{1,32}$/;

// Every validation error carries details.reason (a stable code) plus params,
// so clients can show a translated message.

export function validateManager(manager) {
  if (manager === undefined || manager === null || manager === '') return 'Manager';
  if (typeof manager !== 'string' || manager.trim().length === 0 || manager.length > 64) {
    throw validationError('manager must be a non-empty string of at most 64 characters', { reason: 'MANAGER_INVALID' });
  }
  return manager.trim();
}

export function validateIdempotencyKey(key) {
  if (typeof key !== 'string' || key.trim().length === 0) {
    throw validationError('An Idempotency-Key is required for this operation', { reason: 'KEY_REQUIRED' });
  }
  if (key.length > 200) throw validationError('Idempotency-Key must be at most 200 characters', { reason: 'KEY_TOO_LONG' });
  return key;
}

/** Strict positive integer check: rejects 0, negatives, fractions, strings, NaN. */
export function validateQuantity(value, { line, sku } = {}) {
  const where = line ? `Line ${line}${sku ? ` (${sku})` : ''}: ` : '';
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw validationError(`${where}quantity must be a whole number`, { reason: 'QUANTITY_INTEGER', line, sku, value });
  }
  if (value <= 0) throw validationError(`${where}quantity must be greater than zero`, { reason: 'QUANTITY_POSITIVE', line, sku, value });
  if (value > MAX_QUANTITY) {
    throw validationError(`${where}quantity must be at most ${MAX_QUANTITY}`, { reason: 'QUANTITY_MAX', line, sku, value, max: MAX_QUANTITY });
  }
  return value;
}

/** Non-negative integer (stock levels, thresholds). */
export function validateStockNumber(value, { field, sku }) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_QUANTITY) {
    throw validationError(`${field} for ${sku} must be a whole number between 0 and ${MAX_QUANTITY}`, {
      reason: 'STOCK_NUMBER_INVALID',
      field,
      sku,
      value,
    });
  }
  return value;
}

export const MAX_PRODUCT_NAME = 120;
export const MAX_PRICE_KZT = 1_000_000_000;

/**
 * New catalogue product → { sku, name, physicalStock, priceKzt, lowStockThreshold }.
 * Each failure names the offending field so the form can mark it.
 */
export function validateNewProduct(input = {}) {
  const fail = (field, reason, extra = {}) => {
    throw validationError(`${field} is invalid`, { reason, field, ...extra });
  };
  const sku = typeof input.sku === 'string' ? input.sku.trim() : '';
  if (!sku) fail('sku', 'PRODUCT_SKU_REQUIRED');
  if (!SKU_RE.test(sku)) fail('sku', 'PRODUCT_SKU_INVALID', { sku });
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) fail('name', 'PRODUCT_NAME_REQUIRED');
  if (name.length > MAX_PRODUCT_NAME) fail('name', 'PRODUCT_NAME_TOO_LONG', { max: MAX_PRODUCT_NAME });
  const whole = (field, value, max) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
      fail(field, 'PRODUCT_NUMBER_INVALID', { max });
    }
    return value;
  };
  return {
    sku,
    name,
    physicalStock: whole('physicalStock', input.physicalStock, MAX_QUANTITY),
    priceKzt: whole('priceKzt', input.priceKzt, MAX_PRICE_KZT),
    lowStockThreshold: whole('lowStockThreshold', input.lowStockThreshold, MAX_QUANTITY),
  };
}

/**
 * Validates order lines and merges duplicate SKUs (summing quantities) while
 * keeping first-appearance order. Returns [{ sku, quantity }].
 */
export function normalizeLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw validationError('At least one order line is required', { reason: 'LINES_REQUIRED' });
  }
  if (lines.length > MAX_LINES) throw validationError(`At most ${MAX_LINES} lines are allowed`, { reason: 'LINES_MAX', max: MAX_LINES });
  const merged = new Map();
  lines.forEach((line, i) => {
    if (!line || typeof line !== 'object') throw validationError(`Line ${i + 1}: must be an object`, { reason: 'LINE_INVALID', line: i + 1 });
    const { sku } = line;
    if (typeof sku !== 'string' || !SKU_RE.test(sku)) {
      throw validationError(`Line ${i + 1}: invalid SKU`, { reason: 'SKU_INVALID', line: i + 1, sku });
    }
    const quantity = validateQuantity(line.quantity, { line: i + 1, sku });
    merged.set(sku, (merged.get(sku) || 0) + quantity);
  });
  for (const [sku, q] of merged) {
    if (q > MAX_QUANTITY) throw validationError(`${sku}: merged quantity exceeds ${MAX_QUANTITY}`, { reason: 'QUANTITY_MAX', sku, max: MAX_QUANTITY });
  }
  return [...merged].map(([sku, quantity]) => ({ sku, quantity }));
}

/** Stable hash of a request payload, used to detect idempotency key reuse. */
export function requestHash(payload) {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Lines sorted by SKU — used for the idempotency hash so line order does not matter. */
export const sortedLines = (lines) => [...lines].sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));

/** Pagination params → { limit, offset, page, pageSize }. */
export function paging({ page, pageSize } = {}, { defaultSize = 25, maxSize = 500 } = {}) {
  const ps = Math.min(Math.max(Number.parseInt(pageSize, 10) || defaultSize, 1), maxSize);
  const p = Math.max(Number.parseInt(page, 10) || 1, 1);
  return { page: p, pageSize: ps, limit: ps, offset: (p - 1) * ps };
}

/** Optional ISO date/time filter → ISO string or undefined; throws on garbage. */
export function isoOrUndefined(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw validationError(`${field} must be an ISO date`, { reason: 'DATE_INVALID', field });
  return new Date(t).toISOString();
}
