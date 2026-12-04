// Re-creates the application database from data/seed.json.
import { config } from '../src/config.js';
import { initDatabase, loadSeedFile } from '../src/db/database.js';

const seed = loadSeedFile(config.seedPath);
const db = initDatabase(config.dbPath, { seed, forceReset: true });
const rows = db.prepare('SELECT sku, name, physical_stock, reserved_qty, price_kzt FROM products ORDER BY sku').all();
db.close();
console.log(`Database reset from ${config.seedPath}`);
console.table(rows.map((r) => ({ ...r })));
