// App shell: navigation, header (language, acting manager, live status), router
// and live updates from other manager sessions (Server-Sent Events).
import { initI18n, setLang, t, has, onLangChange, LANGUAGES, getLang, applyStatic } from './i18n.js';
import { $, $$, esc, icon, session, getJson, toast, loadingState, orderLink } from './core.js';
import * as dashboard from './views/dashboard.js';
import * as inventory from './views/inventory.js';
import * as orders from './views/orders.js';
import * as order from './views/order.js';
import * as reservations from './views/reservations.js';
import * as alerts from './views/alerts.js';
import * as managers from './views/managers.js';
import * as lab from './views/lab.js';
import * as analytics from './views/analytics.js';
import * as audit from './views/audit.js';
import * as reports from './views/reports.js';
import * as settings from './views/settings.js';

const ROUTES = [
  { id: 'dashboard', icon: 'dashboard', view: dashboard },
  { id: 'inventory', icon: 'box', view: inventory },
  { id: 'orders', icon: 'cart', view: orders },
  { id: 'reservations', icon: 'lock', view: reservations },
  { id: 'alerts', icon: 'bell', view: alerts },
  { id: 'managers', icon: 'users', view: managers },
  { id: 'lab', icon: 'flask', view: lab },
  { id: 'analytics', icon: 'chart', view: analytics },
  { id: 'audit', icon: 'list', view: audit },
  { id: 'reports', icon: 'file', view: reports },
  { id: 'settings', icon: 'settings', view: settings },
];

let controller = null;
let renderSeq = 0;

// Visual grouping of the sidebar (a heading appears before the first route of each group).
const NAV_GROUPS = {
  dashboard: () => t('nav.groupOperations'),
  managers: () => t('nav.groupConcurrency'),
  analytics: () => t('nav.groupInsights'),
  settings: null,
};

function renderNav() {
  $('#nav').innerHTML = ROUTES.map((r) => {
    const g = NAV_GROUPS[r.id];
    const head = g ? `<div class="nav-group" aria-hidden="true">${esc(g())}</div>` : g === null ? '<div class="nav-sep" aria-hidden="true"></div>' : '';
    return `${head}<a href="#/${r.id}" data-route="${r.id}">${icon(r.icon)}<span data-i18n="nav.${r.id}">${esc(t(`nav.${r.id}`))}</span>${r.id === 'alerts' ? '<em class="nav-count" id="alert-count" hidden></em>' : ''}</a>`;
  }).join('');
  $('#menu-btn').innerHTML = icon('menu');
  $('#manager-help').innerHTML = icon('info');
}

function renderLangSwitch() {
  $('#lang-switch').innerHTML = Object.entries(LANGUAGES)
    .map(([code, l]) => `<button type="button" data-lang="${code}" aria-pressed="${code === getLang()}" title="${esc(l.name)}">${l.label}</button>`)
    .join('');
}

export async function refreshManagers() {
  const list = await getJson('/api/managers').catch(() => []);
  const names = list.map((m) => m.name);
  if (!names.includes(session.manager)) names.unshift(session.manager);
  $('#manager-select').innerHTML = names.map((n) => `<option ${n === session.manager ? 'selected' : ''}>${esc(n)}</option>`).join('');
}

async function refreshStatus() {
  try {
    const [check, a] = await Promise.all([getJson('/api/consistency'), getJson('/api/alerts?status=OPEN&pageSize=1')]);
    const el = $('#consistency');
    el.className = `consistency ${check.ok ? 'ok' : 'bad'}`;
    el.innerHTML = `${icon('shield')}<span>${check.ok ? t('app.consistent') : t('app.inconsistent', { n: check.violations.length })}</span>`;
    const c = $('#alert-count');
    if (c) {
      c.hidden = a.total === 0;
      c.textContent = a.total;
    }
  } catch {
    /* offline indicator handles this */
  }
}

async function route() {
  const seq = ++renderSeq;
  const [pathPart, query = ''] = (location.hash.slice(2) || 'dashboard').split('?');
  const [name, rawId] = pathPart.split('/');
  const params = new URLSearchParams(query);
  const id = rawId ? decodeURIComponent(rawId) : undefined;
  const def = name === 'orders' && id ? { id: 'orders', view: order } : ROUTES.find((r) => r.id === name);
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === (def?.id ?? '')));
  $('#sidebar').classList.remove('open');
  const root = $('#view');
  $('#page-title').textContent = def ? (def.view === order ? t('order.title', { id: id ?? '' }) : t(`nav.${def.id}`)) : t('errors.NOT_FOUND');
  // One sentence under every page title says what the page is for.
  const purpose = def && def.view !== order && has(`page.${def.id}`) ? t(`page.${def.id}`) : '';
  $('#page-purpose').textContent = purpose;
  $('#page-purpose').hidden = !purpose;
  $('#page-actions').innerHTML = '';
  applyStatic();
  if (!def) {
    root.innerHTML = `<div class="card">${t('errors.PAGE_NOT_FOUND')}</div>`;
    return;
  }
  if (!root.dataset.route || root.dataset.route !== location.hash) root.innerHTML = loadingState();
  root.dataset.route = location.hash;
  try {
    const ctrl = await def.view.render(root, { params, id, navigate: (h) => (location.hash = h), refreshManagers });
    if (seq === renderSeq) controller = ctrl || null;
  } catch (err) {
    if (seq === renderSeq) root.innerHTML = `<div class="card"><h2>${t('errors.PAGE_LOAD')}</h2><p class="muted">${esc(err.message)}</p></div>`;
  }
  refreshStatus();
}

// ───────────────────────────── live updates ─────────────────────────────
let liveTimer = null;
function connectLive() {
  const setLive = (on) => {
    $('#live').classList.toggle('on', on);
    $('#live').innerHTML = `${icon(on ? 'wifi' : 'wifiOff')}<span id="live-text">${on ? t('app.live') : t('app.offline')}</span>`;
  };
  setLive(false);
  const es = new EventSource('/api/stream');
  es.addEventListener('hello', () => setLive(true));
  es.onerror = () => setLive(false);
  es.addEventListener('change', (e) => {
    const evt = JSON.parse(e.data);
    if (evt.tabId !== session.tabId && evt.kind) {
      toast(`${icon('zap')} ${t(`live.${evt.kind}`, { manager: esc(evt.manager || t('common.someone')), order: evt.orderId ? orderLink(evt.orderId) : '' })}`, 'info');
    }
    if (evt.kind === 'MANAGER_CREATED') refreshManagers();
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      if (controller?.live) controller.live(evt);
      else if (!controller?.keepOnLive) route();
      refreshStatus();
    }, 200);
  });
  es.addEventListener('lab-progress', (e) => controller?.labProgress?.(JSON.parse(e.data)));
  window.addEventListener('beforeunload', () => es.close());
}

// ─────────────────────────────── boot ───────────────────────────────
async function boot() {
  await initI18n();
  renderNav();
  renderLangSwitch();
  applyStatic();
  $('#lang-switch').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-lang]');
    if (b) setLang(b.dataset.lang);
  });
  onLangChange(() => {
    renderNav();
    renderLangSwitch();
    applyStatic();
    const lt = $('#live-text');
    if (lt) lt.textContent = $('#live').classList.contains('on') ? t('app.live') : t('app.offline');
    route();
  });
  $('#manager-select').addEventListener('change', (e) => {
    session.manager = e.target.value;
    route();
  });
  $('#menu-btn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
  window.addEventListener('hashchange', () => {
    route();
    $('#view').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  });
  await refreshManagers();
  connectLive();
  route();
}
boot();
