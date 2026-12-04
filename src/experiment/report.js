import fs from 'node:fs';
import path from 'node:path';

const SCHEDULE_LABEL = { X_BEFORE_Y: 'Manager X first', Y_BEFORE_X: 'Manager Y first', CONCURRENT: 'Simultaneous' };
const esc = (s) => String(s).replace(/\|/g, '\\|');

export function toMarkdown(report) {
  const out = [];
  out.push('# Comparative experiment — inventory reservation modes', '');
  out.push(`Generated: ${report.generatedAt} · duration ${(report.durationMs / 1000).toFixed(1)} s · pause between read and write: ${report.pauseMs} ms`, '');
  out.push('Initial inventory (seed): ' + report.seed.products.map((p) => `${p.sku} ${p.name} ×${p.physicalStock}`).join(', '), '');
  out.push(
    '## Summary',
    '',
    '| Mode | Correct runs | Failed | Correctness | Overselling incidents | Oversold units | Duplicate incidents | Duplicate stock modifications |',
    '|---|---|---|---|---|---|---|---|',
  );
  for (const s of Object.values(report.summary)) {
    out.push(
      `| ${esc(s.label)} | **${s.correct} / ${s.total}** | ${s.failed} | ${s.correctnessPct}% | ${s.oversellingIncidents} | ${s.oversoldUnits} | ${s.duplicateIncidents} | ${s.duplicateModifications} |`,
    );
  }
  out.push('', '## Scenarios', '');
  for (const s of report.scenarios) out.push(`- **${s.id} — ${s.name}.** ${s.description}`);
  out.push('', '## All runs', '');
  out.push('| Scenario | Mode | Schedule | Expected result (any of) | Actual result | Inventory (phys/res/avail) | Oversold | Duplicates | Correct |');
  out.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of report.runs) {
    const inv = r.inventory.map((i) => `${i.sku} ${i.physical}/${i.reserved}/${i.available}`).join('<br>');
    out.push(
      `| ${r.scenarioId} ${esc(r.scenario)} | ${r.mode} | ${SCHEDULE_LABEL[r.schedule]} | ${r.expected.map(esc).join('<br>**or** ')} | ${esc(r.actual)} | ${inv} | ${r.oversoldUnits} | ${r.duplicateModifications} | ${r.correct ? '✅' : '❌'} |`,
    );
  }
  const failed = report.runs.filter((r) => r.violations.length);
  if (failed.length) {
    out.push('', '## Violations found by the reference checker', '');
    for (const r of failed) {
      out.push(`**${r.scenarioId} · Mode ${r.mode} · ${SCHEDULE_LABEL[r.schedule]}**`, '');
      for (const v of r.violations) out.push(`- [${esc(v.rule)}] ${esc(v.message)}`);
      out.push('');
    }
  }
  return out.join('\n');
}

export function writeReport(report, dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'experiment-report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(dir, 'experiment-report.md'), toMarkdown(report));
}
