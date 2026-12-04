// Runs the independent reference checker against the application database.
import { config } from '../src/config.js';
import { openDatabase, loadSeedFile } from '../src/db/database.js';
import { checkInventory } from '../src/checker/reference-checker.js';

const db = openDatabase(config.dbPath);
const report = checkInventory(db, loadSeedFile(config.seedPath));
db.close();
console.table(report.perSku);
if (report.ok) console.log('Consistency check PASSED');
else {
  console.log('Consistency check FAILED');
  for (const v of report.violations) console.log(` - [${v.rule}] ${v.message}`);
  process.exitCode = 1;
}
