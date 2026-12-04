import { $, $$, esc, fmt, getJson, api, badge, meta, session, Command, showResult, showLost, showError, NetworkError, toast, confirmDialog, emptyState, icon, errorText, shortagesHtml } from '../core.js';
import { t } from '../i18n.js';
import { orderForm } from '../order-form.js';

const lineList = (lines = []) => lines.map((l) => `${l.quantity}×${esc(l.sku)}`).join(', ');
const changeList = (changes = []) =>
  changes
    .map((c) => `${esc(c.sku)}: ${t('timeline.physicalDelta')} ${fmt.signed(c.physicalDelta)}, ${t('timeline.reservedDelta')} ${fmt.signed(c.reservedDelta)}`)
    .join('; ');

/** Translated description built from the event type and its structured data. */
export function eventText(e) {
  const d = e.data || {};
  switch (e.type) {
    case 'ORDER_CREATED':
      return t('timeline.created', { lines: lineList(d.lines), total: fmt.kzt(d.totalKzt ?? 0) });
    case 'ORDER_UPDATED':
      return t('timeline.updated', { lines: lineList(d.lines), total: fmt.kzt(d.totalKzt ?? 0) });
    case 'RESERVATION_REQUESTED':
      return t('timeline.requested', { lines: lineList(d.lines) });
    case 'RESERVATION_CONFIRMED':
    case 'PARTIAL_FULFILLMENT':
    case 'FULL_FULFILLMENT':
      return changeList(d.changes);
    case 'RESERVATION_REJECTED':
      return `${t('timeline.rejected')}${shortagesHtml(d.shortages)}`;
    case 'FULFILLMENT_REJECTED':
      return `${t('timeline.fulfilmentRefused')} ${(d.problems || []).map((p) => t('order.problem', p)).join('; ') || (d.status ? t('validation.INVALID_ORDER_STATE', { status: t(`status.${d.status}`) }) : '')}`;
    case 'ORDER_CANCELLED':
      return `${d.reason === 'SCENARIO_RESET' ? `${t('timeline.byScenarioReset')} ` : ''}${d.released?.length ? t('timeline.released', { lines: lineList(d.released) }) : t('timeline.nothingReleased')}`;
    case 'CANCEL_NOOP':
      return t('timeline.cancelNoop');
    case 'IDEMPOTENT_RETRY':
      return t('timeline.retry', { operation: t(`timeline.op.${d.operation}`) });
    default:
      return esc(e.description);
  }
}

const EVENT_ICON = {
  ORDER_CREATED: 'file',
  ORDER_UPDATED: 'file',
  RESERVATION_REQUESTED: 'send',
  RESERVATION_CONFIRMED: 'lock',
  RESERVATION_REJECTED: 'alert',
  PARTIAL_FULFILLMENT: 'box',
  FULL_FULFILLMENT: 'check',
  FULFILLMENT_REJECTED: 'alert',
  ORDER_CANCELLED: 'x',
  CANCEL_NOOP: 'retry',
  IDEMPOTENT_RETRY: 'retry',
};

const EVENT_TONE = {
  RESERVATION_CONFIRMED: 'ok',
  FULL_FULFILLMENT: 'ok',
  PARTIAL_FULFILLMENT: 'info',
  RESERVATION_REJECTED: 'bad',
  FULFILLMENT_REJECTED: 'bad',
  ORDER_CANCELLED: 'warn',
  IDEMPOTENT_RETRY: 'info',
  CANCEL_NOOP: 'muted',
};

const chg = (n) => `<span class="chg ${n > 0 ? 'up' : n < 0 ? 'down' : 'zero'}">${n > 0 ? `+${n}` : n}</span>`;
const pair = (before, after) => `<span class="num-pair">${before} → <b>${after}</b></span><span class="sub">${chg(after - before)}</span>`;

export function movementsTable(ms) {
  if (!ms.length) return emptyState(t('audit.none'));
  return `<div class="table-wrap flat"><table class="audit"><thead><tr><th>${t('common.time')}</th><th>${t('audit.type')}</th><th>${t('common.sku')}</th><th class="num">${t('audit.qtyShort')}</th>
    <th class="num">${t('common.physical')}</th><th class="num">${t('common.reserved')}</th><th class="num">${t('common.available')}</th><th>${t('common.manager')}</th></tr></thead><tbody>
    ${ms
      .map(
        (m) => `<tr><td>${fmt.time(m.createdAt)}<span class="sub mono">#${m.id} OP-${m.operationId}</span></td><td>${badge('movement', m.movementType)}</td><td class="mono"><b>${esc(m.sku)}</b></td><td class="num">${m.quantity}</td>
        <td class="num">${pair(m.physicalBefore, m.physicalAfter)}</td><td class="num">${pair(m.reservedBefore, m.reservedAfter)}</td>
        <td class="num">${pair(m.availableBefore, m.availableAfter)}</td><td>${esc(m.manager ?? '')}</td></tr>`,
      )
      .join('')}</tbody></table></div>`;
}

export async function render(root, { id }) {
  const [o, products] = await Promise.all([getJson(`/api/orders/${encodeURIComponent(id)}`), getJson('/api/products')]);
  const active = o.status === 'RESERVED' || o.status === 'PARTIALLY_FULFILLED';
  const cancellable = active || o.status === 'DRAFT';
  root.innerHTML = `
    <p><a href="#/orders" class="link">${icon('chevronLeft')}${t('order.back')}</a></p>
    <div class="order-head card">
      <div><div class="row"><span class="mono order-id">${esc(o.id)}</span>${badge('status', o.status, 'lg')}</div>
        <p class="muted small mt8">${meta(t('order.meta', { manager: esc(o.manager), created: fmt.dateTime(o.createdAt) }), o.confirmedAt ? t('order.reservedAt', { at: fmt.dateTime(o.confirmedAt) }) : '', o.cancelledAt ? t('order.cancelledAt', { at: fmt.dateTime(o.cancelledAt) }) : '')}</p></div>
      <div class="order-kpis">
        <div><span>${t('order.ordered')}</span><b>${o.totals.ordered}</b></div>
        <div><span>${t('order.fulfilled')}</span><b>${o.totals.fulfilled}</b></div>
        <div><span>${t('order.remaining')}</span><b>${o.totals.remaining}</b></div>
        <div><span>${t('common.total')}</span><b>${fmt.kzt(o.totalKzt)}</b></div>
      </div>
    </div>
    ${o.rejection ? `<div class="result bad">${t('order.rejectedBanner')}${shortagesHtml(o.rejection.shortages)}</div>` : ''}
    <section class="card mt16">
      <div class="card-head"><h2>${t('order.lines')}</h2><span class="chip">${icon('user')}${t('order.actingAs', { manager: esc(session.manager) })}</span></div>
      <div class="table-wrap flat"><table><thead><tr><th>${t('common.sku')}</th><th>${t('common.product')}</th><th class="num">${t('order.ordered')}</th><th class="num">${t('order.fulfilled')}</th><th class="num">${t('order.released')}</th>
        <th class="num">${t('order.remaining')}</th><th class="num">${t('common.unitPrice')}</th><th class="num">${t('order.lineTotal')}</th><th>${t('order.reservation')}</th>${active ? `<th>${t('order.issueNow')}</th>` : ''}</tr></thead><tbody>
      ${o.items
        .map(
          (i) => `<tr><td class="mono"><b>${esc(i.sku)}</b></td><td>${esc(i.name)}</td><td class="num">${i.orderedQty}</td><td class="num">${i.fulfilledQty}</td><td class="num">${i.releasedQty}</td>
          <td class="num"><b>${i.remainingReservedQty}</b></td><td class="num">${fmt.kzt(i.unitPriceKzt)}</td><td class="num">${fmt.kzt(i.lineTotalKzt)}</td><td>${badge('reservationStatus', i.reservationStatus)}</td>
          ${active ? `<td><input type="number" min="0" step="1" value="0" class="w-num" data-sku="${esc(i.sku)}" data-max="${i.remainingReservedQty}" aria-label="${esc(t('order.issueFor', { sku: i.sku }))}" ${i.remainingReservedQty ? '' : 'disabled'}></td>` : ''}</tr>`,
        )
        .join('')}</tbody></table></div>
      ${o.status === 'DRAFT' ? `<div class="mt16"><h3>${t('order.editDraft')}</h3><div id="draft-form"></div></div>` : ''}
      <div class="row space mt12">
        ${active ? `<label class="check"><input type="checkbox" id="lost"> ${t('lost.simulate')}</label>` : '<span></span>'}
        <div class="row">
          ${o.status === 'DRAFT' ? `<button class="btn btn-ghost" id="save-draft" type="button">${t('order.saveDraft')}</button><button class="btn btn-primary" id="confirm-draft" type="button">${icon('lock')}${t('orders.confirmReserve')}</button>` : ''}
          ${active ? `<button class="btn btn-ghost" id="fill-all" type="button">${t('order.fillAll')}</button><button class="btn btn-primary" id="fulfil" type="button">${icon('send')}${t('order.issue')}</button>` : ''}
          ${cancellable || o.status === 'CANCELLED' ? `<button class="btn btn-danger" id="cancel" type="button">${o.status === 'CANCELLED' ? t('order.cancelAgain') : t('order.cancel')}</button>` : ''}
        </div>
      </div>
      <p class="muted small">${t('order.serverValidates')}</p>
      <div id="result" aria-live="polite"></div>
    </section>
    <div class="grid mt16">
      <section class="card"><div class="card-head"><h2>${t('order.timeline')}</h2></div>
        ${o.timeline.length ? `<ol class="timeline">${o.timeline
          .map(
            (e) => `<li class="tl-${EVENT_TONE[e.type] || 'default'}"><span class="tl-mark">${icon(EVENT_ICON[e.type] || 'clock')}</span><div class="tl-head"><b>${t(`event.${e.type}`)}</b><span class="muted small">${fmt.dateTime(e.createdAt)}</span></div>
            <div class="tl-body">${eventText(e)}</div>
            ${meta(esc(e.manager ?? ''), e.operationId ? `<span class="mono">OP-${e.operationId}</span>` : '', e.requestKey ? `${t('order.key')} <span class="mono">${esc(e.requestKey.slice(0, 12))}…</span>` : '')}</li>`,
          )
          .join('')}</ol>` : emptyState(t('order.noEvents'))}
      </section>
      <section class="card"><div class="card-head"><h2>${t('order.movements')}</h2></div>${movementsTable(o.movements)}</section>
    </div>`;

  const resultEl = $('#result', root);
  const cmd = new Command();
  let draftForm = null;
  if (o.status === 'DRAFT') {
    draftForm = orderForm($('#draft-form', root), { getProducts: () => products, initialLines: o.items.map((i) => ({ sku: i.sku, quantity: i.orderedQty })), stateKey: `draft-${o.id}` });
  }
  const rerender = () => render(root, { id });

  async function run(method, url, body, { lost } = {}) {
    try {
      const r = await cmd.send(method, url, body, { lostResponse: lost });
      showResult(resultEl, r);
      if (!r.ok) toast(esc(errorText(r.body)), 'bad');
      if (r.ok || r.body.error === 'INSUFFICIENT_STOCK') setTimeout(rerender, 700);
    } catch (err) {
      if (err instanceof NetworkError) {
        showLost(resultEl, () => {
          const box = $('#lost', root);
          if (box) box.checked = false;
          run(method, url, body);
        });
      } else showError(resultEl, err.message);
    }
  }

  $('#fill-all', root)?.addEventListener('click', () => $$('input[data-sku]', root).forEach((inp) => (inp.value = inp.dataset.max)));
  $('#fulfil', root)?.addEventListener('click', () => {
    const lines = [];
    for (const inp of $$('input[data-sku]', root)) {
      const v = inp.value.trim();
      if (v === '' || v === '0') continue;
      if (!/^\d+$/.test(v)) {
        inp.classList.add('field-error');
        return showError(resultEl, t('validation.QUANTITY_INTEGER', { line: '', sku: inp.dataset.sku }));
      }
      lines.push({ sku: inp.dataset.sku, quantity: Number(v) });
    }
    if (!lines.length) return showError(resultEl, t('order.enterQuantity'));
    // Over-issue is NOT blocked here on purpose: the server rejects it atomically.
    run('POST', `/api/orders/${o.id}/fulfill`, { manager: session.manager, lines }, { lost: $('#lost', root)?.checked });
  });
  $('#cancel', root)?.addEventListener('click', async () => {
    if (o.status !== 'CANCELLED') {
      const ok = await confirmDialog({ title: t('order.cancelTitle', { id: o.id }), text: t('order.cancelText'), ok: t('order.cancel') });
      if (!ok) return;
    }
    run('POST', `/api/orders/${o.id}/cancel`, { manager: session.manager }, { lost: $('#lost', root)?.checked });
  });
  $('#confirm-draft', root)?.addEventListener('click', () => run('POST', `/api/orders/${o.id}/confirm`, { manager: session.manager }));
  $('#save-draft', root)?.addEventListener('click', async () => {
    let lines;
    try {
      lines = draftForm.payloadLines();
    } catch (err) {
      return showError(resultEl, err.message);
    }
    const r = await api('PUT', `/api/orders/${o.id}`, { manager: session.manager, lines });
    showResult(resultEl, r);
    if (r.ok) setTimeout(rerender, 500);
  });

  return {
    live(evt) {
      if (!evt.orderId || evt.orderId === o.id || evt.kind === 'SCENARIO_RESET') rerender();
    },
  };
}
