import { $, esc, fmt, getJson, qs, emptyState, icon } from '../core.js';
import { t, locale } from '../i18n.js';
import { barChart, hBars, shareBar, lineChart, COLORS, STATUS_COLORS } from '../charts.js';

const MOVEMENT_COLORS = { RESERVE: COLORS.reserved, RELEASE: COLORS.released, FULFILL: COLORS.fulfilled, ADJUST: COLORS.adjust };

const toIsoStart = (d) => (d ? new Date(`${d}T00:00:00`).toISOString() : '');
const toIsoEnd = (d) => (d ? new Date(`${d}T23:59:59.999`).toISOString() : '');
const dayStr = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

function bucketLabel(b, unit) {
  // Buckets are UTC prefixes: YYYY-MM-DD, YYYY-MM-DDTHH, YYYY-MM-DDTHH:MM
  const iso = unit === 'day' ? `${b}T00:00:00Z` : unit === 'hour' ? `${b}:00:00Z` : `${b}:00Z`;
  const d = new Date(iso);
  return unit === 'day' ? fmt.date(d.toISOString()) : d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
}

export async function render(root, { params, navigate }) {
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const a = await getJson(`/api/analytics${qs({ from: toIsoStart(from), to: toIsoEnd(to) })}`);
  const today = dayStr(new Date());
  const weekAgo = dayStr(new Date(Date.now() - 6 * 86400e3));

  const buckets = [...new Set([...a.reservationTrend.map((r) => r.bucket), ...a.movementHistory.map((r) => r.bucket)])].sort();
  const mvTypes = ['RESERVE', 'FULFILL', 'RELEASE', 'ADJUST'];
  const skus = [...new Set(a.availability.map((p) => p.sku))].sort();
  const rate = a.reservationRates;
  // A rate over zero attempts is not 0%: show that there is no data yet.
  const pct = (x, n) => (n ? fmt.pct(x) : `<span class="muted">${t('analytics.noRate')}</span>`);

  root.innerHTML = `
    <form class="filters well" id="range">
      <label class="field"><span>${t('common.from')}</span><input type="date" name="from" value="${esc(from)}"></label>
      <label class="field"><span>${t('common.to')}</span><input type="date" name="to" value="${esc(to)}"></label>
      <button class="btn btn-sm">${t('common.apply')}</button>
      <a class="btn btn-ghost btn-sm" href="#/analytics?from=${today}&to=${today}">${t('analytics.today')}</a>
      <a class="btn btn-ghost btn-sm" href="#/analytics?from=${weekAgo}&to=${today}">${t('analytics.last7')}</a>
      <a class="btn btn-ghost btn-sm" href="#/analytics">${t('analytics.allTime')}</a>
      <span class="muted small">${a.range.firstActivity ? t('analytics.activityRange', { from: fmt.dateTime(a.range.firstActivity), to: fmt.dateTime(a.range.lastActivity), bucket: t(`analytics.bucket.${a.range.bucket}`) }) : t('analytics.noActivity')}</span>
    </form>
    <section class="card section"><div class="kpis">
      <div class="kpi"><span>${t('analytics.successRate')}</span><b>${pct(rate.successRate, rate.confirmed + rate.rejected)}</b><small>${t('analytics.confirmedOf', { ok: rate.confirmed, total: rate.confirmed + rate.rejected })}</small></div>
      <div class="kpi"><span>${t('analytics.rejectionRate')}</span><b>${pct(rate.rejectionRate, rate.confirmed + rate.rejected)}</b><small>${t('analytics.rejectedOf', { n: rate.rejected })}</small></div>
      <div class="kpi"><span>${t('analytics.completionRate')}</span><b>${pct(a.completion.rate, a.completion.accepted)}</b><small>${t('analytics.completionSub', { f: a.completion.fulfilled, n: a.completion.accepted })}</small></div>
      <div class="kpi"><span>${t('analytics.activeManagers')}</span><b>${a.managerActivity.length}</b><small>${t('analytics.operationsCount', { n: a.managerActivity.reduce((s, m) => s + m.total, 0) })}</small></div>
    </div></section>
    <h2 class="section-heading section">${t('analytics.productsTitle')}</h2>
    <div class="grid cols-2">
      <section class="card"><h2>${t('analytics.topReserved')}</h2>${hBars(a.topReserved.map((r) => ({ label: `${r.sku} ${r.name}`, value: r.units, note: t('analytics.inOrders', { n: r.orders }) })), { color: COLORS.reserved, unit: t('common.unitsShort') })}</section>
      <section class="card"><h2>${t('analytics.topRejected')}</h2>${hBars(a.topRejected.map((r) => ({ label: `${r.sku} ${r.name}`, value: r.rejections, note: t('analytics.shortUnits', { n: r.short_units }) })), { color: COLORS.rejected })}</section>
      <section class="card"><h2>${t('analytics.topFulfilled')}</h2>${hBars(a.topFulfilled.map((r) => ({ label: `${r.sku} ${r.name}`, value: r.units, note: t('analytics.inOrders', { n: r.orders }) })), { color: COLORS.fulfilled, unit: t('common.unitsShort') })}</section>
      <section class="card"><h2>${t('analytics.topCancelled')}</h2>${hBars(a.topCancelled.map((r) => ({ label: `${r.sku} ${r.name}`, value: r.units, note: t('analytics.inOrders', { n: r.orders }) })), { color: COLORS.released, unit: t('common.unitsShort') })}</section>
    </div>
    <h2 class="section-heading section">${t('analytics.trendsTitle')}</h2>
    <div class="grid cols-2">
      <section class="card"><h2>${t('analytics.reservationTrend')}</h2>
        ${barChart({
          categories: buckets.map((b) => bucketLabel(b, a.range.bucket)),
          stacked: true,
          series: [
            { label: t('analytics.confirmed'), color: COLORS.available, values: buckets.map((b) => a.reservationTrend.find((r) => r.bucket === b)?.confirmed || 0) },
            { label: t('analytics.rejected'), color: COLORS.rejected, values: buckets.map((b) => a.reservationTrend.find((r) => r.bucket === b)?.rejected || 0) },
          ],
        })}</section>
      <section class="card"><h2>${t('analytics.movementHistory')}</h2>
        ${barChart({
          categories: buckets.map((b) => bucketLabel(b, a.range.bucket)),
          stacked: true,
          series: mvTypes.map((type) => ({ label: t(`movement.${type}`), color: MOVEMENT_COLORS[type], values: buckets.map((b) => a.movementHistory.find((r) => r.bucket === b && r.type === type)?.units || 0) })),
        })}</section>
    </div>
    <div class="grid cols-3-2 mt16">
      <section class="card"><h2>${t('analytics.availabilityTrend')}</h2>
        ${lineChart(skus.map((sku, i) => ({ label: sku, color: COLORS.series[i % COLORS.series.length], points: a.availability.filter((p) => p.sku === sku).map((p) => ({ t: Date.parse(p.at), y: p.available })) })))}</section>
      <section class="card"><h2>${t('analytics.orderStatus')}</h2>
        ${shareBar(Object.keys(STATUS_COLORS).map((s) => ({ label: t(`status.${s}`), value: a.orderStatus[s] || 0, color: STATUS_COLORS[s] })), { caption: t('common.total') })}</section>
    </div>
    <section class="card mt16"><h2>${icon('users')} ${t('analytics.managerActivity')}</h2>
      ${a.managerActivity.length ? `<div class="table-wrap flat"><table><thead><tr><th>${t('common.manager')}</th><th class="num">${t('analytics.reservations')}</th><th class="num">${t('analytics.rejections')}</th><th class="num">${t('analytics.fulfilments')}</th><th class="num">${t('analytics.cancellations')}</th><th class="num">${t('analytics.other')}</th><th class="num">${t('common.total')}</th><th class="w30"></th></tr></thead><tbody>
      ${a.managerActivity.map((m) => {
        const max = Math.max(...a.managerActivity.map((x) => x.total));
        return `<tr><td><b>${esc(m.manager)}</b></td><td class="num">${m.reservations}</td><td class="num">${m.rejections}</td><td class="num">${m.fulfilments}</td><td class="num">${m.cancellations}</td><td class="num">${m.other}</td><td class="num"><b>${m.total}</b></td>
          <td><div class="stockbar" style="width:${(m.total / max) * 100}%"><span style="flex:${m.reservations};background:${COLORS.available}"></span><span style="flex:${m.rejections};background:${COLORS.rejected}"></span><span style="flex:${m.fulfilments};background:${COLORS.fulfilled}"></span><span style="flex:${m.cancellations + m.other};background:${COLORS.released}"></span></div></td></tr>`;
      }).join('')}</tbody></table></div>` : emptyState(t('analytics.noActivity'))}
    </section>`;

  $('#range', root).addEventListener('submit', (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    navigate(`#/analytics${qs(f)}`);
  });
}
