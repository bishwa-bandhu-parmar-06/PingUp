/**
 * `npm run check:env-keys`: every env file must list the same variables. Compares key NAMES only and never
 * prints a value. The real files are git-ignored, so where they don't exist (CI) only the examples are compared.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['.env.development', '.env.production', '.env.development.example', '.env.production.example'];

const keys = new Map<string, Set<string>>();
for (const f of FILES) {
  const p = path.join(DIR, f);
  if (existsSync(p)) keys.set(f, new Set(Object.keys(parseEnv(readFileSync(p, 'utf8')))));
  else console.log(`- ${f}: not found, skipped`);
}

const all = [...new Set([...keys.values()].flatMap((s) => [...s]))].sort();
let ok = true;
for (const [f, have] of keys) {
  const missing = all.filter((k) => !have.has(k));
  if (missing.length) ok = false;
  console.log(missing.length ? `✗ ${f}: missing ${missing.join(', ')}` : `✓ ${f}: ${have.size} keys`);
}
if (process.argv.includes('--list')) console.log(all.join('\n'));
if (!ok) {
  console.error('Env files are out of sync: add the missing keys (a blank value is fine).');
  process.exitCode = 1;
}
