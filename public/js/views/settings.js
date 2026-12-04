import { $, esc, getJson, api, toast, errorText, confirmDialog, icon, session, violationText } from '../core.js';
import { t, setLang, getLang, LANGUAGES } from '../i18n.js';

export async function render(root) {
  const [meta, check] = await Promise.all([getJson('/api/meta'), getJson('/api/consistency')]);
  root.innerHTML = `
    <section class="card">
      <div class="card-head"><div><h2>${icon('globe')} ${t('settings.language')}</h2><p>${t('settings.languageHelp')}</p></div></div>
      <div class="lang-cards" role="group" aria-label="${esc(t('settings.language'))}">${Object.entries(LANGUAGES).map(([code, l]) => `<button aria-pressed="${code === getLang()}" data-lang="${code}" type="button"><b>${esc(l.name)}</b><span>${l.label}</span></button>`).join('')}</div>
    </section>
    <div class="grid cols-2 section">
      <section class="card"><h2>${icon('user')} ${t('settings.session')}</h2>
        <p class="muted small">${t('settings.sessionHelp', { manager: esc(session.manager) })}</p>
        <a class="btn btn-ghost" href="#/managers">${icon('users')}${t('nav.managers')}</a>
      </section>
      <section class="card"><h2>${icon('shield')} ${t('settings.integrity')}</h2>
        <p class="${check.ok ? 'pos' : 'neg'}">${check.ok ? t('settings.integrityOk') : t('app.inconsistent', { n: check.violations.length })}</p>
        ${check.ok ? '' : `<ul class="plain small neg">${check.violations.map((v) => `<li>${esc(violationText(v))}</li>`).join('')}</ul>`}
        <table class="mini"><thead><tr><th>${t('common.sku')}</th><th class="num">${t('common.physical')}</th><th class="num">${t('settings.trueReserved')}</th><th class="num">${t('common.reserved')}</th><th class="num">${t('lab.oversold')}</th></tr></thead><tbody>
        ${Object.entries(check.perSku).map(([sku, s]) => `<tr><td class="mono">${esc(sku)}</td><td class="num">${s.physical}</td><td class="num">${s.trueReserved}</td><td class="num">${s.reservedCounter}</td><td class="num">${s.oversold}</td></tr>`).join('')}</tbody></table>
        <p class="muted small mt8">${t('settings.schema', { v: meta.schemaVersion })}</p>
      </section>
      <section class="card"><h2>${icon('box')} ${t('settings.seed')}</h2>
        <p class="muted small">${t('settings.seedHelp')}</p>
        <table class="mini"><thead><tr><th>${t('common.sku')}</th><th>${t('common.product')}</th><th class="num">${t('common.physical')}</th><th class="num">${t('common.unitPrice')}</th><th class="num">${t('inventory.threshold')}</th></tr></thead><tbody>
        ${meta.seed.products.map((p) => `<tr><td class="mono">${esc(p.sku)}</td><td>${esc(p.name)}</td><td class="num">${p.physicalStock}</td><td class="num">${p.priceKzt}</td><td class="num">${p.lowStockThreshold ?? 1}</td></tr>`).join('')}</tbody></table>
      </section>
    </div>
    <section class="card danger-zone section"><h2>${icon('alert')} ${t('settings.danger')}</h2>
      <p>${t('settings.dangerText')}</p>
      <p class="muted small">${t('settings.dangerHint')}</p>
      <button class="btn btn-danger" id="wipe" type="button">${t('settings.wipe')}</button>
    </section>`;

  root.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => setLang(b.dataset.lang)));
  $('#wipe', root).addEventListener('click', async () => {
    const word = t('settings.confirmWord');
    const box = await confirmDialog({
      title: t('settings.wipeTitle'),
      text: t('settings.wipeText'),
      ok: t('settings.wipe'),
      extraHtml: `<label class="block">${t('settings.typeToConfirm', { word: `<b>${esc(word)}</b>` })}<input type="text" id="wipe-word" autocomplete="off"></label>`,
    });
    if (!box) return;
    if ($('#wipe-word', box).value.trim() !== word) return toast(t('settings.wipeMismatch'), 'bad');
    const r = await api('POST', '/api/admin/reset', { confirm: true });
    if (!r.ok) toast(esc(errorText(r.body)), 'bad');
    render(root);
  });
}
