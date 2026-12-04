// Applies pending schema migrations to the application database without
// touching its data (the server also does this automatically on start).
import { config } from '../src/config.js';
import { openDatabase, migrate, schemaVersion } from '../src/db/database.js';

const db = openDatabase(config.dbPath);
const before = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`).get() ? schemaVersion(db) : 0;
migrate(db);
const after = schemaVersion(db);
const applied = db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all().map((r) => ({ ...r }));
db.close();
console.log(`Database: ${config.dbPath}`);
console.log(before === after ? `Schema is up to date (version ${after}).` : `Migrated schema from version ${before} to ${after}.`);
console.table(applied);
