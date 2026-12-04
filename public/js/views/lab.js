import { $, $$, esc, fmt, getJson, api, session, toast, errorText, confirmDialog, emptyState, icon, violationText, meta, status } from '../core.js';
import { t } from '../i18n.js';

const SCHEDULES = ['X_BEFORE_Y', 'Y_BEFORE_X', 'CONCURRENT'];
const MODES = ['A', 'B', 'C'];
const labState = { scenarioId: 'S2', mode: 'C', schedule: 'CONCURRENT', pauseMs: 150, stock: null, lastRunId: null, batchPause: 150 };

const lines = (ls = []) => ls.map((l) => `${l.quantity}×${esc(l.sku)}`).join(' + ');
export function stepText(s) {
  const what = s.op === 'confirm' ? lines(s.lines) : s.op === 'fulfill' ? `${lines(s.lines)}, ${esc(s.orderRef)}` : esc(s.orderRef ?? '');
  return `${t(`lab.op.${s.op}`)} ${what}${s.lostResponse ? ` <span class="tag warn">${icon('zap')}${t('lab.lostTag')}</span>` : ''}${s.retryOf !== undefined ? ` <span class="tag info">${icon('retry')}${t('lab.retryTag')}</span>` : ''}`;
}
const stockLine = (stock) =>
  Object.entries(stock)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([sku, s]) => `${esc(sku)} ${s.physical - s.reserved}`)
    .join(', ');
export function outcomesText(outcomes) {
  return Object.entries(outcomes)
    .map(([id, o]) => `<b>${esc(id)}</b> ${t(`lab.outcome.${o.outcome}`)}${o.sameAsOriginal === undefined ? '' : o.sameAsOriginal ? ` (${t('lab.sameOrder')})` : ` (<span class="neg">${t('lab.newOrder')}</span>)`}`)
    .join(', ');
}

function eventText(e) {
  const d = e.detail || {};
  const seen = (stock) => (stock || []).map((s) => `${esc(s.sku)} ${t('lab.availShort')} ${s.available}`).join(', ');
  switch (e.type) {
    case 'SETUP':
      return t('labEvent.SETUP', { ref: esc(d.ref), id: esc(d.orderId), lines: lines(d.lines) });
    case 'START_SIGNAL':
      return e.actor === 'both' ? t('labEvent.START_BOTH') : t('labEvent.START_ONE', { actor: e.actor });
    case 'REQUEST_SENT':
    case 'RETRY_SENT':
      return `${t(`labEvent.${e.type}`)}: ${t(`lab.op.${d.op}`)} ${d.lines ? lines(d.lines) : ''} ${d.orderRef ? esc(d.orderRef) : ''}`;
    case 'LOCK_ACQUIRED':
      return `${t('labEvent.LOCK_ACQUIRED')}${d.stock ? `: ${t('lab.sees')} ${seen(d.stock)}` : ''}`;
    case 'READ_STOCK':
      return `${t('labEvent.READ_STOCK')}: ${t('lab.sees')} ${seen(d.stock)}`;
    case 'PAUSE_START':
      return t(d.holdingLock ? 'labEvent.PAUSE_LOCKED' : 'labEvent.PAUSE_START', { ms: d.ms });
    case 'RESULT':
      return `${t('labEvent.RESULT')}: <b>${t(`lab.outcome.${d.outcome}`)}</b>${d.orderId ? ` <span class="mono">${esc(d.orderId)}</span>` : ''}${d.replayed ? ` (${t('lab.replayed')})` : ''}${d.shortages ? `, ${d.shortages.map((s) => t('lab.short', { sku: esc(s.sku), n: s.shortage })).join(', ')}` : ''}`;
    case 'RESPONSE_LOST':
      return t('labEvent.RESPONSE_LOST', { outcome: t(`lab.outcome.${d.committedOutcome}`) });
    default:
      return t(`labEvent.${e.type}`);
  }
}

const invTable = (initial, final) => {
  const f = new Map(final.map((r) => [r.sku, r]));
  return `<table class="mini"><thead><tr><th>${t('common.sku')}</th><th class="num">${t('lab.before')}</th><th class="num">${t('lab.after')}</th><th class="num">${t('common.available')}</th></tr></thead><tbody>
    ${initial
      .map((i) => {
        const a = f.get(i.sku);
        return `<tr><td class="mono"><b>${esc(i.sku)}</b></td><td class="num small">${i.physical}/${i.reserved}/${i.available}</td><td class="num small">${a.physical}/${a.reserved}/${a.available}</td>
        <td class="num">${i.available} → <b class="${a.available < 0 ? 'neg' : ''}">${a.available}</b></td></tr>`;
      })
      .join('')}</tbody></table><p class="muted small">${t('lab.invLegend')}</p>`;
};

/** Full run report — reused by the Reports page. */
export function runDetail(run) {
  const lane = (actor) => run.timeline.filter((e) => e.actor === actor);
  const lanes = ['X', 'Y'];
  return `
    <div class="run-head">
      <div><h2><span class="mono">${esc(run.scenarioId)}</span> ${t(`lab.scenarios.${run.scenarioId}.name`)}</h2>
        <p class="muted small">${meta(t(`lab.modes.${run.mode}.title`), t(`lab.schedules.${run.schedule}`), `${t('lab.pause')}: ${run.pauseMs} ${t('common.ms')}`, `#${run.id}`)}</p></div>
      <span class="verdict">${run.correct ? status('ok', t('lab.correctYes'), 'check') : status('bad', t('lab.correctNo'), 'alert')}</span>
    </div>
    <div class="result ${run.correct ? 'ok' : 'bad'}" style="margin:0 0 var(--space-md)">${icon(run.correct ? 'shield' : 'alert')}<div>${run.correct ? t('lab.outcomeOk') : t('lab.outcomeBad', { ou: run.oversoldUnits, du: run.duplicateModifications })}</div></div>
    <div class="facts">
      <div><span>${t('lab.started')}</span><b>${fmt.time(run.startedAt)}</b></div>
      <div><span>${t('lab.finished')}</span><b>${fmt.time(run.finishedAt)}</b></div>
      <div><span>${t('reports.duration')}</span><b>${fmt.ms(run.durationMs)}</b></div>
      <div><span>${t('lab.successful')}</span><b>${run.successfulReservations}</b></div>
      <div><span>${t('lab.rejectedRes')}</span><b>${run.rejectedReservations}</b></div>
      <div class="${run.oversoldUnits ? 'bad' : ''}"><span>${t('lab.oversold')}</span><b>${run.oversoldUnits}</b></div>
      <div class="${run.duplicateModifications ? 'bad' : ''}"><span>${t('lab.duplicates')}</span><b>${run.duplicateModifications}</b></div>
      <div class="${run.matchesReferenceModel ? '' : 'bad'}"><span>${t('lab.modelMatch')}</span><b>${run.matchesReferenceModel ? t('common.yes') : t('common.no')}</b></div>
    </div>
    <div class="grid cols-3 mt12">
      <div><h3>${t('lab.xRequest')}</h3><ul class="plain">${run.xRequest.map((s, i) => `<li><b>X${i + 1}</b> ${stepText(s)}</li>`).join('')}</ul>
        ${run.setup?.length ? `<h3 class="mt8">${t('lab.setup')}</h3><ul class="plain">${run.setup.map((s) => `<li>${esc(s.ref)}: ${stepText(s)}</li>`).join('')}</ul>` : ''}</div>
      <div><h3>${t('lab.yRequest')}</h3><ul class="plain">${run.yRequest.map((s, i) => `<li><b>Y${i + 1}</b> ${stepText(s)}</li>`).join('')}</ul></div>
      <div><h3>${t('lab.inventory')}</h3>${invTable(run.initialInventory, run.finalInventory)}</div>
    </div>
    <div class="grid cols-2 mt12">
      <div><h3>${t('lab.expected')}</h3><ul class="plain">${run.expectedOutcomes.map((e) => `<li>${outcomesText(e.outcomes)} ⇒ ${stockLine(e.stock)}</li>`).join(`<li class="muted small">${t('lab.or')}</li>`)}</ul></div>
      <div><h3>${t('lab.actual')}</h3><p>${outcomesText(run.actualOutcomes)} ⇒ ${stockLine(Object.fromEntries(run.finalInventory.map((i) => [i.sku, i])))}</p>
        ${run.violations.length ? `<h3 class="mt8 neg">${t('lab.violations')}</h3><ul class="plain small neg">${run.violations.map((v) => `<li>${esc(violationText(v))}</li>`).join('')}</ul>` : `<p class="pos small">${icon('shield')} ${t('lab.noViolations')}</p>`}</div>
    </div>
    <h3 class="mt16">${t('lab.timeline')}</h3>
    <div class="table-wrap flat"><table class="swim"><thead><tr><th class="num">${t('lab.offset')}</th><th>${t('lab.system')}</th>${lanes.map((a) => `<th>${t('lab.managerLane', { actor: a })}</th>`).join('')}</tr></thead><tbody>
      ${run.timeline
        .map((e) => {
          const cell = `<span class="ev ev-${e.type}">${e.step ? `<b>${e.actor}${e.step}</b> ` : ''}${eventText(e)}</span>`;
          const sys = e.actor === 'system' || e.actor === 'both';
          return `<tr><td class="num mono small">${e.offsetMs.toFixed(1)}</td><td>${sys ? cell : ''}</td>${lanes.map((a) => `<td>${e.actor === a ? cell : ''}</td>`).join('')}</tr>`;
        })
        .join('')}</tbody></table></div>
    <p class="muted small">${t('lab.timelineHelp', { x: lane('X').length, y: lane('Y').length })}</p>`;
}

export async function render(root, { params }) {
  const [meta, products] = await Promise.all([getJson('/api/meta'), getJson('/api/products')]);
  const seedStock = Object.fromEntries(meta.seed.products.map((p) => [p.sku, p.physicalStock]));
  labState.stock ??= { ...seedStock };
  const runParam = params.get('run');

  root.innerHTML = `
    <div class="grid cols-3-2">
      <section class="card">
        <div class="card-head"><h2>${icon('flask')} ${t('lab.single')}</h2><span class="scope-chip scope-sandbox" title="${esc(t('lab.sandbox'))}">${icon('shield')}${t('common.sandboxData')}</span></div>
        <form id="run-form" class="form-grid">
          <label>${t('lab.scenario')}<select name="scenarioId">${meta.scenarios.map((s) => `<option value="${s.id}" ${s.id === labState.scenarioId ? 'selected' : ''}>${s.id} ${esc(t(`lab.scenarios.${s.id}.name`))}</option>`).join('')}</select></label>
          <label>${t('lab.mode')}<select name="mode">${MODES.map((m) => `<option value="${m}" ${m === labState.mode ? 'selected' : ''}>${esc(t(`lab.modes.${m}.title`))}</option>`).join('')}</select></label>
          <label>${t('lab.schedule')}<select name="schedule">${SCHEDULES.map((s) => `<option value="${s}" ${s === labState.schedule ? 'selected' : ''}>${esc(t(`lab.schedules.${s}`))}</option>`).join('')}</select></label>
          <label>${t('lab.pauseLabel')}<input name="pauseMs" type="number" min="0" max="2000" step="10" value="${labState.pauseMs}"></label>
          <fieldset class="span2"><legend>${t('lab.initialStock')}</legend><div class="row">${Object.keys(seedStock).map((sku) => `<label class="inline">${esc(sku)} <input class="w-num" type="number" min="0" max="1000" step="1" name="stock-${esc(sku)}" value="${labState.stock[sku] ?? seedStock[sku]}"></label>`).join('')}
            <button type="button" class="btn btn-ghost btn-sm" id="seed-stock">${t('lab.useSeed')}</button></div></fieldset>
        </form>
        <div class="explain" id="explain"></div>
        <div class="row-end mt12"><button class="btn btn-primary" id="run" type="button">${icon('play')}${t('lab.run')}</button></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>${icon('reset')} ${t('lab.shared')}</h2><span class="scope-chip scope-real" title="${esc(t('lab.production'))}">${icon('box')}${t('common.realInventory')}</span></div>
        <p class="muted small">${t('lab.sharedHelp')}</p>
        <table class="mini"><thead><tr><th>${t('common.sku')}</th><th class="num">${t('common.physical')}</th><th class="num">${t('common.reserved')}</th><th class="num">${t('common.available')}</th></tr></thead><tbody>
          ${products.map((p) => `<tr><td class="mono"><b>${esc(p.sku)}</b></td><td class="num">${p.physicalStock}</td><td class="num">${p.reservedQty}</td><td class="num"><b>${p.availableQty}</b></td></tr>`).join('')}</tbody></table>
        <div class="row mt12"><button class="btn btn-danger" id="reset" type="button">${icon('reset')}${t('lab.resetScenario')}</button>
          <a class="btn btn-ghost" href="#/managers">${icon('users')}${t('lab.openWorkspace')}</a></div>
        <div id="reset-result" aria-live="polite"></div>
      </section>
    </div>
    <section class="card mt16" id="run-card">${runParam ? '' : emptyState(t('lab.noRun'), 'flask')}</section>
    <section class="card mt16">
      <div class="card-head"><h2>${icon('chart')} ${t('lab.comparative')}</h2>
        <div class="row"><label class="inline">${t('lab.pauseLabel')} <input id="batch-pause" class="w-num" type="number" min="0" max="2000" step="10" value="${labState.batchPause}"></label>
        <button class="btn" id="batch" type="button">${icon('play')}${t('lab.runAll')}</button></div></div>
      <p class="muted small">${t('lab.comparativeHelp')}</p>
      <div class="progress" id="progress" hidden><div class="bar"><span></span></div><span class="small muted label"></span></div>
      <div id="batch-result"></div>
    </section>`;

  const form = $('#run-form', root);
  const explain = () => {
    const f = new FormData(form);
    $('#explain', root).innerHTML = `<p class="testing"><span class="mode-tag m-${f.get('mode')}">${f.get('mode')}</span> <b>${t('lab.testing', { mode: t(`lab.modes.${f.get('mode')}.title`) })}</b></p>
      <details class="more"><summary>${t('lab.whatHappens')}</summary><div class="more-body">
      <p><b>${t(`lab.scenarios.${f.get('scenarioId')}.name`)}.</b> ${t(`lab.scenarios.${f.get('scenarioId')}.description`)}</p>
      <p><b>${t(`lab.modes.${f.get('mode')}.title`)}.</b> ${t(`lab.modes.${f.get('mode')}.description`)}</p></div></details>`;
  };
  explain();
  form.addEventListener('change', () => {
    const f = new FormData(form);
    Object.assign(labState, { scenarioId: f.get('scenarioId'), mode: f.get('mode'), schedule: f.get('schedule'), pauseMs: Number(f.get('pauseMs')) });
    for (const sku of Object.keys(seedStock)) labState.stock[sku] = Number(f.get(`stock-${sku}`));
    explain();
  });
  $('#seed-stock', root).addEventListener('click', () => {
    labState.stock = { ...seedStock };
    for (const [sku, q] of Object.entries(seedStock)) form.querySelector(`[name="stock-${sku}"]`).value = q;
  });

  async function showRun(id) {
    const card = $('#run-card', root);
    card.innerHTML = `<div class="empty">${icon('spinner', 'spin')}</div>`;
    const run = await getJson(`/api/lab/runs/${id}`);
    card.innerHTML = runDetail(run);
  }

  $('#run', root).addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const f = new FormData(form);
    const initialStock = {};
    for (const sku of Object.keys(seedStock)) {
      const v = String(f.get(`stock-${sku}`)).trim();
      if (!/^\d+$/.test(v)) return toast(t('validation.STOCK_NUMBER_INVALID', { field: t('lab.initialStock'), sku }), 'bad');
      initialStock[sku] = Number(v);
    }
    const pause = String(f.get('pauseMs')).trim();
    if (!/^\d+$/.test(pause)) return toast(t('validation.PAUSE_INVALID', { max: 2000 }), 'bad');
    btn.disabled = true;
    btn.innerHTML = `${icon('spinner', 'spin')}${t('lab.running')}`;
    try {
      const r = await api('POST', '/api/lab/runs', { scenarioId: f.get('scenarioId'), mode: f.get('mode'), schedule: f.get('schedule'), pauseMs: Number(pause), initialStock, manager: session.manager });
      if (!r.ok) throw new Error(errorText(r.body));
      labState.lastRunId = r.body.id;
      $('#run-card', root).innerHTML = runDetail(r.body);
      $('#run-card', root).scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      toast(esc(err.message), 'bad');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${icon('play')}${t('lab.run')}`;
    }
  });

  $('#reset', root).addEventListener('click', async () => {
    const extra = `<div class="row">${Object.keys(seedStock).map((sku) => `<label class="inline">${esc(sku)} <input class="w-num" type="number" min="0" step="1" data-sku="${esc(sku)}" value="${seedStock[sku]}"></label>`).join('')}</div>
      <p class="muted small">${t('lab.resetKeeps')}</p>`;
    const box = await confirmDialog({ title: t('lab.resetTitle'), text: t('lab.resetText'), ok: t('lab.resetScenario'), extraHtml: extra });
    if (!box) return;
    const stock = {};
    for (const inp of $$('input[data-sku]', box)) {
      if (!/^\d+$/.test(inp.value.trim())) return toast(t('validation.STOCK_NUMBER_INVALID', { field: t('common.physical'), sku: inp.dataset.sku }), 'bad');
      stock[inp.dataset.sku] = Number(inp.value);
    }
    const r = await api('POST', '/api/scenario/reset', { confirm: true, manager: session.manager, stock });
    const el = $('#reset-result', root);
    if (r.ok) {
      el.className = 'result ok';
      el.innerHTML = t('lab.resetDone', { n: r.body.cancelledOrders.length, op: r.body.operationId }) +
        (r.body.adjustments.length ? ` ${t('lab.adjusted', { list: r.body.adjustments.map((a) => `${esc(a.sku)} ${a.from}→${a.to}`).join(', ') })}` : '');
      setTimeout(() => render(root, { params }), 1200);
    } else {
      el.className = 'result bad';
      el.textContent = errorText(r.body);
    }
  });

  const progress = $('#progress', root);
  let batchRunning = false;
  $('#batch', root).addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const pause = $('#batch-pause', root).value.trim();
    if (!/^\d+$/.test(pause)) return toast(t('validation.PAUSE_INVALID', { max: 2000 }), 'bad');
    labState.batchPause = Number(pause);
    batchRunning = true;
    btn.disabled = true;
    progress.hidden = false;
    $('.bar span', progress).style.transform = 'scaleX(0)';
    $('.label', progress).textContent = t('lab.starting');
    try {
      const r = await api('POST', '/api/lab/batches', { pauseMs: Number(pause), initialStock: labState.stock, manager: session.manager });
      if (!r.ok) throw new Error(errorText(r.body));
      renderBatchSummary($('#batch-result', root), r.body);
    } catch (err) {
      toast(esc(err.message), 'bad');
    } finally {
      batchRunning = false;
      btn.disabled = false;
      progress.hidden = true;
    }
  });

  if (runParam) await showRun(runParam);
  else if (labState.lastRunId) await showRun(labState.lastRunId).catch(() => {});

  return {
    keepOnLive: true, // never wipe the lab on other managers' activity
    labProgress(p) {
      if (!batchRunning) return; // ignore late events and other managers' experiments
      if (progress.hidden) progress.hidden = false;
      $('.bar span', progress).style.transform = `scaleX(${p.done / p.total})`;
      $('.label', progress).textContent = t('lab.progress', { done: p.done, total: p.total, scenario: p.scenarioId, mode: p.mode, schedule: t(`lab.schedules.${p.schedule}`) });
    },
  };
}

export function renderBatchSummary(el, data) {
  el.innerHTML = `<div class="grid cols-3">${Object.entries(data.summary)
    .map(
      ([m, s]) => `<div class="well mode-card"><div class="stat-label">${t(`lab.modes.${m}.title`)}</div>
      <div class="stat-value">${s.correct} / ${s.total}</div><div class="small">${t('reports.correctness')}: <b>${s.correctnessPct}%</b></div>
      <div class="small muted">${t('reports.modeLine', { oi: s.oversellingIncidents, ou: s.oversoldUnits, di: s.duplicateIncidents, du: s.duplicateModifications })}</div></div>`,
    )
    .join('')}</div>
    <p class="mt12"><a class="btn btn-ghost" href="#/reports?batch=${data.batch.id}">${icon('file')}${t('lab.openReport', { id: data.batch.id })}</a></p>`;
}
