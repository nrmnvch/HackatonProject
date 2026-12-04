// Stock alert engine. Always called INSIDE the transaction that changed stock,
// so alerts can never disagree with the inventory they describe.
//
//   available <= 0          → OUT_OF_STOCK (CRITICAL)
//   0 < available <= limit  → LOW_STOCK    (WARNING)
//   reservation rejected    → RESERVATION_REJECTED (CRITICAL if nothing left, else WARNING)
//
// A partial unique index guarantees at most one unresolved alert per SKU and
// condition; repeated triggers update that alert instead of duplicating it.
// Resolved and acknowledged alerts are kept as history.

export function evaluateStockAlerts(db, skus, now = new Date().toISOString()) {
  const changes = [];
  for (const sku of new Set(skus)) {
    const p = db.prepare('SELECT physical_stock, reserved_qty, low_stock_threshold FROM products WHERE sku = ?').get(sku);
    if (!p) continue;
    const available = p.physical_stock - p.reserved_qty;
    const threshold = p.low_stock_threshold;
    const desired = available <= 0 ? 'OUT_OF_STOCK' : available <= threshold ? 'LOW_STOCK' : null;
    const open = db.prepare(`SELECT * FROM stock_alerts WHERE sku = ? AND status <> 'RESOLVED'`).all(sku);

    for (const a of open) {
      if (a.alert_type === 'RESERVATION_REJECTED') {
        if (available > a.available_qty) {
          resolve(db, a.id, available, now);
          changes.push({ id: a.id, sku, type: a.alert_type, change: 'RESOLVED' });
        }
        continue;
      }
      if (a.alert_type !== desired) {
        resolve(db, a.id, available, now);
        changes.push({ id: a.id, sku, type: a.alert_type, change: 'RESOLVED' });
      } else if (a.available_qty !== available || a.threshold !== threshold) {
        db.prepare('UPDATE stock_alerts SET available_qty = ?, threshold = ?, updated_at = ? WHERE id = ?').run(available, threshold, now, a.id);
      }
    }
    if (desired && !open.some((a) => a.alert_type === desired)) {
      const id = Number(
        db
          .prepare(
            `INSERT INTO stock_alerts (sku, alert_type, severity, status, available_qty, threshold, created_at, updated_at)
             VALUES (?, ?, ?, 'OPEN', ?, ?, ?, ?)`,
          )
          .run(sku, desired, desired === 'OUT_OF_STOCK' ? 'CRITICAL' : 'WARNING', available, threshold, now, now).lastInsertRowid,
      );
      changes.push({ id, sku, type: desired, change: 'OPENED' });
    }
  }
  return changes;
}

/** Records that a reservation was refused for lack of stock. */
export function raiseRejectionAlerts(db, shortages, orderId, now = new Date().toISOString()) {
  const changes = [];
  for (const s of shortages) {
    const p = db.prepare('SELECT low_stock_threshold FROM products WHERE sku = ?').get(s.sku);
    const severity = s.available <= 0 ? 'CRITICAL' : 'WARNING';
    const existing = db
      .prepare(`SELECT * FROM stock_alerts WHERE sku = ? AND alert_type = 'RESERVATION_REJECTED' AND status <> 'RESOLVED'`)
      .get(s.sku);
    if (existing) {
      // Same unresolved condition: count it again and re-open if it was acknowledged.
      db.prepare(
        `UPDATE stock_alerts SET occurrences = occurrences + 1, available_qty = ?, requested_qty = ?, order_id = ?,
           severity = ?, status = 'OPEN', acknowledged_at = NULL, acknowledged_by = NULL, updated_at = ? WHERE id = ?`,
      ).run(s.available, s.requested, orderId, severity, now, existing.id);
      changes.push({ id: existing.id, sku: s.sku, type: 'RESERVATION_REJECTED', change: 'REPEATED' });
    } else {
      const id = Number(
        db
          .prepare(
            `INSERT INTO stock_alerts (sku, alert_type, severity, status, available_qty, threshold, requested_qty, order_id, created_at, updated_at)
             VALUES (?, 'RESERVATION_REJECTED', ?, 'OPEN', ?, ?, ?, ?, ?, ?)`,
          )
          .run(s.sku, severity, s.available, p?.low_stock_threshold ?? 0, s.requested, orderId, now, now).lastInsertRowid,
      );
      changes.push({ id, sku: s.sku, type: 'RESERVATION_REJECTED', change: 'OPENED' });
    }
  }
  return changes;
}

function resolve(db, id, available, now) {
  db.prepare(`UPDATE stock_alerts SET status = 'RESOLVED', resolved_at = ?, updated_at = ?, available_qty = ? WHERE id = ?`).run(
    now,
    now,
    available,
    id,
  );
}
