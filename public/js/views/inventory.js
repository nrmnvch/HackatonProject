import { $, $$, esc, fmt, getJson, api, badge, session, toast, errorText, stockBar, icon, setActions, emptyState, Command, NetworkError } from '../core.js';
import { t } from '../i18n.js';

const STATES = [
  ['all', null],
  ['low', 'LOW_STOCK'],
  ['out', 'OUT_OF_STOCK'],
];
const FIELDS = ['sku', 'name', 'physicalStock', 'priceKzt', 'lowStockThreshold'];
const MAX_QTY = 1_000_000;
const MAX_PRICE = 1_000_000_000;

// The open form keeps its idempotency key until a response arrives, so a
// double click or a retry after a lost response cannot create two products.
let addCommand = null;

export async function render(root, { params }) {
  let products = await getJson('/api/products');
  const ui = { q: params.get('q') || '', state: STATES.some(([k]) => k === params.get('state')) ? params.get('state') : 'all', flash: null };

  setActions(`<button class="btn btn-primary" type="button" id="add-product">${icon('plus')}${t('inventory.add')}</button>`).querySelector('#add-product').addEventListener('click', () => openAdd());

  root.innerHTML = `
    <section class="card flush">
      <div class="toolbar">
        <label class="grow"><input type="search" id="q" value="${esc(ui.q)}" placeholder="${esc(t('inventory.searchPlaceholder'))}" aria-label="${esc(t('inventory.searchPlaceholder'))}"></label>
        <div class="segmented" id="state" role="group" aria-label="${esc(t('common.state'))}"></div>
      </div>
      <div id="table"></div>
    </section>`;

  const counts = () => ({
    all: products.length,
    low: products.filter((p) => p.stockState === 'LOW_STOCK').length,
    out: products.filter((p) => p.stockState === 'OUT_OF_STOCK').length,
  });
  const label = { all: t('inventory.filterAll'), low: t('stockState.LOW_STOCK'), out: t('stockState.OUT_OF_STOCK') };
  const tone = { all: '', low: 'warn', out: 'bad' };

  function renderState() {
    const c = counts();
    $('#state', root).innerHTML = STATES.map(
      ([k]) => `<button type="button" data-state="${k}" aria-pressed="${ui.state === k}" class="${ui.state === k ? 'on' : ''}">${tone[k] ? `<i class="dot tone-${tone[k]}"></i>` : ''}<span>${label[k]}</span><b>${c[k]}</b></button>`,
    ).join('');
  }

  function visible() {
    const q = ui.q.trim().toLowerCase();
    const want = STATES.find(([k]) => k === ui.state)[1];
    return products.filter((p) => (!want || p.stockState === want) && (!q || p.sku.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)));
  }

  function renderTable() {
    const list = visible();
    const max = Math.max(1, ...products.map((p) => p.physicalStock));
    $('#table', root).innerHTML = list.length
      ? `<div class="table-wrap"><table><thead><tr><th>${t('common.product')}</th><th class="num">${t('common.physical')}</th><th class="num">${t('common.reserved')}</th>
          <th class="num">${t('common.available')}</th><th class="w20">${t('dashboard.split')}</th><th class="num">${t('common.unitPrice')}</th><th>${t('inventory.thresholdShort')}</th><th>${t('common.state')}</th></tr></thead>
        <tbody>${list
          .map(
            (p) => `<tr data-sku="${esc(p.sku)}" class="${p.sku === ui.flash ? 'flash' : ''}">
            <td><button type="button" class="sku-link" data-open="${esc(p.sku)}" title="${esc(t('inventory.details'))}">${esc(p.sku)}</button> <span class="cell-strong">${esc(p.name)}</span></td>
            <td class="num">${fmt.num(p.physicalStock)}</td><td class="num">${fmt.num(p.reservedQty)}</td><td class="num"><b>${fmt.num(p.availableQty)}</b></td>
            <td>${stockBar(p, max)}</td>
            <td class="num">${fmt.kzt(p.priceKzt)}</td>
            <td><form class="row nowrap threshold" data-sku="${esc(p.sku)}"><input type="number" min="0" step="1" value="${p.lowStockThreshold}" aria-label="${esc(t('inventory.threshold'))} ${esc(p.sku)}" class="w-num">
              <button class="btn btn-ghost btn-sm">${t('common.save')}</button></form></td>
            <td>${badge('stockState', p.stockState)}</td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : emptyState(products.length ? t('inventory.noMatch') : t('inventory.empty'), 'box', products.length ? '' : `<button class="btn btn-primary btn-sm" type="button" data-add>${icon('plus')}${t('inventory.add')}</button>`);
    $$('[data-add]', root).forEach((b) => b.addEventListener('click', () => openAdd()));
  }

  async function reload() {
    products = await getJson('/api/products');
    renderState();
    renderTable();
  }

  renderState();
  renderTable();

  $('#q', root).addEventListener('input', (e) => {
    ui.q = e.target.value;
    renderTable();
  });
  $('#state', root).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-state]');
    if (!b) return;
    ui.state = b.dataset.state;
    renderState();
    renderTable();
  });
  $('#table', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    if (b) openDetails(products.find((p) => p.sku === b.dataset.open));
  });
  $('#table', root).addEventListener('submit', async (e) => {
    const f = e.target.closest('form.threshold');
    if (!f) return;
    e.preventDefault();
    const input = f.querySelector('input');
    const v = input.value.trim();
    if (!/^\d+$/.test(v)) {
      input.classList.add('field-error');
      toast(t('validation.STOCK_NUMBER_INVALID', { field: t('inventory.threshold'), sku: f.dataset.sku }), 'bad');
      return;
    }
    const r = await api('PATCH', `/api/products/${encodeURIComponent(f.dataset.sku)}`, { lowStockThreshold: Number(v), manager: session.manager });
    if (r.ok) {
      toast(t('inventory.thresholdSaved', { sku: esc(f.dataset.sku), n: v }), 'ok');
      reload();
    } else toast(esc(errorText(r.body)), 'bad');
  });

  // ─────────────────────────── Add product ───────────────────────────
  function openAdd() {
    const dlg = modal(`
      <form novalidate>
        <div class="modal-head"><div><h2 id="add-title">${t('inventory.addTitle')}</h2><p>${t('inventory.addHelp')}</p></div>
          <button type="button" class="icon-btn" value="close" data-close aria-label="${esc(t('common.cancel'))}">${icon('x')}</button></div>
        <div class="fields">
          <label>${t('inventory.fSku')}<input name="sku" maxlength="32" autocomplete="off" spellcheck="false" placeholder="${esc(t('inventory.skuPlaceholder'))}"><span class="help">${t('inventory.skuHelp')}</span><span class="err" data-err="sku"></span></label>
          <label>${t('inventory.fName')}<input name="name" maxlength="120" autocomplete="off" placeholder="${esc(t('inventory.namePlaceholder'))}"><span class="err" data-err="name"></span></label>
          <label>${t('inventory.fStock')}<input name="physicalStock" type="number" min="0" step="1" inputmode="numeric" value="0"><span class="help">${t('inventory.stockHelp')}</span><span class="err" data-err="physicalStock"></span></label>
          <label>${t('inventory.fPrice')}<span class="input-affix"><input name="priceKzt" type="number" min="0" step="1" inputmode="numeric" placeholder="0"><span>${t('common.kzt')}</span></span><span class="err" data-err="priceKzt"></span></label>
          <label class="span2">${t('inventory.thresholdShort')}<input name="lowStockThreshold" type="number" min="0" step="1" inputmode="numeric" value="1"><span class="help">${t('inventory.thresholdHelp')}</span><span class="err" data-err="lowStockThreshold"></span></label>
        </div>
        <div class="form-summary" id="add-summary">${t('inventory.addSummary', { n: 0 })}</div>
        <div class="result" id="add-result" aria-live="polite"></div>
        <div class="row-end"><button type="button" class="btn btn-ghost" data-close>${t('common.cancel')}</button>
          <button class="btn btn-primary" id="add-submit">${icon('plus')}${t('inventory.addSubmit')}</button></div>
      </form>`, 'add-title');
    const form = $('form', dlg);
    addCommand = new Command();
    const setErr = (field, msg) => {
      $(`[data-err="${field}"]`, form).textContent = msg || '';
      form.elements[field].classList.toggle('field-error', Boolean(msg));
      form.elements[field].setAttribute('aria-invalid', String(Boolean(msg)));
    };
    const read = () => Object.fromEntries(FIELDS.map((f) => [f, form.elements[f].value.trim()]));
    const isWhole = (v, max) => /^\d+$/.test(v) && Number(v) <= max;

    // Client checks mirror the server rules; the server re-validates everything.
    function validate(v, only) {
      const errs = {};
      if (!v.sku) errs.sku = t('validation.PRODUCT_SKU_REQUIRED');
      else if (!/^[A-Za-z0-9_-]{1,32}$/.test(v.sku)) errs.sku = t('validation.PRODUCT_SKU_INVALID');
      else if (products.some((p) => p.sku.toLowerCase() === v.sku.toLowerCase())) errs.sku = t('validation.PRODUCT_EXISTS', { sku: v.sku });
      if (!v.name) errs.name = t('validation.PRODUCT_NAME_REQUIRED');
      if (!isWhole(v.physicalStock, MAX_QTY)) errs.physicalStock = t('inventory.errWhole', { max: fmt.num(MAX_QTY) });
      if (!isWhole(v.priceKzt, MAX_PRICE)) errs.priceKzt = t('inventory.errPrice');
      if (!isWhole(v.lowStockThreshold, MAX_QTY)) errs.lowStockThreshold = t('inventory.errWhole', { max: fmt.num(MAX_QTY) });
      for (const f of only ?? FIELDS) setErr(f, errs[f]);
      return errs;
    }
    const touched = new Set();
    form.addEventListener('input', (e) => {
      const v = read();
      if (e.target.name) touched.add(e.target.name);
      validate(v, [...touched]);
      $('#add-summary', form).textContent = t('inventory.addSummary', { n: isWhole(v.physicalStock, MAX_QTY) ? fmt.num(Number(v.physicalStock)) : '0' });
      addCommand.reset();
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#add-submit', form);
      if (btn.disabled) return;
      const v = read();
      const errs = validate(v);
      const first = FIELDS.find((f) => errs[f]);
      if (first) {
        form.elements[first].focus();
        return;
      }
      btn.disabled = true;
      btn.innerHTML = `${icon('spinner', 'spin')}${t('inventory.adding')}`;
      const resultEl = $('#add-result', form);
      resultEl.className = 'result';
      resultEl.innerHTML = '';
      try {
        const r = await addCommand.send('POST', '/api/products', {
          sku: v.sku,
          name: v.name,
          physicalStock: Number(v.physicalStock),
          priceKzt: Number(v.priceKzt),
          lowStockThreshold: Number(v.lowStockThreshold),
          manager: session.manager,
        });
        if (r.ok) {
          dlg.close();
          toast(`${icon('check')} ${t('inventory.added', { sku: esc(r.body.product.sku), name: esc(r.body.product.name) })}`, 'ok');
          ui.q = '';
          ui.state = 'all';
          $('#q', root).value = '';
          ui.flash = r.body.product.sku;
          await reload();
          $(`tr[data-sku="${CSS.escape(r.body.product.sku)}"]`, root)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          return;
        }
        const d = r.body.details || {};
        if (d.field && FIELDS.includes(d.field)) {
          setErr(d.field, errorText(r.body));
          form.elements[d.field].focus();
        } else {
          resultEl.className = 'result bad';
          resultEl.innerHTML = `${icon('alert')}<div>${esc(errorText(r.body))}</div>`;
        }
      } catch (err) {
        resultEl.className = 'result warn';
        resultEl.innerHTML = `${icon('zap')}<div>${esc(err instanceof NetworkError ? t('inventory.addLost') : err.message)}</div>`;
      } finally {
        btn.disabled = false;
        btn.innerHTML = `${icon('plus')}${t('inventory.addSubmit')}`;
      }
    });
    form.elements.sku.focus();
  }

  // ─────────────────────────── Product details ───────────────────────────
  function openDetails(p) {
    if (!p) return;
    const sku = encodeURIComponent(p.sku);
    const dlg = modal(`
      <form method="dialog">
        <div class="modal-head"><div><h2 id="detail-title"><span class="mono">${esc(p.sku)}</span> ${esc(p.name)}</h2><p>${badge('stockState', p.stockState)}</p></div>
          <button type="button" class="icon-btn" data-close aria-label="${esc(t('common.cancel'))}">${icon('x')}</button></div>
        <div class="kv">
          <div><span>${t('common.physical')}</span><b>${fmt.num(p.physicalStock)}</b></div>
          <div><span>${t('common.reserved')}</span><b>${fmt.num(p.reservedQty)}</b></div>
          <div><span>${t('common.available')}</span><b>${fmt.num(p.availableQty)}</b></div>
          <div><span>${t('common.unitPrice')}</span><b>${fmt.kzt(p.priceKzt)}</b></div>
          <div><span>${t('inventory.thresholdShort')}</span><b>${fmt.num(p.lowStockThreshold)}</b></div>
        </div>
        <div class="link-list">
          <a href="#/reservations?sku=${sku}&status=ACTIVE">${icon('lock')}${t('inventory.linkReservations')}</a>
          <a href="#/audit?sku=${sku}">${icon('list')}${t('inventory.linkHistory')}</a>
          <a href="#/alerts?sku=${sku}&status=ALL">${icon('bell')}${t('inventory.linkAlerts')}</a>
        </div>
        <p class="muted small mt12">${t('inventory.updatedAt', { time: fmt.dateTime(p.updatedAt) })}</p>
      </form>`, 'detail-title');
    $$('a', dlg).forEach((a) => a.addEventListener('click', () => dlg.close()));
  }

  if (params.get('add') === '1') {
    // Opened from "Add product" elsewhere: drop the flag without re-rendering the page.
    history.replaceState(null, '', '#/inventory');
    queueMicrotask(openAdd);
  }
  return {
    async live() {
      await reload();
    },
  };
}

/** Opens a temporary <dialog class="modal">, removed from the page when closed. */
function modal(html, labelledBy) {
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  dlg.setAttribute('aria-labelledby', labelledBy);
  dlg.innerHTML = html;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]') || e.target === dlg) dlg.close();
  });
  dlg.showModal();
  return dlg;
}
