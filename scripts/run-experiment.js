// Runs the A/B/C comparative experiment (36 runs in sandbox databases),
// stores the results in the application database (visible on the Reports page)
// and writes reports/experiment-report.{md,json}.
import { config } from '../src/config.js';
import { initDatabase, loadSeedFile } from '../src/db/database.js';
import { runExperiment, validatePause } from '../src/experiment/runner.js';
import { writeReport } from '../src/experiment/report.js';
import { ExperimentStore } from '../src/experiment/store.js';

const pauseMs = validatePause(Number(process.env.PAUSE_MS) || 150);
const seed = loadSeedFile(config.seedPath);
const report = await runExperiment({
  seed,
  pauseMs,
  onProgress: (r, p) =>
    console.log(`${String(p.done).padStart(2)}/${p.total} ${r.correct ? 'PASS' : 'FAIL'}  ${r.scenarioId}  mode ${r.mode}  ${r.schedule.padEnd(10)}  oversold=${r.oversoldUnits} dup=${r.duplicateModifications}  ${r.actual}`),
});
writeReport(report, config.reportsDir);
const db = initDatabase(config.dbPath, { seed });
const { batchId } = new ExperimentStore(db).save(report, { kind: 'COMPARATIVE', startedBy: 'cli' });
db.close();

console.log('\nResults per mode:');
for (const s of Object.values(report.summary)) {
  console.log(`  ${s.label.padEnd(46)} ${s.correct}/${s.total} correct (${s.correctnessPct}%) · oversold ${s.oversoldUnits} · duplicates ${s.duplicateModifications}`);
}
console.log(`\nSaved as experiment batch #${batchId}; report files in ${config.reportsDir}`);
