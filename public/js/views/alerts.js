import { $, $$, esc, fmt, getJson, api, badge, qs, emptyState, pager, orderLink, session, toast, errorText, icon, segmented, setActions } from '../core.js';
import { t } from '../i18n.js';

export function alertText(a) {
  const p = { sku: a.sku, available: a.availableQty, threshold: a.threshold, requested: a.requestedQty ?? '', n: a.occurrences };
  return t(`alertDesc.${a.type}`, p);
}

export async function render(root, { params, navigate }) {
  const f = { status: params.get('status') ?? 'UNRESOLVED', severity: params.get('severity') || '', sku: params.get('sku') || '', page: Number(params.get('page')) || 1 };
  const [data, products] = await Promise.all([getJson(`/api/alerts${qs({ ...f, status: f.status === 'ALL' ? '' : f.status, pageSize: 20 })}`), getJson('/api/products')]);
  const c = data.counts;
  setActions(`<a class="btn btn-ghost" href="#/inventory?state=low">${icon('settings')}${t('alerts.configure')}</a>`);
  root.innerHTML = `
    <section class="card flush">
      <div class="toolbar">
      ${segmented(
        [
          ['UNRESOLVED', t('alerts.unresolved'), (c.OPEN || 0) + (c.ACKNOWLEDGED || 0), ''],
          ['OPEN', t('alertStatus.OPEN'), c.OPEN || 0, 'bad'],
          ['ACKNOWLEDGED', t('alertStatus.ACKNOWLEDGED'), c.ACKNOWLEDGED || 0, 'warn'],
          ['RESOLVED', t('alertStatus.RESOLVED'), c.RESOLVED || 0, 'ok'],
          ['ALL', t('alerts.allHistory'), undefined, ''],
        ].map(([v, label, count, tone]) => ({ href: `#/alerts${qs({ ...f, status: v, page: '' })}`, label, count, tone, active: f.status === v })),
        t('common.status'),
      )}
      <form class="row spacer" id="filters">
        <input type="hidden" name="status" value="${esc(f.status)}">
        <label class="field"><span>${t('alerts.severity')}</span><select name="severity"><option value="">${t('alerts.allSeverities')}</option>${['CRITICAL', 'WARNING', 'INFO'].map((s) => `<option value="${s}" ${s === f.severity ? 'selected' : ''}>${t(`severity.${s}`)}</option>`).join('')}</select></label>
        <label class="field"><span>${t('common.sku')}</span><select name="sku"><option value="">${t('common.allSkus')}</option>${products.map((p) => `<option ${p.sku === f.sku ? 'selected' : ''}>${esc(p.sku)}</option>`).join('')}</select></label>
        <button class="btn btn-ghost btn-sm">${icon('filter')}${t('common.apply')}</button>
      </form>
      </div>
      <div id="list">${
        data.items.length
          ? `<div class="table-wrap flat"><table><thead><tr><th>${t('alerts.severity')}</th><th>${t('common.product')}</th><th>${t('alerts.description')}</th>
            <th class="num">${t('alerts.currentAvailable')}</th><th class="num">${t('inventory.thresholdShort')}</th><th>${t('common.status')}</th><th></th></tr></thead><tbody>
            ${data.items
              .map(
                (a) => `<tr class="${a.status === 'OPEN' ? 'is-open' : a.status === 'RESOLVED' ? 'is-muted' : ''}"><td>${badge('severity', a.severity)}</td><td><span class="mono"><b>${esc(a.sku)}</b></span> ${esc(a.name)}<span class="sub">${t(`alertType.${a.type}`)}</span></td>
                <td>${esc(alertText(a))}${a.orderId ? ` ${orderLink(a.orderId)}` : ''}
                  <span class="sub">${t('alerts.detailLine', { at: a.availableQty, n: a.occurrences, created: fmt.dateTime(a.createdAt), updated: fmt.dateTime(a.updatedAt) })}</span></td>
                <td class="num"><b>${a.currentAvailable}</b></td><td class="num">${a.threshold}</td>
                <td>${badge('alertStatus', a.status)}${a.acknowledgedBy ? `<div class="muted small">${t('alerts.ackBy', { manager: esc(a.acknowledgedBy), at: fmt.time(a.acknowledgedAt) })}</div>` : ''}${a.resolvedAt ? `<div class="muted small">${fmt.time(a.resolvedAt)}</div>` : ''}</td>
                <td>${a.status === 'OPEN' ? `<button class="btn btn-ghost btn-sm ack" data-id="${a.id}">${icon('check')}${t('alerts.acknowledge')}</button>` : ''}</td></tr>`,
              )
              .join('')}</tbody></table></div>`
          : emptyState(t('alerts.none'), 'check')
      }</div>
    </section>`;
  if (data.total > data.pageSize) $('#list', root).append(pager(data, (p) => navigate(`#/alerts${qs({ ...f, page: p })}`)));
  $('#filters', root).addEventListener('submit', (e) => {
    e.preventDefault();
    navigate(`#/alerts${qs({ ...Object.fromEntries(new FormData(e.target)), page: 1 })}`);
  });
  $$('.ack', root).forEach((b) =>
    b.addEventListener('click', async () => {
      b.disabled = true;
      const r = await api('POST', `/api/alerts/${b.dataset.id}/acknowledge`, { manager: session.manager });
      if (!r.ok) toast(esc(errorText(r.body)), 'bad');
      render(root, { params, navigate });
    }),
  );
}
