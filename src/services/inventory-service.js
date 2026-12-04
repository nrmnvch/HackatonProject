// Production inventory logic (Mode C — atomic reservation).
//
// Every state-changing method runs inside one `BEGIN IMMEDIATE` transaction.
// SQLite grants the database write lock at BEGIN IMMEDIATE, before anything is
// read, so "read availability → decide → write reservations" can never be
// interleaved with another writer (another manager, another process, another
// connection). This is SQLite's equivalent of SELECT ... FOR UPDATE on every
// affected row. Stock updates are additionally conditional
// (WHERE available stays >= 0) so an invariant breach aborts the transaction.
//
// Idempotency: the key lookup, the business change and the stored response
// are written in the same transaction, so a request is applied at most once
// even when two copies of it arrive at the same time.
//
// Every committed operation also writes, in the same transaction: an
// `operations` row, `inventory_movements` (audit) for each stock change,
// `order_events` (timeline) and stock alert updates.

import { AppError, conflict, notFound, validationError, LostResponseError } from '../domain/errors.js';
import {
  normalizeLines,
  paging,
  requestHash,
  sortedLines,
  validateIdempotencyKey,
  validateManager,
  validateNewProduct,
  validateStockNumber,
} from '../domain/validation.js';
import { evaluateStockAlerts, raiseRejectionAlerts } from './alerts.js';

export const ACTIVE_ORDER_STATUSES = new Set(['RESERVED', 'PARTIALLY_FULFILLED']);
const nowIso = () => new Date().toISOString();
const plain = (row) => (row ? { ...row } : row);
const fmtLines = (lines) => lines.map((l) => `${l.quantity}×${l.sku}`).join(', ');

export class InventoryService {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   * @param {{ hooks?: { afterLockedRead?: (ctx: object) => void } }} [options]
   *   hooks.afterLockedRead is a TEST HOOK used by the concurrency tests and the
   *   Concurrency Lab to hold the lock for a while and prove other writers wait.
   */
  constructor(db, { hooks = {} } = {}) {
    this.db = db;
    this.hooks = hooks;
  }

  // ───────────────────────────── transactions ─────────────────────────────

  writeTransaction(fn) {
    try {
      this.db.exec('BEGIN IMMEDIATE');
    } catch (err) {
      if (/busy|locked/i.test(err.message)) {
        throw new AppError(503, 'DATABASE_BUSY', 'The warehouse database is busy, please retry with the same Idempotency-Key');
      }
      throw err;
    }
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* already rolled back */
      }
      throw err;
    }
  }

  /**
   * Wraps an operation with persistent idempotency. `work` runs inside the
   * transaction and returns { status, body, orderId }. Persisted business
   * rejections (e.g. a REJECTED order) are stored too, so a retry returns
   * exactly the same answer. Validation errors are not stored.
   */
  idempotent({ key, operation, payload, manager, simulateLostResponse }, work) {
    validateIdempotencyKey(key);
    const hash = requestHash({ operation, ...payload });
    const result = this.writeTransaction(() => {
      const existing = this.db.prepare('SELECT * FROM idempotency_requests WHERE idempotency_key = ?').get(key);
      if (existing) {
        if (existing.request_hash !== hash || existing.operation !== operation) {
          throw conflict('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request payload', {
            reason: 'IDEMPOTENCY_KEY_REUSED',
            idempotencyKey: key,
            originalOperation: existing.operation,
          });
        }
        if (existing.order_id) {
          const m = this.resolveManager(manager);
          this.addEvent({
            orderId: existing.order_id,
            type: 'IDEMPOTENT_RETRY',
            managerId: m.id,
            manager: m.name,
            requestKey: key,
            description: `Repeated ${operation} request — original result returned, inventory unchanged`,
            data: { operation, originalStatus: existing.response_status },
          });
        }
        return { status: existing.response_status, body: JSON.parse(existing.response_body), replayed: true };
      }
      const out = work();
      this.db
        .prepare(
          `INSERT INTO idempotency_requests
             (idempotency_key, operation, request_hash, response_status, response_body, order_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(key, operation, hash, out.status, JSON.stringify(out.body), out.orderId ?? null, nowIso());
      return { status: out.status, body: out.body, replayed: false, orderId: out.orderId };
    });
    if (simulateLostResponse && !result.replayed) throw new LostResponseError(result);
    return result;
  }

  // ─────────────────────────────── managers ───────────────────────────────

  /** Returns { id, name }, registering the manager on first use. */
  resolveManager(name) {
    const mgr = validateManager(name);
    const ts = nowIso();
    this.db.prepare('INSERT OR IGNORE INTO managers (name, created_at) VALUES (?, ?)').run(mgr, ts);
    this.db.prepare('UPDATE managers SET last_active_at = ? WHERE name = ?').run(ts, mgr);
    return plain(this.db.prepare('SELECT id, name FROM managers WHERE name = ?').get(mgr));
  }

  createManager({ name }) {
    const mgr = validateManager(name);
    return this.writeTransaction(() => {
      if (this.db.prepare('SELECT 1 FROM managers WHERE name = ?').get(mgr)) {
        throw conflict('MANAGER_EXISTS', `Manager "${mgr}" already exists`, { reason: 'MANAGER_EXISTS', name: mgr });
      }
      const id = Number(this.db.prepare('INSERT INTO managers (name, created_at) VALUES (?, ?)').run(mgr, nowIso()).lastInsertRowid);
      return { status: 201, body: { id, name: mgr } };
    });
  }

  // ──────────────────────────────── reads ────────────────────────────────

  listProducts() {
    return this.db
      .prepare('SELECT * FROM products ORDER BY sku')
      .all()
      .map((p) => ({
        sku: p.sku,
        name: p.name,
        physicalStock: p.physical_stock,
        reservedQty: p.reserved_qty,
        availableQty: p.physical_stock - p.reserved_qty,
        priceKzt: p.price_kzt,
        lowStockThreshold: p.low_stock_threshold,
        stockState: stockState(p),
        updatedAt: p.updated_at,
      }));
  }

  getOrder(orderId, { withTimeline = false } = {}) {
    const o = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!o) throw notFound(`Order ${orderId} not found`);
    const items = this.db
      .prepare(
        `SELECT i.*, p.name, r.status AS reservation_status
           FROM order_items i
           JOIN products p ON p.sku = i.sku
           LEFT JOIN inventory_reservations r ON r.order_item_id = i.id
          WHERE i.order_id = ? ORDER BY i.id`,
      )
      .all(orderId)
      .map((i) => ({
        id: i.id,
        sku: i.sku,
        name: i.name,
        orderedQty: i.ordered_qty,
        fulfilledQty: i.fulfilled_qty,
        releasedQty: i.released_qty,
        remainingReservedQty: i.reservation_status === 'ACTIVE' ? i.ordered_qty - i.fulfilled_qty - i.released_qty : 0,
        unitPriceKzt: i.unit_price_kzt,
        lineTotalKzt: i.unit_price_kzt * i.ordered_qty,
        reservationStatus: i.reservation_status ?? null,
      }));
    const order = {
      id: o.id,
      status: o.status,
      manager: o.manager,
      managerId: o.manager_id,
      totalKzt: o.total_kzt,
      rejection: o.rejection_reason ? JSON.parse(o.rejection_reason) : null,
      createdAt: o.created_at,
      updatedAt: o.updated_at,
      confirmedAt: o.confirmed_at,
      cancelledAt: o.cancelled_at,
      totals: {
        ordered: items.reduce((s, i) => s + i.orderedQty, 0),
        fulfilled: items.reduce((s, i) => s + i.fulfilledQty, 0),
        remaining: items.reduce((s, i) => s + i.remainingReservedQty, 0),
      },
      items,
    };
    if (withTimeline) order.timeline = this.listOrderEvents(orderId);
    return order;
  }

  listOrderEvents(orderId) {
    return this.db
      .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY id')
      .all(orderId)
      .map((e) => ({
        id: e.id,
        orderId: e.order_id,
        operationId: e.operation_id,
        type: e.event_type,
        manager: e.manager,
        requestKey: e.request_key,
        description: e.description,
        data: e.data ? JSON.parse(e.data) : null,
        createdAt: e.created_at,
      }));
  }

  listOrders({ status, manager, q, page, pageSize } = {}) {
    const where = [];
    const args = [];
    if (status) {
      where.push('status = ?');
      args.push(status);
    }
    if (manager) {
      where.push('manager = ?');
      args.push(manager);
    }
    if (q) {
      where.push('(id LIKE ? OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = orders.id AND i.sku LIKE ?))');
      args.push(`%${q}%`, `%${q}%`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pg = paging({ page, pageSize }, { defaultSize: 20 });
    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM orders ${w}`).get(...args).n;
    const rows = this.db.prepare(`SELECT id FROM orders ${w} ORDER BY seq DESC LIMIT ? OFFSET ?`).all(...args, pg.limit, pg.offset);
    return { items: rows.map((r) => this.getOrder(r.id)), total, page: pg.page, pageSize: pg.pageSize };
  }

  /** Movements of one order (order details page). Full audit queries live in queries.js. */
  listMovements({ orderId }) {
    return this.db
      .prepare(
        `SELECT m.*, o.type AS operation_type, o.manager, o.request_key, o.outcome
           FROM inventory_movements m JOIN operations o ON o.id = m.operation_id
          WHERE m.order_id = ? ORDER BY m.id DESC`,
      )
      .all(orderId)
      .map(movementDto);
  }

  // ───────────────────────────── write helpers ─────────────────────────────

  lockedProducts(skus) {
    const rows = this.db.prepare(`SELECT * FROM products WHERE sku IN (${skus.map(() => '?').join(',')})`).all(...skus);
    const bySku = new Map(rows.map((r) => [r.sku, plain(r)]));
    const unknown = skus.filter((s) => !bySku.has(s));
    if (unknown.length) {
      throw validationError(`Unknown SKU: ${unknown.join(', ')}`, { reason: 'SKU_UNKNOWN', sku: unknown.join(', '), unknownSkus: unknown });
    }
    return bySku;
  }

  insertOperation({ type, outcome, orderId = null, manager = null, requestKey = null, message = null }) {
    return Number(
      this.db
        .prepare(
          `INSERT INTO operations (type, outcome, order_id, manager, manager_id, request_key, message, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(type, outcome, orderId, manager?.name ?? null, manager?.id ?? null, requestKey, message, nowIso()).lastInsertRowid,
    );
  }

  addEvent({ orderId, operationId = null, type, managerId = null, manager = null, requestKey = null, description, data = null }) {
    this.db
      .prepare(
        `INSERT INTO order_events (order_id, operation_id, event_type, manager_id, manager, request_key, description, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(orderId, operationId, type, managerId, manager, requestKey, description, data ? JSON.stringify(data) : null, nowIso());
  }

  event(orderId, type, m, extra = {}) {
    this.addEvent({ orderId, type, managerId: m.id, manager: m.name, ...extra });
  }

  /**
   * Applies a delta to one product and writes the audit record. The UPDATE is
   * conditional: it refuses to make physical, reserved or available negative.
   */
  changeStock({ sku, physicalDelta, reservedDelta, movementType, quantity, operationId, orderId = null, orderItemId = null }) {
    const before = this.db.prepare('SELECT physical_stock, reserved_qty FROM products WHERE sku = ?').get(sku);
    const res = this.db
      .prepare(
        `UPDATE products
            SET physical_stock = physical_stock + ?, reserved_qty = reserved_qty + ?, updated_at = ?
          WHERE sku = ?
            AND physical_stock + ? >= 0
            AND reserved_qty + ? >= 0
            AND (physical_stock + ?) - (reserved_qty + ?) >= 0`,
      )
      .run(physicalDelta, reservedDelta, nowIso(), sku, physicalDelta, reservedDelta, physicalDelta, reservedDelta);
    if (res.changes !== 1) {
      throw new AppError(500, 'INVARIANT_VIOLATION', `Refused stock change on ${sku}: it would make stock negative`);
    }
    this.db
      .prepare(
        `INSERT INTO inventory_movements (operation_id, order_id, order_item_id, sku, movement_type, quantity,
           physical_before, physical_after, reserved_before, reserved_after, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        operationId,
        orderId,
        orderItemId,
        sku,
        movementType,
        quantity,
        before.physical_stock,
        before.physical_stock + physicalDelta,
        before.reserved_qty,
        before.reserved_qty + reservedDelta,
        nowIso(),
      );
  }

  insertOrder({ status, manager, lines, products, requestKey }) {
    const seq = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM orders').get().n;
    const id = `ORD-${String(seq).padStart(5, '0')}`;
    const total = lines.reduce((s, l) => s + l.quantity * products.get(l.sku).price_kzt, 0);
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO orders (id, seq, status, manager, manager_id, total_kzt, request_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, seq, status, manager.name, manager.id, total, requestKey ?? null, ts, ts);
    const insertItem = this.db.prepare('INSERT INTO order_items (order_id, sku, ordered_qty, unit_price_kzt) VALUES (?, ?, ?, ?)');
    for (const l of lines) insertItem.run(id, l.sku, l.quantity, products.get(l.sku).price_kzt);
    this.event(id, 'ORDER_CREATED', manager, {
      requestKey,
      description: `Order created by ${manager.name}: ${fmtLines(lines)} (total ${total} KZT)`,
      data: { lines, totalKzt: total },
    });
    return id;
  }

  /**
   * The reservation core: availability check for ALL lines, then reserve ALL
   * lines, or reject the whole order. Must be called inside writeTransaction.
   */
  reserveOrRejectLocked({ orderId, lines, manager, requestKey }) {
    this.event(orderId, 'RESERVATION_REQUESTED', manager, {
      requestKey,
      description: `Reservation requested: ${fmtLines(lines)}`,
      data: { lines },
    });
    const products = this.lockedProducts(lines.map((l) => l.sku));
    this.hooks.afterLockedRead?.({ orderId, lines, products });

    const shortages = [];
    for (const l of lines) {
      const p = products.get(l.sku);
      const available = p.physical_stock - p.reserved_qty;
      if (l.quantity > available) {
        shortages.push({ sku: l.sku, name: p.name, requested: l.quantity, available, shortage: l.quantity - available });
      }
    }
    const ts = nowIso();

    if (shortages.length) {
      const message = shortages.map((s) => `${s.sku}: requested ${s.requested}, available ${s.available}, short by ${s.shortage}`).join('; ');
      this.db
        .prepare(`UPDATE orders SET status = 'REJECTED', rejection_reason = ?, updated_at = ? WHERE id = ?`)
        .run(JSON.stringify({ shortages }), ts, orderId);
      const operationId = this.insertOperation({ type: 'CONFIRM', outcome: 'REJECTED', orderId, manager, requestKey, message: `Insufficient stock — ${message}` });
      this.addEvent({
        orderId,
        operationId,
        type: 'RESERVATION_REJECTED',
        managerId: manager.id,
        manager: manager.name,
        requestKey,
        description: `Reservation rejected, nothing reserved — ${message}`,
        data: { shortages },
      });
      raiseRejectionAlerts(this.db, shortages, orderId, ts);
      return {
        status: 409,
        orderId,
        body: {
          error: 'INSUFFICIENT_STOCK',
          message: `Order ${orderId} rejected — ${message}. Nothing was reserved.`,
          result: 'REJECTED',
          shortages,
          order: this.getOrder(orderId),
        },
      };
    }

    const operationId = this.insertOperation({ type: 'CONFIRM', outcome: 'SUCCESS', orderId, manager, requestKey, message: `Reserved ${fmtLines(lines)}` });
    const items = this.db.prepare('SELECT id, sku, ordered_qty FROM order_items WHERE order_id = ?').all(orderId);
    const insertReservation = this.db.prepare(
      `INSERT INTO inventory_reservations (order_id, order_item_id, sku, reserved_qty, status, created_at) VALUES (?, ?, ?, ?, 'ACTIVE', ?)`,
    );
    for (const item of items) {
      this.changeStock({
        sku: item.sku,
        physicalDelta: 0,
        reservedDelta: item.ordered_qty,
        movementType: 'RESERVE',
        quantity: item.ordered_qty,
        operationId,
        orderId,
        orderItemId: item.id,
      });
      insertReservation.run(orderId, item.id, item.sku, item.ordered_qty, ts);
    }
    this.db.prepare(`UPDATE orders SET status = 'RESERVED', confirmed_at = ?, updated_at = ? WHERE id = ?`).run(ts, ts, orderId);
    this.addEvent({
      orderId,
      operationId,
      type: 'RESERVATION_CONFIRMED',
      managerId: manager.id,
      manager: manager.name,
      requestKey,
      description: `Reserved ${fmtLines(lines)}`,
      data: { changes: items.map((i) => ({ sku: i.sku, reservedDelta: i.ordered_qty, physicalDelta: 0 })) },
    });
    evaluateStockAlerts(this.db, items.map((i) => i.sku), ts);
    return { status: 201, orderId, body: { result: 'RESERVED', order: this.getOrder(orderId) } };
  }

  /** Releases the remaining reservation of every line. Inside a transaction. */
  releaseRemainingLocked(orderId, operationId) {
    const ts = nowIso();
    const items = this.db
      .prepare(
        `SELECT i.* FROM order_items i JOIN inventory_reservations r ON r.order_item_id = i.id
          WHERE i.order_id = ? AND r.status = 'ACTIVE'`,
      )
      .all(orderId)
      .map(plain);
    const released = [];
    for (const item of items) {
      const remaining = item.ordered_qty - item.fulfilled_qty - item.released_qty;
      if (remaining > 0) {
        this.changeStock({
          sku: item.sku,
          physicalDelta: 0,
          reservedDelta: -remaining,
          movementType: 'RELEASE',
          quantity: remaining,
          operationId,
          orderId,
          orderItemId: item.id,
        });
        this.db.prepare('UPDATE order_items SET released_qty = released_qty + ? WHERE id = ?').run(remaining, item.id);
        released.push({ sku: item.sku, quantity: remaining });
      }
      this.db.prepare(`UPDATE inventory_reservations SET status = 'RELEASED', closed_at = ? WHERE order_item_id = ?`).run(ts, item.id);
    }
    this.db.prepare(`UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, updated_at = ? WHERE id = ?`).run(ts, ts, orderId);
    return released;
  }

  // ─────────────────────────────── commands ───────────────────────────────

  /** Creates an order from lines and confirms it atomically. */
  confirmNewOrder({ lines, manager, idempotencyKey, simulateLostResponse = false }) {
    const normalized = normalizeLines(lines);
    const mgrName = validateManager(manager);
    return this.idempotent(
      {
        key: idempotencyKey,
        operation: 'CONFIRM_ORDER',
        payload: { manager: mgrName, lines: sortedLines(normalized) },
        manager: mgrName,
        simulateLostResponse,
      },
      () => {
        const m = this.resolveManager(mgrName);
        const products = this.lockedProducts(normalized.map((l) => l.sku));
        const orderId = this.insertOrder({ status: 'DRAFT', manager: m, lines: normalized, products, requestKey: idempotencyKey });
        return this.reserveOrRejectLocked({ orderId, lines: normalized, manager: m, requestKey: idempotencyKey });
      },
    );
  }

  /** Saves a draft order (no inventory effect). */
  createDraft({ lines, manager }) {
    const normalized = normalizeLines(lines);
    const mgrName = validateManager(manager);
    return this.writeTransaction(() => {
      const m = this.resolveManager(mgrName);
      const products = this.lockedProducts(normalized.map((l) => l.sku));
      const orderId = this.insertOrder({ status: 'DRAFT', manager: m, lines: normalized, products });
      this.insertOperation({ type: 'CREATE_DRAFT', outcome: 'SUCCESS', orderId, manager: m, message: 'Draft saved' });
      return { status: 201, orderId, body: { result: 'DRAFT', order: this.getOrder(orderId) } };
    });
  }

  /** Replaces the lines of a DRAFT order. */
  updateDraft({ orderId, lines, manager }) {
    const normalized = normalizeLines(lines);
    const mgrName = validateManager(manager);
    return this.writeTransaction(() => {
      const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
      if (!order) throw notFound(`Order ${orderId} not found`);
      if (order.status !== 'DRAFT') {
        throw conflict('INVALID_ORDER_STATE', `Only DRAFT orders can be edited; ${orderId} is ${order.status}`, { reason: 'INVALID_ORDER_STATE', orderId, status: order.status });
      }
      const m = this.resolveManager(mgrName);
      const products = this.lockedProducts(normalized.map((l) => l.sku));
      this.db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
      const insertItem = this.db.prepare('INSERT INTO order_items (order_id, sku, ordered_qty, unit_price_kzt) VALUES (?, ?, ?, ?)');
      for (const l of normalized) insertItem.run(orderId, l.sku, l.quantity, products.get(l.sku).price_kzt);
      const total = normalized.reduce((s, l) => s + l.quantity * products.get(l.sku).price_kzt, 0);
      this.db.prepare('UPDATE orders SET total_kzt = ?, updated_at = ? WHERE id = ?').run(total, nowIso(), orderId);
      const operationId = this.insertOperation({ type: 'UPDATE_DRAFT', outcome: 'SUCCESS', orderId, manager: m, message: `Draft lines: ${fmtLines(normalized)}` });
      this.addEvent({
        orderId,
        operationId,
        type: 'ORDER_UPDATED',
        managerId: m.id,
        manager: m.name,
        description: `Draft updated: ${fmtLines(normalized)} (total ${total} KZT)`,
        data: { lines: normalized, totalKzt: total },
      });
      return { status: 200, orderId, body: { result: 'DRAFT', order: this.getOrder(orderId) } };
    });
  }

  /** Confirms a previously saved draft. */
  confirmDraft({ orderId, manager, idempotencyKey, simulateLostResponse = false }) {
    const mgrName = validateManager(manager);
    return this.idempotent(
      { key: idempotencyKey, operation: 'CONFIRM_DRAFT', payload: { orderId, manager: mgrName }, manager: mgrName, simulateLostResponse },
      () => {
        const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
        if (!order) throw notFound(`Order ${orderId} not found`);
        if (order.status !== 'DRAFT') {
          throw conflict('INVALID_ORDER_STATE', `Only DRAFT orders can be confirmed; ${orderId} is ${order.status}`, { reason: 'INVALID_ORDER_STATE', orderId, status: order.status });
        }
        const m = this.resolveManager(mgrName);
        this.db.prepare('UPDATE orders SET request_key = ? WHERE id = ?').run(idempotencyKey, orderId);
        const lines = this.db.prepare('SELECT sku, ordered_qty AS quantity FROM order_items WHERE order_id = ? ORDER BY id').all(orderId).map(plain);
        return this.reserveOrRejectLocked({ orderId, lines, manager: m, requestKey: idempotencyKey });
      },
    );
  }

  /**
   * Issues products for an order (full or partial). lines: [{ sku, quantity }].
   * If ANY line exceeds the remaining reservation of its order line, nothing
   * is issued (and the refused attempt is written to the order timeline).
   */
  fulfillOrder({ orderId, lines, manager, idempotencyKey, simulateLostResponse = false }) {
    const normalized = normalizeLines(lines);
    const mgrName = validateManager(manager);
    try {
      return this.idempotent(
        {
          key: idempotencyKey,
          operation: 'FULFILL_ORDER',
          payload: { orderId, manager: mgrName, lines: sortedLines(normalized) },
          manager: mgrName,
          simulateLostResponse,
        },
        () => this.fulfillLocked({ orderId, lines: normalized, mgrName, idempotencyKey }),
      );
    } catch (err) {
      if (err instanceof AppError && (err.code === 'FULFILLMENT_EXCEEDS_REMAINING' || err.code === 'INVALID_ORDER_STATE')) {
        this.recordRefusal(orderId, mgrName, idempotencyKey, `Fulfilment refused, nothing issued — ${err.message}`, { lines: normalized, ...err.details });
      }
      throw err;
    }
  }

  fulfillLocked({ orderId, lines, mgrName, idempotencyKey }) {
    const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw notFound(`Order ${orderId} not found`);
    if (!ACTIVE_ORDER_STATUSES.has(order.status)) {
      throw conflict('INVALID_ORDER_STATE', `Order ${orderId} is ${order.status}; only RESERVED or PARTIALLY_FULFILLED orders can be fulfilled`, {
        reason: 'INVALID_ORDER_STATE',
        orderId,
        status: order.status,
      });
    }
    const items = new Map(
      this.db
        .prepare(
          `SELECT i.*, r.status AS reservation_status FROM order_items i
             JOIN inventory_reservations r ON r.order_item_id = i.id WHERE i.order_id = ?`,
        )
        .all(orderId)
        .map((i) => [i.sku, plain(i)]),
    );
    const problems = [];
    for (const l of lines) {
      const item = items.get(l.sku);
      if (!item) {
        problems.push({ sku: l.sku, requested: l.quantity, remaining: 0, reason: 'NOT_IN_ORDER' });
        continue;
      }
      const remaining = item.reservation_status === 'ACTIVE' ? item.ordered_qty - item.fulfilled_qty - item.released_qty : 0;
      if (l.quantity > remaining) problems.push({ sku: l.sku, requested: l.quantity, remaining, reason: 'EXCEEDS_REMAINING' });
    }
    if (problems.length) {
      throw conflict(
        'FULFILLMENT_EXCEEDS_REMAINING',
        `Fulfilment rejected, nothing was issued — ${problems.map((p) => `${p.sku}: requested ${p.requested}, remaining ${p.remaining}`).join('; ')}`,
        { reason: 'FULFILLMENT_EXCEEDS_REMAINING', problems },
      );
    }
    const m = this.resolveManager(mgrName);
    this.hooks.afterLockedRead?.({ orderId, lines });
    const operationId = this.insertOperation({ type: 'FULFILL', outcome: 'SUCCESS', orderId, manager: m, requestKey: idempotencyKey, message: `Issued ${fmtLines(lines)}` });
    const ts = nowIso();
    for (const l of lines) {
      const item = items.get(l.sku);
      this.changeStock({
        sku: l.sku,
        physicalDelta: -l.quantity,
        reservedDelta: -l.quantity,
        movementType: 'FULFILL',
        quantity: l.quantity,
        operationId,
        orderId,
        orderItemId: item.id,
      });
      this.db.prepare('UPDATE order_items SET fulfilled_qty = fulfilled_qty + ? WHERE id = ?').run(l.quantity, item.id);
      if (item.fulfilled_qty + l.quantity + item.released_qty === item.ordered_qty) {
        this.db.prepare(`UPDATE inventory_reservations SET status = 'CONSUMED', closed_at = ? WHERE order_item_id = ?`).run(ts, item.id);
      }
    }
    const { open } = this.db.prepare('SELECT COUNT(*) AS open FROM order_items WHERE order_id = ? AND fulfilled_qty < ordered_qty').get(orderId);
    const newStatus = open === 0 ? 'FULFILLED' : 'PARTIALLY_FULFILLED';
    this.db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(newStatus, ts, orderId);
    this.addEvent({
      orderId,
      operationId,
      type: newStatus === 'FULFILLED' ? 'FULL_FULFILLMENT' : 'PARTIAL_FULFILLMENT',
      managerId: m.id,
      manager: m.name,
      requestKey: idempotencyKey,
      description: `Issued ${fmtLines(lines)}${newStatus === 'FULFILLED' ? ' — order fully fulfilled' : ''}`,
      data: { changes: lines.map((l) => ({ sku: l.sku, physicalDelta: -l.quantity, reservedDelta: -l.quantity })) },
    });
    evaluateStockAlerts(this.db, lines.map((l) => l.sku), ts);
    return { status: 200, orderId, body: { result: newStatus, order: this.getOrder(orderId) } };
  }

  /** Writes a refused attempt to the timeline (separate tx: the refused one rolled back). */
  recordRefusal(orderId, mgrName, requestKey, description, data) {
    try {
      this.writeTransaction(() => {
        if (!this.db.prepare('SELECT 1 FROM orders WHERE id = ?').get(orderId)) return;
        const m = this.resolveManager(mgrName);
        const operationId = this.insertOperation({ type: 'FULFILL', outcome: 'REJECTED', orderId, manager: m, requestKey, message: description });
        this.addEvent({ orderId, operationId, type: 'FULFILLMENT_REJECTED', managerId: m.id, manager: m.name, requestKey, description, data });
      });
    } catch {
      /* the refusal itself is already reported to the caller */
    }
  }

  /**
   * Cancels an order and releases only the remaining (unfulfilled) reservation.
   * Cancelling an already-cancelled order changes nothing.
   */
  cancelOrder({ orderId, manager, idempotencyKey, simulateLostResponse = false }) {
    const mgrName = validateManager(manager);
    return this.idempotent(
      { key: idempotencyKey, operation: 'CANCEL_ORDER', payload: { orderId, manager: mgrName }, manager: mgrName, simulateLostResponse },
      () => {
        const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
        if (!order) throw notFound(`Order ${orderId} not found`);
        const m = this.resolveManager(mgrName);
        if (order.status === 'CANCELLED') {
          const operationId = this.insertOperation({ type: 'CANCEL', outcome: 'NOOP', orderId, manager: m, requestKey: idempotencyKey, message: 'Already cancelled — nothing released' });
          this.addEvent({ orderId, operationId, type: 'CANCEL_NOOP', managerId: m.id, manager: m.name, requestKey: idempotencyKey, description: 'Cancellation repeated — order already cancelled, nothing released' });
          return { status: 200, orderId, body: { result: 'ALREADY_CANCELLED', released: [], order: this.getOrder(orderId) } };
        }
        if (order.status === 'FULFILLED' || order.status === 'REJECTED') {
          throw conflict('INVALID_ORDER_STATE', `Order ${orderId} is ${order.status} and cannot be cancelled`, { reason: 'INVALID_ORDER_STATE', orderId, status: order.status });
        }
        let released = [];
        let operationId;
        if (ACTIVE_ORDER_STATUSES.has(order.status)) {
          this.hooks.afterLockedRead?.({ orderId });
          operationId = this.insertOperation({ type: 'CANCEL', outcome: 'SUCCESS', orderId, manager: m, requestKey: idempotencyKey, message: '' });
          released = this.releaseRemainingLocked(orderId, operationId);
          this.db
            .prepare('UPDATE operations SET message = ? WHERE id = ?')
            .run(released.length ? `Released ${fmtLines(released)}` : 'Nothing left to release', operationId);
          evaluateStockAlerts(this.db, released.map((r) => r.sku));
        } else {
          operationId = this.insertOperation({ type: 'CANCEL', outcome: 'SUCCESS', orderId, manager: m, requestKey: idempotencyKey, message: 'Draft cancelled' });
          const ts = nowIso();
          this.db.prepare(`UPDATE orders SET status = 'CANCELLED', cancelled_at = ?, updated_at = ? WHERE id = ?`).run(ts, ts, orderId);
        }
        this.addEvent({
          orderId,
          operationId,
          type: 'ORDER_CANCELLED',
          managerId: m.id,
          manager: m.name,
          requestKey: idempotencyKey,
          description: released.length ? `Order cancelled — released ${fmtLines(released)}` : 'Order cancelled — no reservation to release',
          data: { released, changes: released.map((r) => ({ sku: r.sku, reservedDelta: -r.quantity, physicalDelta: 0 })) },
        });
        return { status: 200, orderId, body: { result: 'CANCELLED', released, order: this.getOrder(orderId) } };
      },
    );
  }

  /**
   * Demo/experiment reset of the SHARED warehouse, done in one transaction and
   * without deleting history:
   *   1. every active order is cancelled (remaining reservations released, audited),
   *   2. physical stock is set to the target levels through ADJUST movements,
   *   3. alerts are re-evaluated.
   * Audit log, order history, alerts history and experiment records are kept.
   */
  scenarioReset({ stock = {}, manager, defaults = {} }) {
    const mgrName = validateManager(manager);
    if (stock === null || typeof stock !== 'object' || Array.isArray(stock)) {
      throw validationError('stock must be an object of { SKU: quantity }', { reason: 'STOCK_NUMBER_INVALID', field: 'stock' });
    }
    return this.writeTransaction(() => {
      const products = this.db.prepare('SELECT * FROM products ORDER BY sku').all().map(plain);
      const known = new Set(products.map((p) => p.sku));
      const unknown = Object.keys(stock).filter((s) => !known.has(s));
      if (unknown.length) throw validationError(`Unknown SKU: ${unknown.join(', ')}`, { reason: 'SKU_UNKNOWN', sku: unknown.join(', ') });
      const targets = new Map(
        products.map((p) => [p.sku, validateStockNumber(stock[p.sku] ?? defaults[p.sku] ?? p.physical_stock, { field: 'physicalStock', sku: p.sku })]),
      );
      const m = this.resolveManager(mgrName);
      const operationId = this.insertOperation({ type: 'SCENARIO_RESET', outcome: 'SUCCESS', manager: m, message: '' });

      const active = this.db.prepare(`SELECT id FROM orders WHERE status IN ('RESERVED','PARTIALLY_FULFILLED') ORDER BY seq`).all();
      const cancelled = [];
      for (const { id } of active) {
        const released = this.releaseRemainingLocked(id, operationId);
        this.addEvent({
          orderId: id,
          operationId,
          type: 'ORDER_CANCELLED',
          managerId: m.id,
          manager: m.name,
          description: `Cancelled by scenario reset — released ${released.length ? fmtLines(released) : 'nothing'}`,
          data: { reason: 'SCENARIO_RESET', released, changes: released.map((r) => ({ sku: r.sku, reservedDelta: -r.quantity, physicalDelta: 0 })) },
        });
        cancelled.push({ orderId: id, released });
      }
      const adjustments = [];
      for (const p of products) {
        const current = this.db.prepare('SELECT physical_stock FROM products WHERE sku = ?').get(p.sku).physical_stock;
        const delta = targets.get(p.sku) - current;
        if (delta !== 0) {
          this.changeStock({ sku: p.sku, physicalDelta: delta, reservedDelta: 0, movementType: 'ADJUST', quantity: Math.abs(delta), operationId });
          adjustments.push({ sku: p.sku, from: current, to: targets.get(p.sku) });
        }
      }
      evaluateStockAlerts(this.db, products.map((p) => p.sku));
      this.db
        .prepare('UPDATE operations SET message = ? WHERE id = ?')
        .run(
          `Scenario reset: cancelled ${cancelled.length} active order(s); stock ${[...targets].map(([s, q]) => `${s}=${q}`).join(', ')}`,
          operationId,
        );
      return { status: 200, body: { result: 'SCENARIO_RESET', operationId, cancelledOrders: cancelled, adjustments, products: this.listProducts() } };
    });
  }

  /**
   * Adds a product to the catalogue. Starts with reserved = 0, so available =
   * physical. Initial stock is recorded as a SEED movement (stock received) in
   * the same transaction, so the audit log and the reference checker both
   * account for it. With an Idempotency-Key a repeated submit returns the
   * first answer instead of failing.
   */
  createProduct({ manager, idempotencyKey, ...input }) {
    const p = validateNewProduct(input);
    const mgrName = validateManager(manager);
    const work = () => {
      const clash = this.db.prepare('SELECT sku FROM products WHERE lower(sku) = lower(?)').get(p.sku);
      if (clash) throw conflict('PRODUCT_EXISTS', `Product ${clash.sku} already exists`, { reason: 'PRODUCT_EXISTS', field: 'sku', sku: clash.sku });
      const m = this.resolveManager(mgrName);
      const ts = nowIso();
      this.db
        .prepare(
          `INSERT INTO products (sku, name, physical_stock, reserved_qty, price_kzt, low_stock_threshold, updated_at)
           VALUES (?, ?, 0, 0, ?, ?, ?)`,
        )
        .run(p.sku, p.name, p.priceKzt, p.lowStockThreshold, ts);
      const operationId = this.insertOperation({
        type: 'CREATE_PRODUCT',
        outcome: 'SUCCESS',
        manager: m,
        requestKey: idempotencyKey ?? null,
        message: `Created ${p.sku} "${p.name}" with ${p.physicalStock} unit(s), price ${p.priceKzt}, threshold ${p.lowStockThreshold}`,
      });
      if (p.physicalStock > 0) {
        this.changeStock({ sku: p.sku, physicalDelta: p.physicalStock, reservedDelta: 0, movementType: 'SEED', quantity: p.physicalStock, operationId });
      }
      const alerts = evaluateStockAlerts(this.db, [p.sku]);
      return { status: 201, body: { result: 'PRODUCT_CREATED', operationId, product: this.listProducts().find((x) => x.sku === p.sku), alerts } };
    };
    if (idempotencyKey !== undefined && idempotencyKey !== null) {
      return this.idempotent({ key: idempotencyKey, operation: 'CREATE_PRODUCT', payload: p, manager: mgrName }, work);
    }
    return this.writeTransaction(work);
  }

  /** Changes a product's low-stock threshold and re-evaluates its alerts. */
  updateProduct({ sku, lowStockThreshold, manager }) {
    const threshold = validateStockNumber(lowStockThreshold, { field: 'lowStockThreshold', sku });
    const mgrName = validateManager(manager);
    return this.writeTransaction(() => {
      const p = this.db.prepare('SELECT * FROM products WHERE sku = ?').get(sku);
      if (!p) throw notFound(`Product ${sku} not found`);
      const m = this.resolveManager(mgrName);
      this.db.prepare('UPDATE products SET low_stock_threshold = ?, updated_at = ? WHERE sku = ?').run(threshold, nowIso(), sku);
      this.insertOperation({ type: 'UPDATE_THRESHOLD', outcome: 'SUCCESS', manager: m, message: `${sku} low-stock threshold ${p.low_stock_threshold} → ${threshold}` });
      const alerts = evaluateStockAlerts(this.db, [sku]);
      return { status: 200, body: { product: this.listProducts().find((x) => x.sku === sku), alerts } };
    });
  }

  acknowledgeAlert({ alertId, manager }) {
    const mgrName = validateManager(manager);
    return this.writeTransaction(() => {
      const a = this.db.prepare('SELECT * FROM stock_alerts WHERE id = ?').get(alertId);
      if (!a) throw notFound(`Alert ${alertId} not found`);
      this.resolveManager(mgrName);
      if (a.status === 'OPEN') {
        const ts = nowIso();
        this.db
          .prepare(`UPDATE stock_alerts SET status = 'ACKNOWLEDGED', acknowledged_at = ?, acknowledged_by = ?, updated_at = ? WHERE id = ?`)
          .run(ts, mgrName, ts, alertId);
      }
      return { status: 200, body: { alert: plain(this.db.prepare('SELECT * FROM stock_alerts WHERE id = ?').get(alertId)) } };
    });
  }
}

export function stockState(p) {
  const available = p.physical_stock - p.reserved_qty;
  if (available <= 0) return 'OUT_OF_STOCK';
  if (available <= p.low_stock_threshold) return 'LOW_STOCK';
  return 'OK';
}

export function movementDto(m) {
  return {
    id: m.id,
    operationId: m.operation_id,
    operationType: m.operation_type,
    operationStatus: m.outcome,
    manager: m.manager,
    idempotencyKey: m.request_key,
    orderId: m.order_id,
    orderItemId: m.order_item_id,
    sku: m.sku,
    movementType: m.movement_type,
    quantity: m.quantity,
    physicalBefore: m.physical_before,
    physicalAfter: m.physical_after,
    physicalChange: m.physical_after - m.physical_before,
    reservedBefore: m.reserved_before,
    reservedAfter: m.reserved_after,
    reservedChange: m.reserved_after - m.reserved_before,
    availableBefore: m.physical_before - m.reserved_before,
    availableAfter: m.physical_after - m.reserved_after,
    createdAt: m.created_at,
  };
}
