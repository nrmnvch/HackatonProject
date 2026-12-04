// Printable comparative report (HTML) — the browser's "Save as PDF" turns it
// into a PDF with correct Cyrillic/Kazakh glyphs, without a PDF dependency.
import { t, describe } from '../util/i18n.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const inv = (rows) => (rows || []).map((i) => `${esc(i.sku)} ${i.physical}/${i.reserved}/${i.available}`).join('<br>');
const req = (lang, steps) => (steps || []).map((s) => esc(describe.steps(lang, [s]))).join('<br>');

export function renderPrintableReport({ batch, summary, runs }, lang) {
  const L = (k, p) => esc(t(lang, k, p));
  const date = (iso) => new Date(iso).toLocaleString(lang === 'kz' ? 'kk-KZ' : lang === 'ru' ? 'ru-RU' : 'en-GB');
  return `<!DOCTYPE html><html lang="${lang === 'kz' ? 'kk' : lang}"><head><meta charset="utf-8">
<title>${L('reports.printTitle', { id: batch.id })}</title>
<style>
 /* Hallmark · restyle · theme: cobalt · print report */
 :root{--color-paper:oklch(98.6% 0.005 250);--color-paper-2:oklch(96.2% 0.008 252);--color-ink:oklch(21% 0.028 262);--color-muted:oklch(50% 0.018 258);--color-rule:oklch(90% 0.009 252);--color-rule-2:oklch(83% 0.012 252);--color-accent:oklch(52% 0.19 258);--color-ok:oklch(52% 0.12 155);--color-bad:oklch(52% 0.19 27);--font-body:'IBM Plex Sans',system-ui,sans-serif}
 body{font:400 12px/1.5 var(--font-body);color:var(--color-ink);background:var(--color-paper);margin:24px}
 h1{font-size:20px;font-weight:600;letter-spacing:-0.02em;margin:0 0 4px} h2{font-size:14px;font-weight:600;margin:20px 0 8px}
 table{border-collapse:collapse;width:100%;margin-bottom:12px} th,td{border-bottom:1px solid var(--color-rule);padding:5px 6px;text-align:left;vertical-align:top}
 th{font-weight:500;color:var(--color-muted);border-bottom-color:var(--color-rule-2)} .ok{color:var(--color-ok);font-weight:600} .bad{color:var(--color-bad);font-weight:600} .muted{color:var(--color-muted)}
 .bar{display:flex;gap:8px;margin-bottom:12px} button{font:500 13px var(--font-body);padding:8px 14px;border:1px solid var(--color-rule-2);border-radius:6px;background:var(--color-paper);color:var(--color-ink);cursor:pointer}
 button:focus-visible{outline:2px solid var(--color-accent);outline-offset:2px}
 @media print{.bar{display:none} body{margin:0} tr{page-break-inside:avoid}}
</style>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&display=swap"></head><body>
<div class="bar"><button type="button" onclick="window.print()">${L('reports.savePdf')}</button></div>
<h1>${L('reports.printTitle', { id: batch.id })}</h1>
<p class="muted">${L('reports.generated')}: ${esc(date(batch.finishedAt))}. ${L('lab.pause')}: ${batch.pauseMs} ms. ${L('reports.duration')}: ${(batch.durationMs / 1000).toFixed(1)} s.
${L('lab.initialStock')}: ${Object.entries(batch.initialStock || {}).map(([s, q]) => `${esc(s)}=${q}`).join(', ')}</p>
<h2>${L('reports.comparative')}</h2>
<table><thead><tr><th>${L('lab.mode')}</th><th>${L('reports.totalRuns')}</th><th>${L('reports.correctRuns')}</th><th>${L('reports.failedRuns')}</th><th>${L('reports.correctness')}</th><th>${L('reports.oversellingIncidents')}</th><th>${L('lab.oversold')}</th><th>${L('reports.duplicateIncidents')}</th><th>${L('lab.duplicates')}</th></tr></thead><tbody>
${Object.entries(summary)
  .map(
    ([m, s]) =>
      `<tr><td><b>${L(`lab.modes.${m}.title`)}</b></td><td>${s.total}</td><td class="${s.correct === s.total ? 'ok' : 'bad'}">${s.correct}</td><td>${s.failed}</td><td>${s.correctnessPct ?? '—'}%</td><td>${s.oversellingIncidents}</td><td>${s.oversoldUnits}</td><td>${s.duplicateIncidents}</td><td>${s.duplicateModifications}</td></tr>`,
  )
  .join('')}
</tbody></table>
<h2>${L('reports.allRuns')}</h2>
<table><thead><tr><th>#</th><th>${L('lab.scenario')}</th><th>${L('lab.mode')}</th><th>${L('lab.schedule')}</th><th>${L('lab.xRequest')}</th><th>${L('lab.yRequest')}</th><th>${L('lab.expected')}</th><th>${L('lab.actual')}</th><th>${L('lab.initialInventory')}</th><th>${L('lab.finalInventory')}</th><th>${L('lab.oversold')}</th><th>${L('lab.duplicates')}</th><th>${L('reports.duration')}</th><th>${L('lab.correct')}</th></tr></thead><tbody>
${runs
  .map(
    (r) =>
      `<tr><td>${r.id}</td><td>${esc(r.scenarioId)} — ${L(`lab.scenarios.${r.scenarioId}.name`)}</td><td>${esc(r.mode)}</td><td>${L(`lab.schedules.${r.schedule}`)}</td><td>${req(lang, r.xRequest)}</td><td>${req(lang, r.yRequest)}</td>
      <td>${r.expectedOutcomes.map((e) => esc(`${describe.outcomes(lang, e.outcomes)} ⇒ ${describe.stock(lang, e.stock)}`)).join('<br><i>— ' + L('lab.or') + ' —</i><br>')}</td><td>${esc(`${describe.outcomes(lang, r.actualOutcomes)} ⇒ ${describe.stock(lang, Object.fromEntries(r.finalInventory.map((i) => [i.sku, i])))}`)}</td><td>${inv(r.initialInventory)}</td><td>${inv(r.finalInventory)}</td>
      <td>${r.oversoldUnits}</td><td>${r.duplicateModifications}</td><td>${r.durationMs} ms</td><td class="${r.correct ? 'ok' : 'bad'}">${r.correct ? L('lab.correctYes') : L('lab.correctNo')}</td></tr>`,
  )
  .join('')}
</tbody></table>
<p class="muted">${L('reports.legend')}</p>
</body></html>`;
}
