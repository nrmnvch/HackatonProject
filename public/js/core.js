// Shared UI infrastructure: API client, idempotent commands, session,
// formatting, translated messages, small components.
import { t, has, locale } from './i18n.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

// ───────────────────────────── session ─────────────────────────────
// sessionStorage is per browser tab: every tab is an independent manager session.

function sessionValue(key, fallback) {
  try {
    let v = sessionStorage.getItem(key);
    if (!v) {
      v = typeof fallback === 'function' ? fallback() : fallback;
      sessionStorage.setItem(key, v);
    }
    return v;
  } catch {
    return typeof fallback === 'function' ? fallback() : fallback;
  }
}
export const session = {
  tabId: sessionValue('bt.tab', uuid),
  get manager() {
    return sessionValue('bt.manager', 'Manager X');
  },
  set manager(name) {
    try {
      sessionStorage.setItem('bt.manager', name);
    } catch {
      /* ignore */
    }
  },
};

// ───────────────────────────── API client ─────────────────────────────

export class NetworkError extends Error {}

export async function api(method, url, body, { key, lostResponse } = {}) {
  const headers = { 'Content-Type': 'application/json', 'X-Tab-Id': session.tabId };
  if (key) headers['Idempotency-Key'] = key;
  if (lostResponse) headers['X-Simulate-Lost-Response'] = '1';
  let res;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new NetworkError(t('errors.NETWORK'));
  }
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body: data, replayed: res.headers.get('Idempotent-Replayed') === 'true' };
}

export async function getJson(url) {
  const r = await api('GET', url);
  if (!r.ok) throw new Error(errorText(r.body));
  return r.body;
}

export const qs = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

/**
 * One idempotency key per logical action. The key is kept only when no
 * response arrived, so "Retry" re-sends the SAME request safely.
 */
export class Command {
  constructor() {
    this.key = null;
    this.lost = false;
  }
  async send(method, url, body, { lostResponse } = {}) {
    if (!this.key) this.key = uuid();
    try {
      const r = await api(method, url, body, { key: this.key, lostResponse });
      this.key = null;
      this.lost = false;
      return r;
    } catch (err) {
      if (err instanceof NetworkError) this.lost = true;
      throw err;
    }
  }
  reset() {
    this.key = null;
    this.lost = false;
  }
}

// ───────────────────────────── messages ─────────────────────────────

/** Translated text for an API error body (uses machine-readable codes, never raw server English). */
export function errorText(body = {}) {
  const d = body.details || {};
  if (body.error === 'FULFILLMENT_EXCEEDS_REMAINING' && d.problems) {
    return `${t('errors.FULFILLMENT_EXCEEDS_REMAINING')} ${d.problems.map((p) => t('order.problem', p)).join('; ')}`;
  }
  if (d.reason && has(`validation.${d.reason}`)) return t(`validation.${d.reason}`, { ...d, status: d.status ? t(`status.${d.status}`) : '' });
  if (body.error && has(`errors.${body.error}`)) return t(`errors.${body.error}`, d);
  return t('errors.UNKNOWN');
}

export function shortagesHtml(shortages = []) {
  return `<ul class="plain">${shortages.map((s) => `<li>${t('order.shortageLine', { sku: `<b>${esc(s.sku)}</b>`, requested: s.requested, available: s.available, shortage: `<b>${s.shortage}</b>` })}</li>`).join('')}</ul>`;
}

/** Result box content for any order command response. */
export function describeResult(r) {
  if (r.body?.error === 'INSUFFICIENT_STOCK') {
    return {
      kind: 'bad',
      html: `${t('result.rejected', { id: orderLink(r.body.order.id) })}${shortagesHtml(r.body.shortages)}${r.replayed ? `<p class="muted small">${t('result.replayedNote')}</p>` : ''}`,
    };
  }
  if (!r.ok) return { kind: 'bad', html: esc(errorText(r.body)) };
  const o = r.body.order;
  const key = { RESERVED: 'reserved', DRAFT: 'draftSaved', CANCELLED: 'cancelled', ALREADY_CANCELLED: 'alreadyCancelled', FULFILLED: 'fulfilled', PARTIALLY_FULFILLED: 'partiallyFulfilled' }[r.body.result] || 'saved';
  const released = r.body.released?.length ? ` ${t('result.released', { items: r.body.released.map((x) => `${x.quantity}×${esc(x.sku)}`).join(', ') })}` : '';
  return {
    kind: r.replayed ? 'info' : 'ok',
    html: `${t(`result.${key}`, { id: orderLink(o.id) })}${released}${r.replayed ? ` <b>${t('result.replayed')}</b>` : ''}`,
  };
}

/** Reference-checker violation → translated text (old runs may store plain strings). */
export function violationText(v) {
  if (typeof v === 'string') return v;
  const p = { ...(v.params || {}) };
  if (p.status) p.status = t(`status.${p.status}`);
  if (p.type) p.type = t(`movement.${p.type}`);
  return has(`violation.${v.rule}`) ? t(`violation.${v.rule}`, p) : v.message;
}

export const orderLink = (id) => `<a class="mono" href="#/orders/${encodeURIComponent(id)}">${esc(id)}</a>`;

const RESULT_ICON = { ok: 'check', bad: 'alert', warn: 'zap', info: 'retry' };
export function showResult(el, r) {
  const d = describeResult(r);
  el.className = `result ${d.kind}`;
  el.innerHTML = `${icon(RESULT_ICON[d.kind])}<div>${d.html}</div>`;
}
export function showError(el, message) {
  el.className = 'result bad';
  el.innerHTML = `${icon('alert')}<div>${esc(message)}</div>`;
}
export function showLost(el, onRetry) {
  el.className = 'result warn';
  el.innerHTML = `${icon('zap')}<div><b>${t('lost.title')}</b> ${t('lost.text')}
    <div class="row mt8"><button type="button" class="btn btn-sm retry">${icon('retry')}${t('lost.retry')}</button></div></div>`;
  $('.retry', el).addEventListener('click', onRetry);
}

// ───────────────────────────── formatting ─────────────────────────────

export const fmt = {
  num: (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString(locale())),
  kzt: (n) => `${Number(n).toLocaleString(locale())} ${t('common.kzt')}`,
  pct: (x) => (x === null || x === undefined ? '' : `${(x * 100).toLocaleString(locale(), { maximumFractionDigits: 1 })}%`),
  time: (iso) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''),
  dateTime: (iso) => (iso ? new Date(iso).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'medium' }) : ''),
  date: (iso) => (iso ? new Date(iso).toLocaleDateString(locale(), { dateStyle: 'medium' }) : ''),
  ms: (n) => `${Number(n).toLocaleString(locale(), { maximumFractionDigits: 1 })} ${t('common.ms')}`,
  signed: (n) => (n > 0 ? `<span class="pos">+${n}</span>` : n < 0 ? `<span class="neg">${n}</span>` : '<span class="muted">0</span>'),
};

// Status badges: [tone, icon] per value. Tones map to design tokens in styles.css
// (held = brass, the colour of reserved stock everywhere in the product).
const STATUS_META = {
  status: { DRAFT: ['muted', 'file'], RESERVED: ['held', 'lock'], PARTIALLY_FULFILLED: ['info', 'clock'], FULFILLED: ['ok', 'check'], CANCELLED: ['muted', 'x'], REJECTED: ['bad', 'alert'] },
  reservationStatus: { ACTIVE: ['held', 'lock'], CONSUMED: ['ok', 'check'], RELEASED: ['muted', 'retry'] },
  stockState: { OK: ['ok', 'check'], LOW_STOCK: ['warn', 'alert'], OUT_OF_STOCK: ['bad', 'x'] },
  severity: { CRITICAL: ['bad', 'alert'], WARNING: ['warn', 'alert'], INFO: ['info', 'bell'] },
  alertStatus: { OPEN: ['bad', 'bell'], ACKNOWLEDGED: ['warn', 'check'], RESOLVED: ['ok', 'check'] },
  movement: { SEED: ['muted', 'box'], RESERVE: ['held', 'lock'], RELEASE: ['accent', 'retry'], FULFILL: ['ok', 'send'], ADJUST: ['muted', 'settings'] },
  outcome: { SUCCESS: ['ok', 'check'], REJECTED: ['bad', 'x'], NOOP: ['muted', 'retry'] },
};
export const status = (tone, label, iconName, extra = '') => `<span class="badge tone-${tone}${extra ? ` ${extra}` : ''}">${icon(iconName)}<span>${esc(label)}</span></span>`;

/** badge('status', 'RESERVED') → translated status text with its icon. */
export function badge(group, value) {
  if (!value) return '';
  const [tone, ic] = STATUS_META[group]?.[value] ?? ['muted', 'check'];
  return status(tone, t(`${group}.${value}`), ic, `b-${value}`);
}

/** Metadata run separated by spacing, never by middle dots. */
export const meta = (...parts) => `<span class="meta">${parts.filter((p) => p !== '' && p !== null && p !== undefined && p !== false).map((p) => `<span>${p}</span>`).join('')}</span>`;

// ───────────────────────────── components ─────────────────────────────

export function toast(message, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.setAttribute('role', 'status');
  el.innerHTML = message;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 5500);
}

export function confirmDialog({ title, text, ok, danger = true, extraHtml = '' }) {
  const dlg = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-extra').innerHTML = extraHtml;
  $('#confirm-ok').textContent = ok;
  $('#confirm-ok').className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  $('#confirm-cancel').textContent = t('common.cancel');
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) =>
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? $('#confirm-extra') : null), { once: true }),
  );
}

/** Fills the page header's action slot (right of the title) and returns it. */
export function setActions(html) {
  const el = $('#page-actions');
  el.innerHTML = html;
  return el;
}

/** Segmented filter: [{ href, label, count, active, tone }] rendered as one row of tabs. */
export const segmented = (items, label) =>
  `<nav class="segmented" aria-label="${esc(label)}">${items
    .map((i) => `<a href="${i.href}" class="${i.active ? 'on' : ''}"${i.active ? ' aria-current="true"' : ''}>${i.tone ? `<i class="dot tone-${i.tone}"></i>` : ''}<span>${esc(i.label)}</span>${i.count !== undefined ? `<b>${i.count}</b>` : ''}</a>`)
    .join('')}</nav>`;

export const emptyState = (text, iconName = 'inbox', action = '') => `<div class="empty">${icon(iconName)}<p>${esc(text)}</p>${action}</div>`;
export const loadingState = () => `<div class="empty">${icon('spinner', 'spin')}<p>${t('common.loading')}</p></div>`;

/** Pagination control. */
export function pager({ page, pageSize, total }, onPage) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const wrap = document.createElement('div');
  wrap.className = 'pager';
  wrap.innerHTML = `<span class="muted">${t('common.pageInfo', { page, pages, total })}</span>
    <div class="row"><button class="btn btn-ghost btn-sm" data-p="${page - 1}" ${page <= 1 ? 'disabled' : ''}>${icon('chevronLeft')}${t('common.prev')}</button>
    <button class="btn btn-ghost btn-sm" data-p="${page + 1}" ${page >= pages ? 'disabled' : ''}>${t('common.next')}${icon('chevronRight')}</button></div>`;
  wrap.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-p]');
    if (b && !b.disabled) onPage(Number(b.dataset.p));
  });
  return wrap;
}

export function stockBar(p, max) {
  const w = max ? Math.max(4, (p.physicalStock / max) * 100) : 0;
  return `<div class="stockbar" style="width:${w}%" title="${esc(t('inventory.barTitle', { reserved: p.reservedQty, available: p.availableQty }))}">
    <span class="seg-res" style="flex:${p.reservedQty}"></span><span class="seg-av" style="flex:${p.availableQty}"></span></div>`;
}

// Minimal, consistent stroke icons (24×24).
const ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.6 12.4a2 2 0 002 1.6h8.8a2 2 0 002-1.6L22 7H6"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>',
  bell: '<path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 01-3.4 0"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 21v-1a6 6 0 0114 0v1"/><path d="M16 4a4 4 0 010 8M22 21v-1a6 6 0 00-4-5.7"/>',
  flask: '<path d="M9 3h6M10 3v6L4 19a2 2 0 001.8 3h12.4a2 2 0 001.8-3L14 9V3"/><path d="M7 15h10"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>',
  file: '<path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a8 8 0 0116 0v1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  retry: '<path d="M3 12a9 9 0 0115.5-6.3L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 01-15.5 6.3L3 16"/><path d="M3 21v-5h5"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/>',
  printer: '<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/>',
  play: '<path d="M6 4l14 8-14 8z"/>',
  zap: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 01-2 2H4a2 2 0 01-2-2v-6z"/>',
  spinner: '<path d="M12 3a9 9 0 109 9"/>',
  chevronLeft: '<path d="M15 18l-6-6 6-6"/>',
  chevronRight: '<path d="M9 18l6-6-6-6"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  alert: '<path d="M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  reset: '<path d="M3 12a9 9 0 109-9 9.7 9.7 0 00-6.7 2.8L3 8"/><path d="M3 3v5h5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  filter: '<path d="M3 5h18M6 12h12M10 19h4"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 00-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  send: '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/>',
  wifi: '<path d="M5 12.5a10 10 0 0114 0"/><path d="M8.5 16a5 5 0 017 0"/><path d="M12 19.5h.01"/><path d="M2 9a14.5 14.5 0 0120 0"/>',
  wifiOff: '<path d="M3 3l18 18"/><path d="M8.5 16a5 5 0 017 0"/><path d="M12 19.5h.01"/><path d="M5 12.5a10 10 0 015.2-2.8"/><path d="M2 9a14.5 14.5 0 014.4-2.9"/>',
};
export const icon = (name, cls = '') =>
  `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
