import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../src/db/database.js';
import { InventoryService } from '../src/services/inventory-service.js';
import { checkInventory } from '../src/checker/reference-checker.js';

/** Exact initial data required by the challenge. */
export const SEED = Object.freeze({
  currency: 'KZT',
  products: [
    { sku: 'N1', name: 'Notebook', physicalStock: 5, priceKzt: 1200 },
    { sku: 'P1', name: 'Pen set', physicalStock: 3, priceKzt: 800 },
    { sku: 'F1', name: 'Folder', physicalStock: 2, priceKzt: 600 },
  ],
});

export function tempDbPath(name = 'test') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'businesstech-test-'));
  return path.join(dir, `${name}.db`);
}

export function freshService({ strict = true, hooks } = {}) {
  const dbPath = tempDbPath();
  const db = initDatabase(dbPath, { seed: SEED, strict, forceReset: true });
  return { db, dbPath, service: new InventoryService(db, { hooks }) };
}

/** { N1: { physical, reserved, available }, ... } */
export function stock(service) {
  return Object.fromEntries(
    service.listProducts().map((p) => [p.sku, { physical: p.physicalStock, reserved: p.reservedQty, available: p.availableQty }]),
  );
}

export function expectStock(service, expected) {
  const actual = stock(service);
  for (const [sku, [physical, reserved, available]] of Object.entries(expected)) {
    assert.deepEqual(actual[sku], { physical, reserved, available }, `stock of ${sku}`);
  }
}

/** Runs the independent reference checker and fails on any violation. */
export function assertConsistent(db) {
  const report = checkInventory(db, SEED);
  assert.deepEqual(report.violations, [], 'reference checker violations');
  assert.equal(report.oversoldUnits, 0);
  assert.equal(report.duplicateModifications, 0);
  return report;
}

export const movementCount = (db) => db.prepare('SELECT COUNT(*) AS n FROM inventory_movements').get().n;
