import { $, $$, esc, fmt, getJson, api, badge, session, qs, emptyState, pager, orderLink, showResult, showLost, showError, NetworkError, icon } from '../core.js';
import { t } from '../i18n.js';
import { orderForm } from '../order-form.js';

const STATUSES = ['DRAFT', 'RESERVED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED', 'REJECTED'];

export async function render(root, { params, navigate }) {
  let products = await getJson('/api/products');
  const managers = await getJson('/api/managers');
  const filters = { status: params.get('status') || '', manager: params.get('manager') || '', q: params.get('q') || '', page: Number(params.get('page')) || 1 };

  root.innerHTML = `
    <div class="grid cols-2-3">
      <section class="card">
        <div class="card-head"><h2>${t('orders.create')}</h2><span class="chip" title="${esc(t('app.actingAs'))}">${icon('user')}${esc(session.manager)}</span></div>
        <ol class="steps"><li>${t('orders.step1')}</li><li>${t('orders.step2')}</li><li>${t('orders.step3')}</li><li>${t('orders.step4')}</li></ol>
        <div id="form"></div>
        <div class="row-end mt12"><button class="btn btn-ghost" id="draft" type="button">${t('orders.saveDraft')}</button>
          <button class="btn btn-primary" id="confirm" type="button">${icon('lock')}${t('orders.confirmReserve')}</button></div>
        <div id="result" aria-live="polite"></div>
        <details class="more"><summary>${t('common.advanced')}</summary><div class="more-body"><p class="muted small">${t('orders.createHelp')}</p><label class="check"><input type="checkbox" id="lost"> ${t('lost.simulate')}</label></div></details>
      </section>
      <section class="card">
        <div class="card-head"><h2>${t('orders.all')}</h2></div>
        <form class="filters" id="filters">
          <label class="field"><span>${t('common.search')}</span><input name="q" type="search" value="${esc(filters.q)}" placeholder="${esc(t('orders.searchPlaceholder'))}"></label>
          <label class="field"><span>${t('common.status')}</span><select name="status"><option value="">${t('common.allStatuses')}</option>${STATUSES.map((s) => `<option value="${s}" ${s === filters.status ? 'selected' : ''}>${t(`status.${s}`)}</option>`).join('')}</select></label>
          <label class="field"><span>${t('common.manager')}</span><select name="manager"><option value="">${t('common.allManagers')}</option>${managers.map((m) => `<option ${m.name === filters.manager ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
          <button class="btn btn-ghost btn-sm">${icon('search')}${t('common.apply')}</button>
        </form>
        <div id="list"></div>
      </section>
    </div>`;

  const form = orderForm($('#form', root), { getProducts: () => products, stateKey: 'orders-create' });
  const resultEl = $('#result', root);

  async function loadList() {
    const data = await getJson(`/api/orders${qs({ ...filters, pageSize: 12 })}`);
    const list = $('#list', root);
    list.innerHTML = data.items.length
      ? `<div class="table-wrap flat"><table><thead><tr><th>${t('common.order')}</th><th>${t('common.status')}</th><th>${t('orders.items')}</th>
          <th class="num">${t('orders.orderedFulfilledRemaining')}</th><th class="num">${t('common.total')}</th></tr></thead><tbody>
        ${data.items
          .map(
            (o) => `<tr class="clickable ${o.status === 'RESERVED' || o.status === 'PARTIALLY_FULFILLED' ? 'is-active' : o.status === 'CANCELLED' ? 'is-muted' : ''}" data-id="${esc(o.id)}"><td>${orderLink(o.id)}<span class="sub">${esc(o.manager)}</span></td><td>${badge('status', o.status)}</td>
            <td class="small">${o.items.map((i) => `${i.orderedQty}×${esc(i.sku)}`).join(', ')}</td>
            <td class="num">${o.totals.ordered} / ${o.totals.fulfilled} / <b>${o.totals.remaining}</b></td><td class="num">${fmt.kzt(o.totalKzt)}<span class="sub" title="${esc(t('common.updated'))}">${fmt.time(o.updatedAt)}</span></td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : emptyState(t('orders.none'));
    if (data.total > data.pageSize) list.append(pager(data, (p) => navigate(`#/orders${qs({ ...filters, page: p })}`)));
    $$('tr.clickable', list).forEach((tr) => tr.addEventListener('click', (e) => !e.target.closest('a') && navigate(`#/orders/${tr.dataset.id}`)));
  }
  $('#filters', root).addEventListener('submit', (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    navigate(`#/orders${qs({ ...f, page: 1 })}`);
  });

  async function submit(kind) {
    let lines;
    try {
      lines = form.payloadLines();
    } catch (err) {
      return showError(resultEl, err.message);
    }
    const buttons = [$('#draft', root), $('#confirm', root)];
    buttons.forEach((b) => (b.disabled = true));
    try {
      const r =
        kind === 'draft'
          ? await api('POST', '/api/orders/drafts', { manager: session.manager, lines })
          : await form.cmd.send('POST', '/api/orders', { manager: session.manager, lines }, { lostResponse: $('#lost', root).checked });
      showResult(resultEl, r);
      if (r.ok) form.clear();
    } catch (err) {
      if (err instanceof NetworkError) {
        showLost(resultEl, () => {
          $('#lost', root).checked = false;
          submit('confirm');
        });
      } else showError(resultEl, err.message);
    } finally {
      buttons.forEach((b) => (b.disabled = false));
      products = await getJson('/api/products');
      form.render();
      loadList();
    }
  }
  $('#confirm', root).addEventListener('click', () => submit('confirm'));
  $('#draft', root).addEventListener('click', () => submit('draft'));
  await loadList();

  return {
    async live() {
      products = await getJson('/api/products');
      form.render();
      loadList();
    },
  };
}
