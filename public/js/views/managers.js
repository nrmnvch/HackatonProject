import { $, esc, fmt, getJson, api, qs, Command, showResult, showLost, showError, NetworkError, toast, errorText, emptyState, orderLink, badge, icon, session, violationText } from '../core.js';
import { t } from '../i18n.js';
import { orderForm } from '../order-form.js';

const PANEL_DEFAULTS = { A: 'Manager X', B: 'Manager Y' };
const panelManager = {}; // remembers the manager chosen per panel for this tab

export async function render(root, { refreshManagers, params }) {
  const managers = await getJson('/api/managers');
  const cells = (n, cls = '') => Array.from({ length: n }, () => `<i class="${cls}"></i>`).join('');
  root.innerHTML = `
    <section class="card" id="about" aria-labelledby="about-title">
      <div class="card-head"><h2 id="about-title">${t('managers.aboutTitle')}</h2></div>
      <div class="explainer">
        <div>
          <ul>
            <li>${icon('user')}<span>${t('managers.aboutWho')}</span></li>
            <li>${icon('box')}<span>${t('managers.aboutShared')}</span></li>
            <li>${icon('globe')}<span>${t('managers.aboutSessions')}</span></li>
          </ul>
          <p class="note">${icon('info')}<span>${t('managers.aboutDemo', { manager: esc(session.manager) })}</span></p>
          <details class="more"><summary>${t('managers.howSafe')}</summary><div class="more-body"><p class="muted">${t('managers.aboutSafe')}</p></div></details>
        </div>
        <div class="example" role="img" aria-label="${esc(t('managers.exAria', { x: 'Manager X', y: 'Manager Y', sku: 'N1' }))}">
          <h3>${t('managers.exTitle', { sku: 'N1' })}</h3>
          <div class="example-row"><span>${t('managers.exStock')}</span><div class="units">${cells(5)}</div></div>
          <div class="example-row"><span>${t('managers.exWants', { name: 'Manager X', n: 4 })}</span><div class="units">${cells(4, 'x')}</div></div>
          <div class="example-row"><span>${t('managers.exWants', { name: 'Manager Y', n: 3 })}</span><div class="units">${cells(3, 'y')}</div></div>
          <div class="example-row"><span>${t('managers.exTogether')}</span><div class="units">${cells(4, 'x')}${cells(1, 'y')}${cells(2, 'y over')}</div></div>
          <p class="verdict-line">${t('managers.exVerdict')}</p>
        </div>
      </div>
    </section>

    <section class="card section">
      <div class="card-head"><div><h2>${t('managers.workspace')}</h2><p>${t('managers.workspaceShort')}</p><span class="scope-chip scope-real mt8">${icon('box')}${t('common.realInventory')}</span></div>
        <div class="row">
          <button class="btn btn-ghost" id="preset" type="button">${t('managers.loadChallenge')}</button>
          <button class="btn btn-primary" id="both" type="button">${icon('zap')}${t('managers.submitBoth')}</button>
        </div></div>
      <div class="grid cols-2">${['A', 'B'].map((p) => `<div class="panel panel-${p}" id="panel-${p}"></div>`).join('')}</div>
      <div class="well mt16" id="outcome"><h3>${t('managers.serverState')}</h3><div class="body"></div></div>
      <details class="more"><summary>${t('managers.moreOptions')}</summary><div class="more-body"><p class="muted small">${t('managers.workspaceHelp')}</p><div class="row">
        <button class="btn btn-ghost btn-sm" id="refresh" type="button">${icon('retry')}${t('managers.refreshSnapshots')}</button>
        <label class="check"><input type="checkbox" id="freeze"> ${t('managers.freeze')}</label>
      </div></div></details>
    </section>

    <section class="card section">
      <div class="card-head"><div><h2>${t('managers.team')}</h2><p>${t('managers.teamSub')}</p></div>
        <form class="row" id="create"><input name="name" maxlength="64" required placeholder="${esc(t('managers.newPlaceholder'))}" aria-label="${esc(t('managers.newPlaceholder'))}">
        <button class="btn btn-sm">${icon('plus')}${t('managers.add')}</button></form></div>
      <div id="team"></div>
    </section>`;
  if (params?.get('about') === '1') queueMicrotask(() => $('#about', root)?.scrollIntoView({ block: 'start' }));

  function renderTeam(list) {
    $('#team', root).innerHTML = `<div class="table-wrap flat"><table><thead><tr><th>${t('common.manager')}</th><th class="num">${t('managers.orders')}</th><th class="num">${t('managers.activeOrders')}</th>
      <th class="num">${t('managers.reservations')}</th><th class="num">${t('managers.rejections')}</th><th class="num">${t('managers.operations')}</th><th>${t('managers.lastActive')}</th><th></th></tr></thead><tbody>
      ${list
        .filter((m) => m.name !== 'system')
        .map(
          (m) => `<tr><td><b>${esc(m.name)}</b>${m.name === session.manager ? ` <span class="chip">${t('managers.thisTab')}</span>` : ''}</td><td class="num">${m.orders}</td><td class="num">${m.activeOrders}</td>
          <td class="num">${m.reservations}</td><td class="num">${m.rejections}</td><td class="num">${m.operations}</td><td class="small">${fmt.dateTime(m.lastActiveAt)}</td>
          <td class="row nowrap"><a class="link" href="#/orders?manager=${encodeURIComponent(m.name)}">${t('managers.viewOrders')}</a> <a class="link" href="#/audit?manager=${encodeURIComponent(m.name)}">${t('nav.audit')}</a></td></tr>`,
        )
        .join('')}</tbody></table></div>`;
  }
  renderTeam(managers);

  $('#create', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = new FormData(e.target).get('name').trim();
    const r = await api('POST', '/api/managers', { name });
    if (r.ok) {
      e.target.reset();
      await refreshManagers();
      renderTeam(await getJson('/api/managers'));
      Object.values(panels).forEach((p) => p.renderHeader());
    } else toast(esc(errorText(r.body)), 'bad');
  });

  // ─────────────── two independent panels on the same database ───────────────
  const panels = {};
  for (const key of ['A', 'B']) {
    const el = $(`#panel-${key}`, root);
    const st = { products: [], seenAt: null, el };
    st.manager = () => panelManager[key] ?? PANEL_DEFAULTS[key];
    el.innerHTML = `<div class="panel-head"></div><div class="snapshot"></div><div class="form"></div>
      <div class="row space mt12"><label class="check"><input type="checkbox" class="lost"> ${t('lost.simulate')}</label>
      <button class="btn submit" type="button">${icon('lock')}${t('managers.submit')}</button></div>
      <div class="result-box" aria-live="polite"></div>
      <h3 class="mt16">${t('managers.myActive')}</h3><div class="mine"></div>`;
    st.renderHeader = () => {
      const names = [...new Set([...managers.map((m) => m.name).filter((n) => n !== 'system'), st.manager()])];
      $('.panel-head', el).innerHTML = `<label class="row"><span class="avatar">${esc(st.manager().replace(/^Manager\s*/i, '').slice(0, 2) || '?')}</span>
        <select class="mgr" aria-label="${esc(t('common.manager'))}">${names.map((n) => `<option ${n === st.manager() ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <span class="muted small seen">${st.seenAt ? t('managers.snapshotAt', { time: fmt.time(st.seenAt) }) : ''}</span>`;
      $('.mgr', el).addEventListener('change', (e) => {
        panelManager[key] = e.target.value;
        st.renderHeader();
        st.loadMine();
      });
    };
    st.form = orderForm($('.form', el), { getProducts: () => st.products, stateKey: `ws-${key}` });
    st.refresh = async () => {
      st.products = await getJson('/api/products');
      st.seenAt = new Date().toISOString();
      $('.snapshot', el).innerHTML = `<table class="mini"><thead><tr><th>${t('common.sku')}</th><th class="num">${t('common.physical')}</th><th class="num">${t('common.reserved')}</th><th class="num">${t('managers.availableSeen')}</th></tr></thead><tbody>
        ${st.products.map((p) => `<tr><td class="mono">${esc(p.sku)}</td><td class="num">${p.physicalStock}</td><td class="num">${p.reservedQty}</td><td class="num"><b>${p.availableQty}</b></td></tr>`).join('')}</tbody></table>`;
      st.form.render();
      st.renderHeader();
    };
    st.loadMine = async () => {
      const mine = $('.mine', el);
      const [a, b] = await Promise.all([
        getJson(`/api/orders${qs({ manager: st.manager(), status: 'RESERVED', pageSize: 5 })}`),
        getJson(`/api/orders${qs({ manager: st.manager(), status: 'PARTIALLY_FULFILLED', pageSize: 5 })}`),
      ]);
      const list = [...a.items, ...b.items];
      mine.innerHTML = list.length
        ? `<ul class="feed">${list
            .map(
              (o) => `<li class="row space"><span>${orderLink(o.id)} ${badge('status', o.status)} <span class="muted small">${o.items.map((i) => `${i.remainingReservedQty}/${i.orderedQty}×${esc(i.sku)}`).join(', ')}</span></span>
              <span class="row nowrap"><button class="btn btn-ghost btn-sm" data-act="fulfil" data-id="${esc(o.id)}">${t('managers.fulfilAll')}</button>
              <button class="btn btn-ghost btn-sm danger" data-act="cancel" data-id="${esc(o.id)}">${t('order.cancel')}</button></span></li>`,
            )
            .join('')}</ul>`
        : emptyState(t('managers.noActive'));
    };
    $('.mine', el).addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      b.disabled = true;
      const id = b.dataset.id;
      let r;
      const c = new Command();
      if (b.dataset.act === 'cancel') r = await c.send('POST', `/api/orders/${id}/cancel`, { manager: st.manager() });
      else {
        const o = await getJson(`/api/orders/${id}`);
        const lines = o.items.filter((i) => i.remainingReservedQty > 0).map((i) => ({ sku: i.sku, quantity: i.remainingReservedQty }));
        r = await c.send('POST', `/api/orders/${id}/fulfill`, { manager: st.manager(), lines });
      }
      showResult($('.result-box', el), r);
      await refreshAll();
    });
    st.submit = async () => {
      const box = $('.result-box', el);
      let lines;
      try {
        lines = st.form.payloadLines();
      } catch (err) {
        showError(box, err.message);
        return null;
      }
      try {
        const r = await st.form.cmd.send('POST', '/api/orders', { manager: st.manager(), lines }, { lostResponse: $('.lost', el).checked });
        showResult(box, r);
        return r;
      } catch (err) {
        if (err instanceof NetworkError) {
          showLost(box, async () => {
            $('.lost', el).checked = false;
            await st.submit();
            refreshAll();
          });
        } else showError(box, err.message);
        return null;
      }
    };
    $('.submit', el).addEventListener('click', async () => {
      await st.submit();
      refreshAll();
    });
    panels[key] = st;
  }

  async function showOutcome() {
    const [products, check] = await Promise.all([getJson('/api/products'), getJson('/api/consistency')]);
    $('#outcome .body', root).innerHTML = `<table class="mini"><thead><tr><th>${t('common.sku')}</th><th class="num">${t('common.physical')}</th><th class="num">${t('common.reserved')}</th><th class="num">${t('common.available')}</th></tr></thead><tbody>
      ${products.map((p) => `<tr><td class="mono"><b>${esc(p.sku)}</b> <span class="muted">${esc(p.name)}</span></td><td class="num">${p.physicalStock}</td><td class="num">${p.reservedQty}</td><td class="num"><b>${p.availableQty}</b></td></tr>`).join('')}
      </tbody></table><p class="mt8 ${check.ok ? 'pos' : 'neg'}">${check.ok ? `${icon('shield')} ${t('managers.checkerOk')}` : check.violations.map((v) => esc(violationText(v))).join('<br>')}</p>`;
  }
  async function refreshAll({ snapshots = !$('#freeze', root).checked } = {}) {
    await Promise.all(Object.values(panels).map((p) => Promise.all([snapshots ? p.refresh() : null, p.loadMine()])));
    renderTeam(await getJson('/api/managers'));
    showOutcome();
  }

  $('#preset', root).addEventListener('click', async () => {
    await Promise.all(Object.values(panels).map((p) => p.refresh()));
    panels.A.form.setLines([{ sku: 'N1', quantity: 4 }, { sku: 'P1', quantity: 1 }]);
    panels.B.form.setLines([{ sku: 'N1', quantity: 3 }, { sku: 'F1', quantity: 1 }]);
  });
  $('#refresh', root).addEventListener('click', () => refreshAll({ snapshots: true }));
  $('#both', root).addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    const btn = e.currentTarget;
    try {
      // Both requests leave the browser in the same tick — neither waits for the other.
      await Promise.all([panels.A.submit(), panels.B.submit()]);
      await refreshAll();
    } finally {
      btn.disabled = false;
    }
  });
  await refreshAll({ snapshots: true });

  return { live: () => refreshAll() };
}
