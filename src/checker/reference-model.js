// Independent in-memory reference model of the business rules.
// Written separately from InventoryService (no SQL, no shared code) and used
// to compute every outcome a correct system may produce for a schedule.

export class ReferenceModel {
  constructor(seed) {
    this.stock = new Map(seed.products.map((p) => [p.sku, { physical: p.physicalStock, reserved: 0 }]));
    this.orders = new Map(); // ref -> { status, lines: Map sku -> { ordered, fulfilled } }
    this.keys = new Map(); // idempotency key -> { fingerprint, result }
    this.nextRef = 1;
  }

  clone() {
    const m = Object.create(ReferenceModel.prototype);
    m.stock = new Map([...this.stock].map(([k, v]) => [k, { ...v }]));
    m.orders = new Map(
      [...this.orders].map(([k, o]) => [k, { status: o.status, lines: new Map([...o.lines].map(([s, l]) => [s, { ...l }])) }]),
    );
    m.keys = new Map([...this.keys].map(([k, v]) => [k, { ...v, result: { ...v.result } }]));
    m.nextRef = this.nextRef;
    return m;
  }

  once(key, fingerprint, fn) {
    if (this.keys.has(key)) {
      const prev = this.keys.get(key);
      if (prev.fingerprint !== fingerprint) return { outcome: 'KEY_CONFLICT' };
      return { ...prev.result, replayed: true };
    }
    const result = fn();
    if (result.outcome !== 'REJECTED_NOT_STORED') this.keys.set(key, { fingerprint, result });
    return result;
  }

  confirm(key, lines, ref) {
    const merged = new Map();
    for (const l of lines) merged.set(l.sku, (merged.get(l.sku) || 0) + l.quantity);
    const fp = `confirm:${[...merged].sort().map(([s, q]) => `${s}=${q}`).join(',')}`;
    return this.once(key, fp, () => {
      const orderRef = ref || `M${this.nextRef++}`;
      for (const [sku, q] of merged) {
        const s = this.stock.get(sku);
        if (q > s.physical - s.reserved) {
          this.orders.set(orderRef, { status: 'REJECTED', lines: new Map() });
          return { outcome: 'REJECTED', orderRef };
        }
      }
      const order = { status: 'RESERVED', lines: new Map() };
      for (const [sku, q] of merged) {
        this.stock.get(sku).reserved += q;
        order.lines.set(sku, { ordered: q, fulfilled: 0 });
      }
      this.orders.set(orderRef, order);
      return { outcome: 'RESERVED', orderRef };
    });
  }

  fulfill(key, orderRef, lines) {
    const fp = `fulfill:${orderRef}:${lines.map((l) => `${l.sku}=${l.quantity}`).sort().join(',')}`;
    return this.once(key, fp, () => {
      const o = this.orders.get(orderRef);
      if (!o || (o.status !== 'RESERVED' && o.status !== 'PARTIALLY_FULFILLED')) return { outcome: 'REJECTED_NOT_STORED' };
      for (const l of lines) {
        const line = o.lines.get(l.sku);
        if (!line || l.quantity > line.ordered - line.fulfilled) return { outcome: 'REJECTED_NOT_STORED' };
      }
      for (const l of lines) {
        o.lines.get(l.sku).fulfilled += l.quantity;
        const s = this.stock.get(l.sku);
        s.physical -= l.quantity;
        s.reserved -= l.quantity;
      }
      o.status = [...o.lines.values()].every((l) => l.fulfilled === l.ordered) ? 'FULFILLED' : 'PARTIALLY_FULFILLED';
      return { outcome: o.status, orderRef };
    });
  }

  cancel(key, orderRef) {
    return this.once(key, `cancel:${orderRef}`, () => {
      const o = this.orders.get(orderRef);
      if (!o) return { outcome: 'REJECTED_NOT_STORED' };
      if (o.status === 'CANCELLED') return { outcome: 'ALREADY_CANCELLED', orderRef };
      if (o.status !== 'RESERVED' && o.status !== 'PARTIALLY_FULFILLED') return { outcome: 'REJECTED_NOT_STORED' };
      for (const [sku, l] of o.lines) this.stock.get(sku).reserved -= l.ordered - l.fulfilled;
      o.status = 'CANCELLED';
      return { outcome: 'CANCELLED', orderRef };
    });
  }

  apply(step) {
    if (step.op === 'confirm') return this.confirm(step.key, step.lines, step.ref);
    if (step.op === 'fulfill') return this.fulfill(step.key, step.orderRef, step.lines);
    if (step.op === 'cancel') return this.cancel(step.key, step.orderRef);
    throw new Error(`Unknown op ${step.op}`);
  }

  snapshot() {
    return Object.fromEntries([...this.stock].map(([sku, s]) => [sku, { physical: s.physical, reserved: s.reserved }]));
  }
}

/** All interleavings of two step lists that keep each actor's own order. */
export function interleavings(xs, ys) {
  if (!xs.length) return [ys];
  if (!ys.length) return [xs];
  return [
    ...interleavings(xs.slice(1), ys).map((r) => [xs[0], ...r]),
    ...interleavings(xs, ys.slice(1)).map((r) => [ys[0], ...r]),
  ];
}

/**
 * Every outcome a correct system may produce for a scenario under a schedule.
 * Each entry: { order: [...stepIds], outcomes: { stepId: { outcome, sameAsOriginal? } }, stock }
 */
export function expectedOutcomes(seed, scenario, scheduleId) {
  const base = new ReferenceModel(seed);
  for (const s of scenario.setup) base.apply(s);
  const tag = (actor) => scenario.actors[actor].map((step, i) => ({ ...step, id: `${actor}${i + 1}`, actor, index: i }));
  const X = tag('X');
  const Y = tag('Y');
  const orders =
    scheduleId === 'X_BEFORE_Y' ? [[...X, ...Y]] : scheduleId === 'Y_BEFORE_X' ? [[...Y, ...X]] : interleavings(X, Y);
  const results = [];
  const seen = new Set();
  for (const seq of orders) {
    const m = base.clone();
    const outcomes = {};
    const refs = {};
    for (const step of seq) {
      const r = m.apply(step);
      refs[step.id] = r.orderRef;
      const outcome = r.outcome === 'REJECTED_NOT_STORED' ? 'REJECTED' : r.outcome;
      outcomes[step.id] = { outcome };
      if (step.retryOf !== undefined) {
        outcomes[step.id].sameAsOriginal = r.orderRef === refs[`${step.actor}${step.retryOf + 1}`];
      }
    }
    const entry = { order: seq.map((s) => s.id), outcomes, stock: m.snapshot() };
    const sig = JSON.stringify([entry.outcomes, entry.stock]);
    if (!seen.has(sig)) {
      seen.add(sig);
      results.push(entry);
    }
  }
  return results;
}
