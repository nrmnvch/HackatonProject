// Multi-line order editor. Client-side checks only help the user; the server
// re-validates everything (and merges duplicate SKUs itself).
import { $, esc, fmt, icon, toast, Command } from './core.js';
import { t } from './i18n.js';

const memory = new Map(); // keeps half-filled forms across re-renders (e.g. language switch)

export function orderForm(root, { getProducts, stateKey, initialLines }) {
  const saved = stateKey && memory.get(stateKey);
  let lines = saved?.lines ?? (initialLines || [{ sku: '', quantity: '1' }]).map((l) => ({ sku: l.sku, quantity: String(l.quantity) }));
  const cmd = saved?.cmd ?? new Command();
  const persist = () => stateKey && memory.set(stateKey, { lines, cmd });
  persist();

  root.innerHTML = `<div class="lines"></div>
    <button type="button" class="btn btn-ghost btn-sm add-line">${icon('plus')}${t('form.addProduct')}</button>
    <div class="form-total"><span class="muted total-label"></span><strong class="total-value"></strong></div>`;
  const linesEl = $('.lines', root);

  const valid = (q) => /^\d+$/.test(q) && Number(q) > 0 && Number(q) <= 1_000_000;
  function merged() {
    const m = new Map();
    for (const l of lines) if (l.sku && valid(l.quantity)) m.set(l.sku, (m.get(l.sku) || 0) + Number(l.quantity));
    return m;
  }

  function render() {
    const products = getProducts();
    const bySku = new Map(products.map((p) => [p.sku, p]));
    const m = merged();
    linesEl.innerHTML = lines
      .map((l, i) => {
        const p = bySku.get(l.sku);
        const ok = valid(l.quantity);
        let hint = '<span class="hint"></span>';
        if (!ok) hint = `<span class="hint bad">${t('form.qtyHint')}</span>`;
        else if (p) {
          const want = m.get(l.sku);
          hint = want > p.availableQty
            ? `<span class="hint bad">${t('form.exceeds', { want, available: p.availableQty })}</span>`
            : `<span class="hint">${fmt.kzt(p.priceKzt * Number(l.quantity))}</span>`;
        }
        return `<div class="line-row" data-i="${i}">
          <select aria-label="${esc(t('common.product'))}">
            <option value="">${t('form.selectProduct')}</option>
            ${products.map((pp) => `<option value="${esc(pp.sku)}" ${pp.sku === l.sku ? 'selected' : ''}>${esc(pp.sku)} ${esc(pp.name)} (${t('form.availShort', { n: pp.availableQty })})</option>`).join('')}
          </select>
          <input type="number" min="1" step="1" inputmode="numeric" aria-label="${esc(t('common.quantity'))}" value="${esc(l.quantity)}" class="${ok ? '' : 'field-error'}">
          ${hint}
          <button type="button" class="icon-btn remove" title="${esc(t('form.removeLine'))}" aria-label="${esc(t('form.removeLine'))}" ${lines.length === 1 ? 'disabled' : ''}>${icon('x')}</button>
        </div>`;
      })
      .join('');
    let total = 0;
    for (const [sku, q] of m) total += (bySku.get(sku)?.priceKzt || 0) * q;
    $('.total-value', root).textContent = fmt.kzt(total);
    const chosen = lines.filter((l) => l.sku).map((l) => l.sku);
    $('.total-label', root).textContent = chosen.length !== new Set(chosen).size ? t('form.totalMerged') : t('form.total');
  }
  const edited = () => {
    if (cmd.lost) toast(t('lost.editedAfterLost'), 'bad');
    cmd.reset();
    persist();
    render();
  };
  linesEl.addEventListener('change', (e) => {
    const row = e.target.closest('.line-row');
    if (!row) return;
    const i = Number(row.dataset.i);
    if (e.target.tagName === 'SELECT') lines[i].sku = e.target.value;
    else lines[i].quantity = e.target.value.trim();
    edited();
  });
  linesEl.addEventListener('click', (e) => {
    const b = e.target.closest('.remove');
    if (!b) return;
    lines.splice(Number(b.closest('.line-row').dataset.i), 1);
    edited();
  });
  $('.add-line', root).addEventListener('click', () => {
    lines.push({ sku: '', quantity: '1' });
    edited();
  });
  render();

  return {
    cmd,
    render,
    setLines(newLines) {
      lines = newLines.map((l) => ({ sku: l.sku, quantity: String(l.quantity) }));
      cmd.reset();
      persist();
      render();
    },
    clear() {
      this.setLines([{ sku: '', quantity: '1' }]);
    },
    /** Raw lines (duplicates kept — the server merges them) or throws a translated message. */
    payloadLines() {
      if (!lines.length) throw new Error(t('validation.LINES_REQUIRED'));
      return lines.map((l, i) => {
        if (!l.sku) throw new Error(t('form.lineNeedsProduct', { line: i + 1 }));
        if (!valid(l.quantity)) throw new Error(t('validation.QUANTITY_INTEGER', { line: i + 1, sku: l.sku }));
        return { sku: l.sku, quantity: Number(l.quantity) };
      });
    },
  };
}
