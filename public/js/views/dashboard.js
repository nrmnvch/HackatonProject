import { $, $$, esc, fmt, getJson, badge, emptyState, icon, orderLink, meta, setActions } from '../core.js';
import { t } from '../i18n.js';
import { barChart, COLORS, STATUS_COLORS } from '../charts.js';
import { alertText } from './alerts.js';

// Ledger figure: one side of "physical = reserved + available".
const fig = (cls, label, value, sub, href) =>
  `<${href ? `a href="${href}"` : 'div'} class="lf ${cls}"><span class="lf-label"><i></i>${label}</span><span class="lf-value">${value}</span><span class="lf-sub">${sub}</span></${href ? 'a' : 'div'}>`;

// Order statuses shown as small counters under "Active orders".
const FINISHED = ['FULFILLED', 'CANCELLED', 'REJECTED', 'DRAFT'];

export async function render(root) {
  const d = await getJson('/api/dashboard');
  const T = d.totals;
  setActions(`<a class="btn btn-ghost" href="#/inventory?add=1">${icon('plus')}${t('inventory.add')}</a>
    <a class="btn btn-primary" href="#/orders">${icon('cart')}${t('dashboard.newOrder')}</a>`);

  // Needs attention: unresolved alerts first, then low-stock products without an alert.
  const alerted = new Set(d.alerts.map((a) => a.sku));
  const attention = [
    ...d.alerts.map((a) => ({ badge: badge('severity', a.severity), sku: a.sku, name: a.name, text: alertText(a), now: a.currentAvailable })),
    ...d.lowStock.filter((p) => !alerted.has(p.sku)).map((p) => ({ badge: badge('stockState', p.stockState), sku: p.sku, name: p.name, text: t('alerts.availVsThreshold', { available: p.availableQty, threshold: p.lowStockThreshold }), now: p.availableQty })),
  ].slice(0, 6);
  const activeOrders = d.recentOrders.filter((o) => o.status === 'RESERVED' || o.status === 'PARTIALLY_FULFILLED').slice(0, 4);

  root.innerHTML = `
    <section class="ledger" aria-label="${esc(t('dashboard.overview'))}">
      <div class="ledger-main">
        <a class="ledger-products" href="#/inventory"><span class="lf-label">${t('dashboard.totalProducts')}</span><span class="lf-value">${fmt.num(T.products)}</span></a>
        <div class="ledger-figs">
          ${fig('lf-phys', t('dashboard.physical'), fmt.num(T.physicalStock), t('dashboard.physicalSub', { value: fmt.kzt(T.inventoryValueKzt) }))}
          <span class="ledger-op" aria-hidden="true">=</span>
          ${fig('lf-res', t('dashboard.reserved'), fmt.num(T.reservedQty), t('dashboard.reservedSub'), '#/reservations?status=ACTIVE')}
          <span class="ledger-op" aria-hidden="true">+</span>
          ${fig('lf-av', t('dashboard.available'), fmt.num(T.availableQty), t('dashboard.availableSub'))}
        </div>
      </div>
      <div class="ledger-bar" role="img" aria-label="${esc(`${t('dashboard.reserved')}: ${T.reservedQty}, ${t('dashboard.available')}: ${T.availableQty}`)}"><span class="seg-res" style="flex:${T.reservedQty}"></span><span class="seg-av" style="flex:${T.availableQty}"></span></div>
    </section>

    <div class="grid cols-2 section">
      <section class="card">
        <div class="card-head"><h2>${t('dashboard.attention')}</h2>
          ${T.openAlerts ? `<span class="badge tone-bad">${icon('bell')}<span>${t('dashboard.openAlerts', { n: T.openAlerts })}</span></span>` : ''}</div>
        ${
          attention.length
            ? `<ul class="attention">${attention
                .map(
                  (a) => `<li>${a.badge}<div class="what"><b>${esc(a.name)}</b> <span class="mono muted">${esc(a.sku)}</span><span class="sub">${esc(a.text)}</span></div>
                  <div class="figure"><b>${fmt.num(a.now)}</b><span>${t('dashboard.availableShort')}</span></div></li>`,
                )
                .join('')}</ul>`
            : emptyState(t('dashboard.allClear'), 'check')
        }
        <div class="card-foot"><a class="link" href="#/alerts">${t('dashboard.openAlertsLink')}</a><a class="link" href="#/inventory?state=low">${t('dashboard.lowStockLink', { n: T.lowStockProducts })}</a></div>
      </section>

      <section class="card">
        <div class="card-head"><h2>${t('dashboard.activeOrders')}</h2><a class="link" href="#/orders">${t('common.viewAll')}</a></div>
        <a class="big-figure" href="#/orders?status=RESERVED"><b>${fmt.num(T.activeOrders)}</b><span>${t('dashboard.pendingSub', { units: fmt.num(T.pendingReservationUnits) })}</span></a>
        ${
          activeOrders.length
            ? `<ul class="feed mt12">${activeOrders.map((o) => `<li>${badge('status', o.status)}<span>${orderLink(o.id)}</span>${meta(esc(o.manager), fmt.kzt(o.totalKzt), fmt.time(o.updatedAt))}</li>`).join('')}</ul>`
            : `<p class="muted mt12">${t('dashboard.noActiveOrders')}</p>`
        }
        <div class="status-row" aria-label="${esc(t('dashboard.statusChart'))}">
          ${FINISHED.map((s) => `<a class="status-pill" href="#/orders?status=${s}" style="--tone:${STATUS_COLORS[s]}"><i></i>${t(`status.${s}`)}<b>${fmt.num(d.orderCounts[s] || 0)}</b></a>`).join('')}
        </div>
      </section>
    </div>

    <div class="grid cols-3-2 section">
      <section class="card">
        <div class="card-head"><h2>${t('dashboard.stockChart')}</h2><a href="#/inventory" class="link">${t('dashboard.toInventory')}</a></div>
        ${barChart({
          categories: d.products.map((p) => p.sku),
          height: 220,
          series: [
            { label: t('common.physical'), color: COLORS.physical, values: d.products.map((p) => p.physicalStock) },
            { label: t('common.reserved'), color: COLORS.reserved, values: d.products.map((p) => p.reservedQty) },
            { label: t('common.available'), color: COLORS.available, values: d.products.map((p) => p.availableQty) },
          ],
        })}
      </section>
      <section class="card">
        <div class="card-head"><h2>${t('dashboard.recentActivity')}</h2>
          <div class="segmented" role="tablist" aria-label="${esc(t('dashboard.recentActivity'))}">
            <button type="button" role="tab" aria-selected="true" data-tab="orders">${t('nav.orders')}</button>
            <button type="button" role="tab" aria-selected="false" data-tab="reservations">${t('nav.reservations')}</button>
            <button type="button" role="tab" aria-selected="false" data-tab="movements">${t('dashboard.movements')}</button>
          </div></div>
        <div class="tab-panel" data-panel="orders">${
          d.recentOrders.length
            ? `<ul class="feed">${d.recentOrders.slice(0, 6).map((o) => `<li>${badge('status', o.status)}<span>${orderLink(o.id)}</span>${meta(esc(o.manager), fmt.kzt(o.totalKzt), fmt.time(o.updatedAt))}</li>`).join('')}</ul>`
            : emptyState(t('orders.none'), 'inbox')
        }<div class="card-foot"><a href="#/orders" class="link">${t('common.viewAll')}</a></div></div>
        <div class="tab-panel" data-panel="reservations" hidden>${
          d.recentReservations.length
            ? `<ul class="feed">${d.recentReservations.map((r) => `<li>${badge('reservationStatus', r.status)}<span><span class="mono">${esc(r.sku)}</span> ×${r.reservedQty} ${orderLink(r.orderId)}</span>${meta(t('reservations.remainingShort', { n: r.remainingQty }), esc(r.manager), fmt.time(r.createdAt))}</li>`).join('')}</ul>`
            : emptyState(t('reservations.none'))
        }<div class="card-foot"><a href="#/reservations" class="link">${t('common.viewAll')}</a></div></div>
        <div class="tab-panel" data-panel="movements" hidden>${
          d.recentMovements.length
            ? `<ul class="feed">${d.recentMovements.slice(0, 6).map((m) => `<li>${badge('movement', m.movementType)}<span><span class="mono">${esc(m.sku)}</span> ×${m.quantity} ${m.orderId ? orderLink(m.orderId) : ''}</span>${meta(t('dashboard.availChange', { from: m.availableBefore, to: m.availableAfter }), esc(m.manager ?? ''), fmt.time(m.createdAt))}</li>`).join('')}</ul>`
            : emptyState(t('dashboard.noMovements'))
        }<div class="card-foot"><a href="#/audit" class="link">${t('common.viewAll')}</a></div></div>
      </section>
    </div>`;

  $$('[role=tab]', root).forEach((b) =>
    b.addEventListener('click', () => {
      $$('[role=tab]', root).forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      $$('.tab-panel', root).forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.tab));
    }),
  );
}
