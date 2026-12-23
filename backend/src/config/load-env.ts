/** Loads the right env file into process.env. Import this FIRST in every entry point (before anything that reads
 *  process.env, such as the logger). */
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

if (existsSync(file)) {
  process.loadEnvFile(file); // never overrides variables that are already set
} else if (mode === 'development') {
  console.warn('[env] .env.development not found, using the built-in development defaults. To set values, copy .env.example to it.');
}
