import { $, esc, fmt, getJson, badge, qs, emptyState, pager, orderLink, icon, segmented } from '../core.js';
import { t } from '../i18n.js';

export async function render(root, { params, navigate }) {
  const f = { status: params.get('status') || '', sku: params.get('sku') || '', manager: params.get('manager') || '', page: Number(params.get('page')) || 1 };
  const [data, products, managers] = await Promise.all([
    getJson(`/api/reservations${qs({ ...f, pageSize: 20 })}`),
    getJson('/api/products'),
    getJson('/api/managers'),
  ]);
  const s = data.summary;
  root.innerHTML = `
    <section class="card flush">
      <div class="toolbar">
      ${segmented(
        [
          { href: `#/reservations${qs({ ...f, status: '', page: '' })}`, label: t('reservations.all'), count: (s.ACTIVE || 0) + (s.CONSUMED || 0) + (s.RELEASED || 0), active: !f.status },
          { href: `#/reservations${qs({ ...f, status: 'ACTIVE', page: '' })}`, label: t('reservationStatus.ACTIVE'), count: s.ACTIVE || 0, active: f.status === 'ACTIVE', tone: 'held' },
          { href: `#/reservations${qs({ ...f, status: 'CONSUMED', page: '' })}`, label: t('reservationStatus.CONSUMED'), count: s.CONSUMED || 0, active: f.status === 'CONSUMED', tone: 'ok' },
          { href: `#/reservations${qs({ ...f, status: 'RELEASED', page: '' })}`, label: t('reservationStatus.RELEASED'), count: s.RELEASED || 0, active: f.status === 'RELEASED', tone: 'muted' },
        ],
        t('common.status'),
      )}
      <form class="row spacer" id="filters">
        <input type="hidden" name="status" value="${esc(f.status)}">
        <label class="field"><span>${t('common.sku')}</span><select name="sku"><option value="">${t('common.allSkus')}</option>${products.map((p) => `<option ${p.sku === f.sku ? 'selected' : ''}>${esc(p.sku)}</option>`).join('')}</select></label>
        <label class="field"><span>${t('common.manager')}</span><select name="manager"><option value="">${t('common.allManagers')}</option>${managers.map((m) => `<option ${m.name === f.manager ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
        <button class="btn btn-ghost btn-sm">${icon('filter')}${t('common.apply')}</button>
      </form>
      </div>
      <div id="list">${
        data.items.length
          ? `<div class="table-wrap flat"><table><thead><tr><th>${t('common.status')}</th><th>${t('common.product')}</th><th>${t('common.order')}</th>
            <th class="num">${t('reservations.reserved')}</th><th class="num">${t('order.fulfilled')}</th><th class="num">${t('order.released')}</th><th class="num">${t('order.remaining')}</th><th>${t('common.time')}</th></tr></thead><tbody>
            ${data.items
              .map(
                (r) => `<tr class="${r.status === 'ACTIVE' ? 'is-active' : 'is-muted'}"><td>${badge('reservationStatus', r.status)}<span class="sub mono">#${r.id}</span></td><td><span class="mono"><b>${esc(r.sku)}</b></span> ${esc(r.name)}</td>
                <td>${orderLink(r.orderId)} ${badge('status', r.orderStatus)}<span class="sub">${esc(r.manager)}</span></td>
                <td class="num">${r.reservedQty}</td><td class="num">${r.fulfilledQty}</td><td class="num">${r.releasedQty}</td><td class="num"><b>${r.remainingQty}</b></td>
                <td class="small nowrap">${t('reservations.createdAt', { time: fmt.dateTime(r.createdAt) })}${r.closedAt ? `<span class="sub">${t('reservations.closedAt', { time: fmt.dateTime(r.closedAt) })}</span>` : ''}</td></tr>`,
              )
              .join('')}</tbody></table></div>`
          : emptyState(t('reservations.none'))
      }</div>
    </section>`;
  if (data.total > data.pageSize) $('#list', root).append(pager(data, (p) => navigate(`#/reservations${qs({ ...f, page: p })}`)));
  $('#filters', root).addEventListener('submit', (e) => {
    e.preventDefault();
    navigate(`#/reservations${qs({ ...Object.fromEntries(new FormData(e.target)), page: 1 })}`);
  });
}
