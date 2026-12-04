import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  port: Number(process.env.PORT) || 3000,
  dbPath: process.env.DB_PATH || path.join(ROOT_DIR, 'data', 'businesstech.db'),
  seedPath: process.env.SEED_PATH || path.join(ROOT_DIR, 'data', 'seed.json'),
  publicDir: path.join(ROOT_DIR, 'public'),
  reportsDir: path.join(ROOT_DIR, 'reports'),
};
