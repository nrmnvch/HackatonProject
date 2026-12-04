import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { migrations } from './schema.js';

export const BUSY_TIMEOUT_MS = 10000;
export const DEFAULT_LOW_STOCK_THRESHOLD = 1;

/** Opens a connection with the pragmas every connection must use. */
export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

/**
 * Applies pending migrations, each in its own transaction. Safe to call on
 * every start. `upTo` stops at a given version (used by the migration test).
 */
export function migrate(db, { strict = true, upTo = Infinity } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  for (const m of migrations({ strict })) {
    if (applied.has(m.version) || m.version > upTo) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        m.version,
        m.name,
        new Date().toISOString(),
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export const schemaVersion = (db) => db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get().v;

export function loadSeedFile(seedPath) {
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  validateSeed(seed);
  return seed;
}

export function validateSeed(seed) {
  if (!seed || !Array.isArray(seed.products) || seed.products.length === 0) {
    throw new Error('Seed must contain a non-empty "products" array');
  }
  const seen = new Set();
  for (const p of seed.products) {
    if (typeof p.sku !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(p.sku)) {
      throw new Error(`Seed: invalid SKU ${JSON.stringify(p.sku)}`);
    }
    if (seen.has(p.sku)) throw new Error(`Seed: duplicate SKU ${p.sku}`);
    seen.add(p.sku);
    if (typeof p.name !== 'string' || !p.name) throw new Error(`Seed: missing name for ${p.sku}`);
    if (!Number.isInteger(p.physicalStock) || p.physicalStock < 0) {
      throw new Error(`Seed: physicalStock for ${p.sku} must be a non-negative integer`);
    }
    if (!Number.isInteger(p.priceKzt) || p.priceKzt < 0) {
      throw new Error(`Seed: priceKzt for ${p.sku} must be a non-negative integer`);
    }
    if (p.lowStockThreshold !== undefined && (!Number.isInteger(p.lowStockThreshold) || p.lowStockThreshold < 0)) {
      throw new Error(`Seed: lowStockThreshold for ${p.sku} must be a non-negative integer`);
    }
  }
}

/**
 * FULL database reset (Settings → danger zone, `npm run reset`): wipes orders,
 * reservations, alerts and audit records, then loads the seed. Managers and
 * experiment history are kept. The audit purge is only possible here: the
 * append-only triggers are bypassed through a flag set inside this transaction.
 * For demos use the non-destructive scenario reset in the service instead.
 */
export function resetAndSeed(db, seed) {
  validateSeed(seed);
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`UPDATE system_flags SET value = 1 WHERE name = 'allow_audit_purge';
             DELETE FROM stock_alerts;
             DELETE FROM order_events;
             DELETE FROM idempotency_requests;
             DELETE FROM inventory_movements;
             DELETE FROM operations;
             DELETE FROM inventory_reservations;
             DELETE FROM order_items;
             DELETE FROM orders;
             DELETE FROM products;
             DELETE FROM sqlite_sequence WHERE name IN ('stock_alerts','order_events','inventory_movements',
               'operations','inventory_reservations','order_items');
             UPDATE system_flags SET value = 0 WHERE name = 'allow_audit_purge';`);
    db.prepare(`INSERT OR IGNORE INTO managers (name, created_at) VALUES ('Manager X', ?), ('Manager Y', ?)`).run(now, now);
    const op = db
      .prepare(`INSERT INTO operations (type, outcome, manager, message, created_at) VALUES ('SEED', 'SUCCESS', 'system', ?, ?)`)
      .run(`Loaded ${seed.products.length} products from seed`, now);
    const insertProduct = db.prepare(
      `INSERT INTO products (sku, name, physical_stock, reserved_qty, price_kzt, low_stock_threshold, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, ?)`,
    );
    const insertMovement = db.prepare(
      `INSERT INTO inventory_movements (operation_id, sku, movement_type, quantity,
         physical_before, physical_after, reserved_before, reserved_after, created_at)
       VALUES (?, ?, 'SEED', ?, 0, ?, 0, 0, ?)`,
    );
    for (const p of seed.products) {
      insertProduct.run(p.sku, p.name, p.physicalStock, p.priceKzt, p.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD, now);
      if (p.physicalStock > 0) insertMovement.run(op.lastInsertRowid, p.sku, p.physicalStock, p.physicalStock, now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Opens, migrates and (if empty) seeds a database. */
export function initDatabase(dbPath, { seed, strict = true, forceReset = false } = {}) {
  const db = openDatabase(dbPath);
  migrate(db, { strict });
  const count = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
  if (seed && (forceReset || count === 0)) resetAndSeed(db, seed);
  return db;
}
