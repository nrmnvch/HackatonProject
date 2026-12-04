// Deliberately UNSAFE processors for the comparative experiment.
//
// Mode A — checks PHYSICAL stock only (ignores reservations).
// Mode B — checks AVAILABLE stock (physical − reserved), but reads in one step
//          and writes in a separate later step (with a controllable pause in
//          between), writing values computed from the stale read.
//
// Neither mode uses idempotency keys: a retried request is processed again.
// Both still write an audit trail and tag operations with the client's
// request key so the reference checker can detect duplicates.
// DO NOT use these outside the experiment.

const nowIso = () => new Date().toISOString();

export class NaiveProcessor {
  /** @param {'A'|'B'} mode */
  constructor(db, { mode, pauseMs = 0, sleep, emit = () => {} }) {
    if (mode !== 'A' && mode !== 'B') throw new Error(`Unknown naive mode ${mode}`);
    this.db = db;
    this.mode = mode;
    this.pauseMs = pauseMs;
    this.sleep = sleep;
    this.emit = emit;
  }

  pause() {
    if (this.pauseMs > 0) {
      this.emit('PAUSE_START', { ms: this.pauseMs });
      this.sleep(this.pauseMs);
      this.emit('PAUSE_END');
    }
  }

  readProducts(skus) {
    // Plain autocommit read — no lock is held afterwards.
    const rows = this.db.prepare(`SELECT * FROM products WHERE sku IN (${skus.map(() => '?').join(',')})`).all(...skus);
    this.emit('READ_STOCK', { locked: false, stock: rows.map((r) => ({ sku: r.sku, physical: r.physical_stock, reserved: r.reserved_qty, available: r.physical_stock - r.reserved_qty })) });
    return new Map(rows.map((r) => [r.sku, { ...r }]));
  }

  write(fn) {
    this.emit('WRITE_START', { basedOnStaleRead: true });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      this.emit('COMMITTED');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  op(type, outcome, orderId, manager, requestKey, message) {
    return Number(
      this.db
        .prepare(`INSERT INTO operations (type, outcome, order_id, manager, request_key, message, created_at) VALUES (?,?,?,?,?,?,?)`)
        .run(type, outcome, orderId, manager, requestKey, message, nowIso()).lastInsertRowid,
    );
  }

  movement(opId, orderId, itemId, sku, type, qty, pb, pa, rb, ra) {
    this.db
      .prepare(
        `INSERT INTO inventory_movements (operation_id, order_id, order_item_id, sku, movement_type, quantity,
           physical_before, physical_after, reserved_before, reserved_after, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(opId, orderId, itemId, sku, type, qty, pb, pa, rb, ra, nowIso());
  }

  confirm({ lines, manager, requestKey }) {
    // Step 1: read.
    const products = this.readProducts(lines.map((l) => l.sku));
    const shortages = [];
    for (const l of lines) {
      const p = products.get(l.sku);
      const available = this.mode === 'A' ? p.physical_stock : p.physical_stock - p.reserved_qty;
      if (l.quantity > available) shortages.push({ sku: l.sku, requested: l.quantity, available, shortage: l.quantity - available });
    }
    // Step 2: pause — another manager can read the same values meanwhile.
    this.pause();
    // Step 3: separate write, using the values read in step 1.
    return this.write(() => {
      const seq = this.db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS n FROM orders').get().n;
      const orderId = `ORD-${String(seq).padStart(5, '0')}`;
      const total = lines.reduce((s, l) => s + l.quantity * products.get(l.sku).price_kzt, 0);
      const ts = nowIso();
      const status = shortages.length ? 'REJECTED' : 'RESERVED';
      this.db
        .prepare(`INSERT INTO orders (id, seq, status, manager, total_kzt, rejection_reason, request_key, created_at, updated_at, confirmed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(orderId, seq, status, manager, total, shortages.length ? JSON.stringify({ shortages }) : null, requestKey, ts, ts, shortages.length ? null : ts);
      if (shortages.length) {
        for (const l of lines) {
          this.db.prepare(`INSERT INTO order_items (order_id, sku, ordered_qty, unit_price_kzt) VALUES (?,?,?,?)`).run(orderId, l.sku, l.quantity, products.get(l.sku).price_kzt);
        }
        this.op('CONFIRM', 'REJECTED', orderId, manager, requestKey, 'Insufficient stock');
        return { result: 'REJECTED', orderId, shortages };
      }
      const opId = this.op('CONFIRM', 'SUCCESS', orderId, manager, requestKey, `Mode ${this.mode} reservation`);
      for (const l of lines) {
        const p = products.get(l.sku);
        const itemId = Number(
          this.db.prepare(`INSERT INTO order_items (order_id, sku, ordered_qty, unit_price_kzt) VALUES (?,?,?,?)`).run(orderId, l.sku, l.quantity, p.price_kzt).lastInsertRowid,
        );
        this.db.prepare(`INSERT INTO inventory_reservations (order_id, order_item_id, sku, reserved_qty, status, created_at) VALUES (?,?,?,?, 'ACTIVE', ?)`).run(orderId, itemId, l.sku, l.quantity, ts);
        // Lost-update prone: absolute value computed from the stale read.
        const newReserved = p.reserved_qty + l.quantity;
        this.db.prepare('UPDATE products SET reserved_qty = ?, updated_at = ? WHERE sku = ?').run(newReserved, ts, l.sku);
        this.movement(opId, orderId, itemId, l.sku, 'RESERVE', l.quantity, p.physical_stock, p.physical_stock, p.reserved_qty, newReserved);
      }
      return { result: 'RESERVED', orderId };
    });
  }

  fulfill({ orderId, lines, manager, requestKey }) {
    const order = this.db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId);
    if (!order || !['RESERVED', 'PARTIALLY_FULFILLED'].includes(order.status)) return { result: 'REJECTED', orderId, message: 'order not active' };
    const items = new Map(this.db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId).map((i) => [i.sku, { ...i }]));
    for (const l of lines) {
      const it = items.get(l.sku);
      if (!it || l.quantity > it.ordered_qty - it.fulfilled_qty - it.released_qty) return { result: 'REJECTED', orderId, message: 'exceeds remaining' };
    }
    const products = this.readProducts(lines.map((l) => l.sku));
    this.pause();
    return this.write(() => {
      const ts = nowIso();
      const opId = this.op('FULFILL', 'SUCCESS', orderId, manager, requestKey, `Mode ${this.mode} fulfilment`);
      for (const l of lines) {
        const p = products.get(l.sku);
        const it = items.get(l.sku);
        this.db.prepare('UPDATE products SET physical_stock = ?, reserved_qty = ?, updated_at = ? WHERE sku = ?').run(p.physical_stock - l.quantity, p.reserved_qty - l.quantity, ts, l.sku);
        this.db.prepare('UPDATE order_items SET fulfilled_qty = ? WHERE id = ?').run(it.fulfilled_qty + l.quantity, it.id);
        this.movement(opId, orderId, it.id, l.sku, 'FULFILL', l.quantity, p.physical_stock, p.physical_stock - l.quantity, p.reserved_qty, p.reserved_qty - l.quantity);
      }
      const { open } = this.db.prepare('SELECT COUNT(*) AS open FROM order_items WHERE order_id = ? AND fulfilled_qty < ordered_qty').get(orderId);
      const status = open === 0 ? 'FULFILLED' : 'PARTIALLY_FULFILLED';
      this.db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(status, ts, orderId);
      return { result: status, orderId };
    });
  }

  cancel({ orderId, manager, requestKey }) {
    const order = this.db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId);
    if (!order) return { result: 'REJECTED', orderId };
    if (order.status === 'CANCELLED') return { result: 'ALREADY_CANCELLED', orderId };
    if (!['RESERVED', 'PARTIALLY_FULFILLED'].includes(order.status)) return { result: 'REJECTED', orderId };
    const items = this.db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId).map((i) => ({ ...i }));
    const products = this.readProducts(items.map((i) => i.sku));
    this.pause();
    return this.write(() => {
      const ts = nowIso();
      const opId = this.op('CANCEL', 'SUCCESS', orderId, manager, requestKey, `Mode ${this.mode} cancellation`);
      for (const it of items) {
        const remaining = it.ordered_qty - it.fulfilled_qty - it.released_qty;
        if (remaining > 0) {
          const p = products.get(it.sku);
          this.db.prepare('UPDATE products SET reserved_qty = ?, updated_at = ? WHERE sku = ?').run(p.reserved_qty - remaining, ts, it.sku);
          this.db.prepare('UPDATE order_items SET released_qty = released_qty + ? WHERE id = ?').run(remaining, it.id);
          this.movement(opId, orderId, it.id, it.sku, 'RELEASE', remaining, p.physical_stock, p.physical_stock, p.reserved_qty, p.reserved_qty - remaining);
        }
        this.db.prepare(`UPDATE inventory_reservations SET status = 'RELEASED', closed_at = ? WHERE order_item_id = ? AND status = 'ACTIVE'`).run(ts, it.id);
      }
      this.db.prepare(`UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, updated_at = ? WHERE id = ?`).run(ts, ts, orderId);
      return { result: 'CANCELLED', orderId };
    });
  }
}
