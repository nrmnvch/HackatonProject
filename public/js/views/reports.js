import { $, $$, esc, fmt, getJson, qs, emptyState, pager, icon, meta, status, setActions, segmented } from '../core.js';
import { t, getLang } from '../i18n.js';
import { runDetail } from './lab.js';

// Reports: summary first, a compact run table second, every technical detail
// one click away (expandable row). Exports always contain the full record.

function differences(runs, summary) {
  return Object.entries(summary)
    .map(([m, s]) => {
      const failed = runs.filter((r) => r.mode === m && !r.correct);
      const byScenario = {};
      for (const r of failed) (byScenario[r.scenarioId] ??= []).push(t(`lab.schedules.${r.schedule}`));
      const where = Object.entries(byScenario)
        .map(([sc, scheds]) => `${sc} (${scheds.length === 3 ? t('reports.allSchedules') : scheds.join(', ')})`)
        .join('; ');
      return `<li><b>${t(`lab.modes.${m}.title`)}</b><br>${t('reports.diffLine', { pct: s.correctnessPct, correct: s.correct, total: s.total, oi: s.oversellingIncidents, di: s.duplicateIncidents })}
        ${failed.length ? `<br><span class="muted small">${t('reports.failedIn', { where: esc(where) })}</span>` : `<br><span class="pos small">${t('reports.noFailures')}</span>`}</li>`;
    })
    .join('');
}

const modeTone = (s) => (s.correct === s.total && !s.oversoldUnits && !s.duplicateModifications ? 'var(--ok)' : s.correctnessPct >= 50 ? 'var(--warn)' : 'var(--bad)');

export async function render(root, { params, navigate }) {
  const page = Number(params.get('page')) || 1;
  const list = await getJson(`/api/reports/batches${qs({ page, pageSize: 10 })}`);
  const selectedId = Number(params.get('batch')) || list.items.find((b) => b.kind === 'COMPARATIVE')?.id || list.items[0]?.id;
  setActions(`<a class="btn btn-ghost" href="#/lab">${icon('flask')}${t('reports.runNew')}</a>`);

  if (!selectedId) {
    root.innerHTML = `<section class="card">${emptyState(t('reports.none'), 'file', `<a class="btn btn-primary btn-sm" href="#/lab">${icon('flask')}${t('reports.runNew')}</a>`)}</section>`;
    return;
  }
  const label = (b) => `#${b.id} ${t(`reports.kinds.${b.kind}`)}${b.kind === 'SINGLE' && b.firstRun ? ` ${b.firstRun.scenarioId} ${b.firstRun.mode}` : ''}, ${fmt.dateTime(b.finishedAt)}`;
  const inList = list.items.some((b) => b.id === selectedId);

  const { batch, summary, runs } = await getJson(`/api/reports/batches/${selectedId}`);
  const lang = getLang();
  const modes = Object.keys(summary);
  const scenarios = [...new Set(runs.map((r) => r.scenarioId))].sort();
  const correct = runs.filter((r) => r.correct).length;
  const oversold = runs.reduce((s, r) => s + r.oversoldUnits, 0);
  const dups = runs.reduce((s, r) => s + r.duplicateModifications, 0);
  const f = { mode: params.get('mode') || '', scenario: params.get('scenario') || '', result: params.get('result') || '' };
  const link = (patch) => `#/reports${qs({ page, batch: selectedId, ...f, ...patch })}`;

  root.innerHTML = `
    <section class="card">
      <div class="report-bar">
        <label class="field"><span>${t('reports.selectExperiment')}</span><select id="pick">
          ${inList ? '' : `<option value="${batch.id}" selected>${esc(label({ ...batch, firstRun: runs[0] }))}</option>`}
          ${list.items.map((b) => `<option value="${b.id}" ${b.id === selectedId ? 'selected' : ''}>${esc(label(b))}</option>`).join('')}</select></label>
        <div class="row">
          <a class="btn btn-ghost" href="/api/reports/batches/${batch.id}/runs.csv?lang=${lang}" download>${icon('download')}${t('common.exportCsv')}</a>
          <a class="btn btn-ghost" href="/api/reports/batches/${batch.id}/print?lang=${lang}" target="_blank" rel="noopener">${icon('printer')}${t('reports.pdf')}</a>
        </div>
      </div>
      <p class="muted small mt8">${meta(`${t('reports.generated')}: ${fmt.dateTime(batch.finishedAt)}`, `${t('reports.duration')}: ${fmt.ms(batch.durationMs)}`, `${t('lab.pause')}: ${batch.pauseMs} ${t('common.ms')}`, batch.startedBy ? esc(batch.startedBy) : '')}</p>
      <details class="more" id="history"><summary>${t('reports.allExperiments', { n: list.total })}</summary><div class="more-body">
        <div class="table-wrap flat"><table><thead><tr><th>${t('reports.experimentId')}</th><th>${t('reports.kind')}</th><th>${t('reports.date')}</th><th class="num">${t('reports.totalRuns')}</th>
          <th class="num">${t('reports.correctRuns')}</th><th class="num">${t('reports.duration')}</th><th class="num">${t('lab.pause')}</th><th>${t('lab.initialStock')}</th></tr></thead><tbody>
          ${list.items
            .map(
              (b) => `<tr class="clickable ${b.id === selectedId ? 'selected' : ''}" data-id="${b.id}"><td class="mono">#${b.id}</td><td>${t(`reports.kinds.${b.kind}`)}${b.kind === 'SINGLE' && b.firstRun ? ` <span class="muted small">${meta(b.firstRun.scenarioId, b.firstRun.mode, t(`lab.schedules.${b.firstRun.schedule}`))}</span>` : ''}</td>
              <td class="small">${fmt.dateTime(b.finishedAt)}</td><td class="num">${b.totalRuns}</td><td class="num">${b.correctRuns}</td><td class="num">${fmt.ms(b.durationMs)}</td><td class="num">${b.pauseMs}</td>
              <td class="small mono">${Object.entries(b.initialStock || {}).map(([s, q]) => `${esc(s)}=${q}`).join(' ')}</td></tr>`,
            )
            .join('')}</tbody></table></div><div id="history-pager"></div></div></details>
    </section>

    <section class="section">
      <h2 class="section-heading">${t('reports.printTitle', { id: batch.id })}</h2>
      <div class="card"><div class="kpis">
        <div class="kpi"><span>${t('reports.totalRuns')}</span><b>${runs.length}</b></div>
        <div class="kpi good"><span>${t('reports.correctRuns')}</span><b>${correct}</b><small>${runs.length ? Math.round((correct / runs.length) * 1000) / 10 : 0}%</small></div>
        <div class="kpi ${runs.length - correct ? 'bad' : ''}"><span>${t('lab.correctNo')}</span><b>${runs.length - correct}</b></div>
        <div class="kpi ${oversold ? 'bad' : ''}"><span>${t('lab.oversold')}</span><b>${oversold}</b></div>
        <div class="kpi ${dups ? 'bad' : ''}"><span>${t('lab.duplicates')}</span><b>${dups}</b></div>
      </div></div>

      <div class="card mt16">
        <div class="card-head"><div><h2>${t('reports.modesTitle')}</h2><p>${t('reports.modesSub')}</p></div></div>
        <div class="modes">${modes
          .map((m) => {
            const s = summary[m];
            const safe = s.correct === s.total && !s.oversoldUnits && !s.duplicateModifications;
            return `<div class="mode-row ${safe ? 'safe' : ''}">
              <div class="name"><b>${t(`lab.modes.${m}.title`)}</b><span>${t('reports.correctOf', { c: s.correct, n: s.total })}</span></div>
              <div class="meter" style="--tone:${modeTone(s)}"><div class="meter-track"><i style="width:${s.correctnessPct}%"></i></div><b>${s.correctnessPct}%</b></div>
              <div>${safe ? status('ok', t('reports.safe'), 'shield') : status('bad', t('reports.unsafe'), 'alert')}</div>
              <div class="facts-line">${t('reports.modeLine', { oi: s.oversellingIncidents, ou: s.oversoldUnits, di: s.duplicateIncidents, du: s.duplicateModifications })}</div>
            </div>`;
          })
          .join('')}</div>
        <details class="more"><summary>${t('reports.fullNumbers')}</summary><div class="more-body">
          <div class="table-wrap flat"><table class="dense summary-table"><thead><tr><th>${t('lab.mode')}</th><th class="num">${t('reports.totalRuns')}</th><th class="num">${t('reports.correctRuns')}</th><th class="num">${t('reports.failedRuns')}</th><th class="num">${t('reports.correctness')}</th>
            <th class="num">${t('reports.oversellingIncidents')}</th><th class="num">${t('reports.oversoldShort')}</th><th class="num">${t('reports.duplicateIncidents')}</th><th class="num">${t('reports.duplicatesShort')}</th></tr></thead><tbody>
            ${modes.map((m) => { const s = summary[m]; return `<tr><td><b>${t(`lab.modes.${m}.title`)}</b></td><td class="num">${s.total}</td><td class="num">${s.correct}</td><td class="num">${s.failed}</td><td class="num">${s.correctnessPct}%</td><td class="num">${s.oversellingIncidents}</td><td class="num">${s.oversoldUnits}</td><td class="num">${s.duplicateIncidents}</td><td class="num">${s.duplicateModifications}</td></tr>`; }).join('')}
          </tbody></table></div>
          <h3 class="mt16">${t('reports.differences')}</h3><ul class="plain">${differences(runs, summary)}</ul>
        </div></details>
      </div>
    </section>

    <section class="section">
      <h2 class="section-heading">${t('reports.runsTitle')}</h2>
      <div class="card">
        <div class="filters-row">
          ${modes.length > 1 ? segmented([{ href: link({ mode: '' }), label: t('reports.allModes'), active: !f.mode }, ...modes.map((m) => ({ href: link({ mode: m }), label: t(`lab.modes.${m}.short`), active: f.mode === m }))], t('reports.filterMode')) : ''}
          ${segmented(
            [
              { href: link({ result: '' }), label: t('reports.anyResult'), active: !f.result },
              { href: link({ result: 'ok' }), label: t('lab.correctYes'), active: f.result === 'ok', tone: 'ok' },
              { href: link({ result: 'bad' }), label: t('lab.correctNo'), active: f.result === 'bad', tone: 'bad' },
            ],
            t('reports.filterResult'),
          )}
          ${scenarios.length > 1 ? `<label class="field"><span class="sr-only">${t('reports.filterScenario')}</span><select id="scenario" aria-label="${esc(t('reports.filterScenario'))}"><option value="">${t('reports.allScenarios')}</option>${scenarios.map((s) => `<option value="${s}" ${s === f.scenario ? 'selected' : ''}>${s} ${esc(t(`lab.scenarios.${s}.name`))}</option>`).join('')}</select></label>` : ''}
          <span class="count" id="count"></span>
        </div>
        <div id="runs-list"></div>
      </div>
      <details class="more"><summary>${t('reports.howToRead')}</summary><div class="more-body"><p class="muted small">${t('reports.legend')} ${t('reports.clickRun')}</p></div></details>
    </section>`;

  const shown = runs.filter((r) => (!f.mode || r.mode === f.mode) && (!f.scenario || r.scenarioId === f.scenario) && (!f.result || (f.result === 'ok') === Boolean(r.correct)));
  $('#count', root).textContent = t('reports.showing', { n: shown.length, total: runs.length });
  const cols = [t('reports.colRun'), t('lab.scenario'), t('lab.mode'), t('lab.schedule'), t('reports.colResult'), t('reports.oversoldShort'), t('reports.duplicatesShort'), t('reports.duration')];
  $('#runs-list', root).innerHTML = shown.length
    ? `<div class="table-wrap flat"><table class="runs"><colgroup><col class="w-id"><col><col class="w-mode"><col><col class="w-res"><col class="w-n"><col class="w-n"><col class="w-dur"></colgroup>
        <thead><tr><th>${cols[0]}</th><th>${cols[1]}</th><th>${cols[2]}</th><th>${cols[3]}</th><th>${cols[4]}</th><th class="num">${cols[5]}</th><th class="num">${cols[6]}</th><th class="num">${cols[7]}</th></tr></thead>
        <tbody>${shown
          .map(
            (r) => `<tr class="run" data-run="${r.id}" tabindex="0" aria-expanded="false">
            <td class="mono run-id" data-label="${esc(cols[0])}">${icon('chevronRight', 'chev')}#${r.id}</td>
            <td data-label="${esc(cols[1])}"><b>${r.scenarioId}</b> ${t(`lab.scenarios.${r.scenarioId}.name`)}</td>
            <td data-label="${esc(cols[2])}"><span class="mode-tag m-${r.mode}">${r.mode}</span></td>
            <td data-label="${esc(cols[3])}">${t(`lab.schedules.${r.schedule}`)}</td>
            <td data-label="${esc(cols[4])}">${r.correct ? status('ok', t('lab.correctYes'), 'check') : status('bad', t('lab.correctNo'), 'alert')}</td>
            <td class="num ${r.oversoldUnits ? 'bad' : ''}" data-label="${esc(cols[5])}">${r.oversoldUnits}</td>
            <td class="num ${r.duplicateModifications ? 'bad' : ''}" data-label="${esc(cols[6])}">${r.duplicateModifications}</td>
            <td class="num" data-label="${esc(cols[7])}">${fmt.ms(r.durationMs)}</td>
            </tr>`,
          )
          .join('')}</tbody></table></div>`
    : emptyState(t('reports.noRunsMatch'), 'search', `<a class="btn btn-ghost btn-sm" href="${link({ mode: '', scenario: '', result: '' })}">${t('common.clear')}</a>`);

  // ─── interactions ───
  if (list.total > list.pageSize) $('#history-pager', root).append(pager(list, (p) => navigate(`#/reports${qs({ page: p })}`)));
  if (params.get('history') === '1') $('#history', root).open = true;
  $$('#history tr.clickable', root).forEach((tr) => tr.addEventListener('click', () => navigate(`#/reports${qs({ page, batch: tr.dataset.id })}`)));
  $('#pick', root).addEventListener('change', (e) => navigate(`#/reports${qs({ page, batch: e.target.value })}`));
  $('#scenario', root)?.addEventListener('change', (e) => navigate(link({ scenario: e.target.value })));

  async function toggle(tr) {
    const open = tr.getAttribute('aria-expanded') === 'true';
    const next = tr.nextElementSibling;
    if (open) {
      tr.setAttribute('aria-expanded', 'false');
      if (next?.classList.contains('detail')) next.remove();
      return;
    }
    tr.setAttribute('aria-expanded', 'true');
    const detail = document.createElement('tr');
    detail.className = 'detail';
    detail.innerHTML = `<td colspan="8"><div class="empty">${icon('spinner', 'spin')}</div></td>`;
    tr.after(detail);
    try {
      detail.firstElementChild.innerHTML = runDetail(await getJson(`/api/lab/runs/${tr.dataset.run}`));
    } catch (err) {
      detail.firstElementChild.innerHTML = `<p class="neg">${esc(err.message)}</p>`;
    }
  }
  $$('tr.run', root).forEach((tr) => {
    tr.addEventListener('click', () => toggle(tr));
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle(tr);
      }
    });
  });
  return { keepOnLive: true };
}
