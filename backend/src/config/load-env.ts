/**
 * Loads the right env file into process.env. Import this FIRST in every entry point (before anything that
 * reads process.env, such as the logger).
 *
 *   npm run dev  (TypeScript in src/)  → development → .env.development
 *   npm start    (compiled dist/)      → production  → .env.production, if there is one
 *
 * Variables that already exist (the Render dashboard, your shell) always win over the file, including
 * NODE_ENV itself. Tests don't import this file: they pass their own config.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
/** backend/ (this file is src/config/load-env.ts, or dist/config/load-env.js once built) */
const BACKEND_DIR = path.resolve(path.dirname(here), '../..');

// Compiled code defaults to production, so a host that forgets NODE_ENV never runs with the dev secrets.
const mode = process.env.NODE_ENV?.trim() || (here.endsWith('.ts') ? 'development' : 'production');
process.env.NODE_ENV = mode;

const file = path.join(BACKEND_DIR, `.env.${mode}`);
const legacy = path.join(BACKEND_DIR, '.env');

if (existsSync(file)) {
  process.loadEnvFile(file); // never overrides variables that are already set
} else if (mode === 'development' && existsSync(legacy)) {
  console.warn('[env] .env.development not found, using the old .env. Rename .env to .env.development.');
  process.loadEnvFile(legacy);
}
