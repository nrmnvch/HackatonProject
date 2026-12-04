import { $, $$, esc, fmt, getJson, qs, emptyState, pager, orderLink, icon, badge, setActions } from '../core.js';
import { t, getLang } from '../i18n.js';

const TYPES = ['SEED', 'RESERVE', 'RELEASE', 'FULFILL', 'ADJUST'];

// Catalogue operations store an English summary; show it translated when it has a known shape.
function operationText(o) {
  let m;
  if (o.type === 'UPDATE_THRESHOLD' && (m = /^(\S+) low-stock threshold (\d+) → (\d+)$/.exec(o.message ?? ''))) {
    return t('audit.opThreshold', { sku: esc(m[1]), from: m[2], to: m[3] });
  }
  if (o.type === 'CREATE_PRODUCT' && (m = /^Created (\S+) "(.*)" with (\d+) unit\(s\), price (\d+), threshold (\d+)$/.exec(o.message ?? ''))) {
    return t('audit.opCreated', { sku: esc(m[1]), name: esc(m[2]), n: fmt.num(m[3]), price: fmt.kzt(m[4]), threshold: m[5] });
  }
  return esc(o.message ?? '');
}
const toIsoStart = (d) => (d ? new Date(`${d}T00:00:00`).toISOString() : '');
const toIsoEnd = (d) => (d ? new Date(`${d}T23:59:59.999`).toISOString() : '');

export async function render(root, { params, navigate }) {
  const f = {
    q: params.get('q') || '',
    sku: params.get('sku') || '',
    manager: params.get('manager') || '',
    type: params.get('type') || '',
    orderId: params.get('orderId') || '',
    from: params.get('from') || '',
    to: params.get('to') || '',
    sort: params.get('sort') || 'id',
    dir: params.get('dir') || 'desc',
    page: Number(params.get('page')) || 1,
    pageSize: Number(params.get('pageSize')) || 25,
  };
  const apiParams = { ...f, from: toIsoStart(f.from), to: toIsoEnd(f.to) };
  const [data, facets, products, catalogue] = await Promise.all([
    getJson(`/api/audit${qs(apiParams)}`),
    getJson('/api/audit/facets'),
    getJson('/api/products'),
    getJson('/api/operations?type=CREATE_PRODUCT,UPDATE_THRESHOLD&limit=50'),
  ]);
  const go = (patch) => navigate(`#/audit${qs({ ...f, ...patch })}`);
  const th = (key, label, cls = '') => {
    const active = f.sort === key;
    const next = active && f.dir === 'desc' ? 'asc' : 'desc';
    return `<th class="${cls}"><button class="sort ${active ? 'on' : ''}" data-sort="${key}" data-dir="${next}" aria-label="${esc(t('audit.sortBy', { col: label }))}">${label}${active ? (f.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button></th>`;
  };
  const exportUrl = `/api/audit/export.csv${qs({ ...apiParams, page: '', pageSize: '', sort: '', dir: '', lang: getLang() })}`;

  setActions(`<a class="btn btn-ghost" href="${esc(exportUrl)}" download>${icon('download')}${t('common.exportCsv')}</a>`);
  const chg = (n) => `<span class="chg ${n > 0 ? 'up' : n < 0 ? 'down' : 'zero'}">${n > 0 ? `+${n}` : n}</span>`;
  const pair = (before, after) => `<span class="num-pair">${before} → <b>${after}</b></span><span class="sub">${chg(after - before)}</span>`;
  const moreOpen = Boolean(f.manager || f.from || f.to);
  root.innerHTML = `
    <form class="filters well" id="filters">
      <label class="field grow"><span>${t('common.search')}</span><input name="q" type="search" value="${esc(f.q)}" placeholder="${esc(t('audit.searchPlaceholder'))}"></label>
      <label class="field"><span>${t('common.sku')}</span><select name="sku"><option value="">${t('common.allSkus')}</option>${products.map((p) => `<option ${p.sku === f.sku ? 'selected' : ''}>${esc(p.sku)}</option>`).join('')}</select></label>
      <label class="field"><span>${t('audit.type')}</span><select name="type"><option value="">${t('audit.allTypes')}</option>${TYPES.map((x) => `<option value="${x}" ${x === f.type ? 'selected' : ''}>${t(`movement.${x}`)}</option>`).join('')}</select></label>
      ${f.orderId ? `<input type="hidden" name="orderId" value="${esc(f.orderId)}"><span class="chip">${esc(f.orderId)}</span>` : ''}
      <button class="btn btn-sm">${icon('search')}${t('common.apply')}</button>
      <a class="btn btn-ghost btn-sm" href="#/audit">${t('common.clear')}</a>
      <details class="more filters-more" ${moreOpen ? 'open' : ''}><summary>${t('audit.moreFilters')}</summary><div class="more-body filters">
        <label class="field"><span>${t('common.manager')}</span><select name="manager"><option value="">${t('common.allManagers')}</option>${facets.managers.map((m) => `<option ${m === f.manager ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
        <label class="field"><span>${t('common.from')}</span><input type="date" name="from" value="${esc(f.from)}"></label>
        <label class="field"><span>${t('common.to')}</span><input type="date" name="to" value="${esc(f.to)}"></label>
      </div></details>
    </form>
    <div class="row space mt12"><span class="muted small">${icon('shield')} ${t('audit.readonly')}</span>
      <label class="inline small">${t('common.pageSize')} <select id="page-size">${[25, 50, 100].map((n) => `<option ${n === f.pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
    <div id="list" class="mt8">${
      data.items.length
        ? `<div class="table-wrap card flush"><table class="audit"><thead><tr>
          ${th('createdAt', t('common.time'))}${th('type', t('audit.type'))}${th('sku', t('common.sku'))}${th('quantity', t('audit.qtyShort'), 'num')}
          <th class="num">${t('common.physical')}</th><th class="num">${t('common.reserved')}</th><th class="num">${t('common.available')}</th>
          ${th('manager', t('common.manager'))}<th>${t('common.status')}</th></tr></thead><tbody>
          ${data.items
            .map(
              (m) => `<tr><td>${fmt.dateTime(m.createdAt)}<span class="sub mono" title="${esc(m.idempotencyKey ? `${t('audit.key')}: ${m.idempotencyKey}` : '')}">#${m.id} OP-${m.operationId}${m.idempotencyKey ? ` ${esc(m.idempotencyKey.slice(0, 8))}…` : ''}</span></td>
              <td>${badge('movement', m.movementType)}<span class="sub">${esc(t(`operation.${m.operationType}`))}</span></td>
              <td class="mono"><b>${esc(m.sku)}</b></td><td class="num">${m.quantity}</td>
              <td class="num">${pair(m.physicalBefore, m.physicalAfter)}</td><td class="num">${pair(m.reservedBefore, m.reservedAfter)}</td>
              <td class="num">${pair(m.availableBefore, m.availableAfter)}</td><td>${esc(m.manager ?? '')}${m.orderId ? `<span class="sub">${orderLink(m.orderId)}</span>` : ''}</td>
              <td>${badge('outcome', m.operationStatus)}</td></tr>`,
            )
            .join('')}</tbody></table></div>`
        : emptyState(t('audit.none'))
    }</div>
    <section class="card section">
      <div class="card-head"><div><h2>${t('audit.catalogueTitle')}</h2><p>${t('audit.catalogueSub')}</p></div></div>
      ${
        catalogue.length
          ? `<ul class="feed">${catalogue
              .map((o) => `<li>${badge('outcome', o.outcome)}<span><b>${esc(t(`operation.${o.type}`))}</b> <span class="muted">${operationText(o)}</span></span><span class="meta"><span class="mono">OP-${o.id}</span><span>${esc(o.manager ?? '')}</span><span>${fmt.dateTime(o.createdAt)}</span></span></li>`)
              .join('')}</ul>`
          : emptyState(t('audit.catalogueNone'), 'box')
      }
    </section>`;
  $('#list', root).append(pager(data, (p) => go({ page: p })));
  $('#filters', root).addEventListener('submit', (e) => {
    e.preventDefault();
    navigate(`#/audit${qs({ ...Object.fromEntries(new FormData(e.target)), sort: f.sort, dir: f.dir, pageSize: f.pageSize, page: 1 })}`);
  });
  $('#page-size', root).addEventListener('change', (e) => go({ pageSize: e.target.value, page: 1 }));
  $$('button.sort', root).forEach((b) => b.addEventListener('click', () => go({ sort: b.dataset.sort, dir: b.dataset.dir, page: 1 })));
}
