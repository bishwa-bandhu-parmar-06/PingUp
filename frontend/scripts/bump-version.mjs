/** `npm run bump -- patch|minor|major|1.2.0`: sets the app's version in app.json, package.json and
 *  package-lock.json. Google Play's build number (versionCode) isn't here: `npm run aab` raises it. */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function nextVersion(current, how) {
  const parse = (v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const now = parse(current);
  if (!now) throw new Error(`app.json version "${current}" must look like 1.2.0`);
  const [a, b, c] = now;
  const next = { major: [a + 1, 0, 0], minor: [a, b + 1, 0], patch: [a, b, c + 1] }[how] ?? parse(how ?? '');
  if (!next) throw new Error('Use: npm run bump -- patch | minor | major | 1.2.0');
  const i = next.findIndex((n, k) => n !== now[k]);
  if (i < 0 || next[i] < now[i]) throw new Error(`${next.join('.')} must be higher than the current ${current}`);
  return next.join('.');
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = ['app.json', 'package.json', 'package-lock.json'].map((f) => {
    const text = readFileSync(path.join(root, f), 'utf8');
    return { file: path.join(root, f), eol: text.includes('\r\n') ? '\r\n' : '\n', json: JSON.parse(text) };
  });
  const [app, pkg, lock] = files.map((f) => f.json);
  const from = app.expo.version;
  const to = nextVersion(from, process.argv[2]);
  app.expo.version = to;
  pkg.version = to;
  lock.version = to;
  lock.packages[''].version = to;
  for (const f of files) writeFileSync(f.file, (JSON.stringify(f.json, null, 2) + '\n').replaceAll('\n', f.eol));
  console.log(`PingUp ${from} → ${to}\nNext: build and publish it, then set APP_LATEST_VERSION=${to} on Render once it is live on Google Play.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
