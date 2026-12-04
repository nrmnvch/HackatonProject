// Independent reference checker.
//
// It does NOT call InventoryService and does not trust products.reserved_qty.
// It re-derives the correct inventory from the raw tables using its own
// arithmetic and compares that with what the system stores:
//
//   expected physical  = stock received (SEED + ADJUST movements) − Σ fulfilled qty of all order lines
//   true reserved      = Σ (ordered − fulfilled) over lines of ACTIVE orders
//                        (RESERVED / PARTIALLY_FULFILLED); 0 for every other status
//   oversold units     = Σ max(0, true reserved − physical)  (+ any negative stock)
//
// and cross-checks the audit log (Σ deltas must equal current stock), order
// status vs. line quantities, reservation rows, and duplicate applications of
// the same client request.

const ACTIVE = new Set(['RESERVED', 'PARTIALLY_FULFILLED']);

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ products: { sku: string, physicalStock: number }[] }} seed
 */
export function checkInventory(db, _seed) {
  const violations = [];
  // Every violation has a stable code + params (translated by the UI) and an English message.
  const fail = (rule, message, params = {}) => violations.push({ rule, message, params });

  const products = db.prepare('SELECT sku, physical_stock, reserved_qty FROM products').all();
  const orders = db.prepare('SELECT id, status FROM orders').all();
  const lines = db.prepare('SELECT id, order_id, sku, ordered_qty, fulfilled_qty, released_qty FROM order_items').all();
  const reservations = db.prepare('SELECT order_item_id, status FROM inventory_reservations').all();
  const movements = db
    .prepare('SELECT sku, physical_before, physical_after, reserved_before, reserved_after, movement_type, quantity FROM inventory_movements')
    .all();

  const orderStatus = new Map(orders.map((o) => [o.id, o.status]));
  const reservationByItem = new Map(reservations.map((r) => [r.order_item_id, r.status]));


  const perSku = {};
  for (const p of products) {
    perSku[p.sku] = {
      physical: p.physical_stock,
      reservedCounter: p.reserved_qty,
      available: p.physical_stock - p.reserved_qty,
      fulfilledTotal: 0,
      trueReserved: 0,
      auditPhysical: 0,
      auditReserved: 0,
      received: 0,
      auditIssued: 0,
    };
  }

  // Line-level facts.
  const linesByOrder = new Map();
  for (const l of lines) {
    const s = perSku[l.sku];
    if (!s) {
      fail('FK', `Line ${l.id} references unknown SKU ${l.sku}`, { line: l.id, sku: l.sku });
      continue;
    }
    if (!linesByOrder.has(l.order_id)) linesByOrder.set(l.order_id, []);
    linesByOrder.get(l.order_id).push(l);
    if (l.fulfilled_qty < 0 || l.fulfilled_qty > l.ordered_qty) {
      fail('FULFILLED_RANGE', `Line ${l.id} (${l.sku}) fulfilled ${l.fulfilled_qty} of ${l.ordered_qty}`, { line: l.id, sku: l.sku, fulfilled: l.fulfilled_qty, ordered: l.ordered_qty });
    }
    s.fulfilledTotal += l.fulfilled_qty;
    const status = orderStatus.get(l.order_id);
    if (ACTIVE.has(status)) s.trueReserved += Math.max(0, l.ordered_qty - l.fulfilled_qty);
  }

  // Order status vs. lines.
  for (const o of orders) {
    const ls = linesByOrder.get(o.id) || [];
    const fulfilled = ls.reduce((a, l) => a + l.fulfilled_qty, 0);
    const allDone = ls.length > 0 && ls.every((l) => l.fulfilled_qty === l.ordered_qty);
    const activeRes = ls.filter((l) => reservationByItem.get(l.id) === 'ACTIVE').length;
    switch (o.status) {
      case 'DRAFT':
      case 'REJECTED':
        if (fulfilled > 0) fail('STATUS_ISSUED', `${o.id} is ${o.status} but has issued units`, { order: o.id, status: o.status });
        if (activeRes > 0) fail('STATUS_HOLDS', `${o.id} is ${o.status} but holds active reservations`, { order: o.id, status: o.status });
        break;
      case 'RESERVED':
        if (fulfilled > 0) fail('STATUS_ISSUED', `${o.id} is RESERVED but has issued units`, { order: o.id, status: o.status });
        break;
      case 'PARTIALLY_FULFILLED':
        if (fulfilled === 0 || allDone) fail('STATUS_PARTIAL', `${o.id} is PARTIALLY_FULFILLED but issued ${fulfilled} units (all done: ${allDone})`, { order: o.id, fulfilled });
        break;
      case 'FULFILLED':
        if (!allDone) fail('STATUS_NOT_DONE', `${o.id} is FULFILLED but not every line is fully issued`, { order: o.id });
        if (activeRes > 0) fail('STATUS_HOLDS', `${o.id} is FULFILLED but holds active reservations`, { order: o.id, status: o.status });
        break;
      case 'CANCELLED':
        if (activeRes > 0) fail('STATUS_HOLDS', `${o.id} is CANCELLED but holds active reservations`, { order: o.id, status: o.status });
        break;
      default:
        fail('STATUS_UNKNOWN', `${o.id} has unknown status ${o.status}`, { order: o.id, status: o.status });
    }
  }

  // Audit trail sums.
  for (const m of movements) {
    const s = perSku[m.sku];
    if (!s) continue;
    const dp = m.physical_after - m.physical_before;
    const dr = m.reserved_after - m.reserved_before;
    const expected = {
      SEED: [m.quantity, 0],
      ADJUST: [Math.sign(dp) * m.quantity, 0],
      RESERVE: [0, m.quantity],
      RELEASE: [0, -m.quantity],
      FULFILL: [-m.quantity, -m.quantity],
    }[m.movement_type];
    if (!expected || dp === 0 && m.movement_type === 'ADJUST' || expected[0] !== dp || expected[1] !== dr) {
      fail('AUDIT_RECORD', `Movement on ${m.sku} (${m.movement_type} ${m.quantity}) has deltas physical ${dp}, reserved ${dr}`, { sku: m.sku, type: m.movement_type, quantity: m.quantity, dp, dr });
    }
    if (m.movement_type === 'SEED' || m.movement_type === 'ADJUST') s.received += dp;
    if (m.movement_type === 'FULFILL') s.auditIssued += m.quantity;
    s.auditPhysical += dp;
    s.auditReserved += dr;
  }

  let oversoldUnits = 0;
  for (const [sku, s] of Object.entries(perSku)) {
    // Stock only enters through SEED/ADJUST and only leaves through issued
    // order lines (order_items.fulfilled_qty — not the audit FULFILL rows).
    if (s.physical !== s.received - s.fulfilledTotal) {
      fail('PHYSICAL', `${sku}: physical ${s.physical} ≠ received ${s.received} − issued on order lines ${s.fulfilledTotal}`, { sku, physical: s.physical, received: s.received, issued: s.fulfilledTotal });
    }
    if (s.auditIssued !== s.fulfilledTotal) {
      fail('AUDIT_ISSUED', `${sku}: audit log issued ${s.auditIssued} ≠ issued on order lines ${s.fulfilledTotal}`, { sku, audit: s.auditIssued, issued: s.fulfilledTotal });
    }
    if (s.physical < 0) fail('NEGATIVE_PHYSICAL', `${sku}: physical stock is negative (${s.physical})`, { sku, value: s.physical });
    if (s.reservedCounter < 0) fail('NEGATIVE_RESERVED', `${sku}: reserved quantity is negative (${s.reservedCounter})`, { sku, value: s.reservedCounter });
    if (s.available < 0) fail('NEGATIVE_AVAILABLE', `${sku}: available quantity is negative (${s.available})`, { sku, value: s.available });
    if (s.reservedCounter !== s.trueReserved) {
      fail('RESERVED_COUNTER', `${sku}: stored reserved ${s.reservedCounter} ≠ reservations held by active orders ${s.trueReserved} (lost update)`, { sku, stored: s.reservedCounter, held: s.trueReserved });
    }
    s.oversold = Math.max(0, s.trueReserved - s.physical) + Math.max(0, -s.physical);
    if (s.oversold > 0) fail('OVERSOLD', `${sku}: ${s.trueReserved} units promised but only ${s.physical} in stock — oversold by ${s.oversold}`, { sku, promised: s.trueReserved, physical: s.physical, oversold: s.oversold });
    oversoldUnits += s.oversold;
    if (s.auditPhysical !== s.physical) fail('AUDIT_PHYSICAL', `${sku}: audit log physical sum ${s.auditPhysical} ≠ stock ${s.physical}`, { sku, audit: s.auditPhysical, stock: s.physical });
    if (s.auditReserved !== s.reservedCounter) fail('AUDIT_RESERVED', `${sku}: audit log reserved sum ${s.auditReserved} ≠ reserved ${s.reservedCounter}`, { sku, audit: s.auditReserved, stock: s.reservedCounter });
  }

  const duplicates = countDuplicateApplications(db);
  if (duplicates.count > 0) {
    fail('DUPLICATE', `${duplicates.count} client request(s) changed inventory more than once: ${duplicates.keys.join(', ')}`, { n: duplicates.count, keys: duplicates.keys.join(', ') });
  }

  return { ok: violations.length === 0, violations, perSku, oversoldUnits, duplicateModifications: duplicates.count };
}

/**
 * Counts extra inventory-changing applications of the same client request
 * (same request key). Each request may change inventory at most once.
 */
export function countDuplicateApplications(db) {
  const rows = db
    .prepare(
      `SELECT o.request_key AS key, COUNT(DISTINCT o.id) AS n
         FROM operations o
        WHERE o.request_key IS NOT NULL
          AND EXISTS (SELECT 1 FROM inventory_movements m WHERE m.operation_id = o.id)
        GROUP BY o.request_key HAVING COUNT(DISTINCT o.id) > 1`,
    )
    .all();
  return { count: rows.reduce((a, r) => a + r.n - 1, 0), keys: rows.map((r) => r.key) };
}
