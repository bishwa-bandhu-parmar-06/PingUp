/** `npm run apk` / `npm run aab`: builds PingUp on this PC, without Expo's servers. Saved by save-build.mjs. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveBuild } from './save-build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kind = process.argv[2];
const dryRun = process.argv.includes('--dry-run');
const stop = (message) => { console.error(message); process.exit(1); };
if (kind !== 'apk' && kind !== 'aab') stop('Use: npm run apk | npm run aab');

const signed = existsSync(path.join(root, 'credentials.json'));
if (kind === 'aab' && !signed) stop('credentials.json is missing, and Google Play refuses an .aab without your upload key. See "Get your signing key" in README.md.');

const appFile = path.join(root, 'app.json');
const text = readFileSync(appFile, 'utf8');
const app = JSON.parse(text);
if (kind === 'aab' && !dryRun) {
  // Google Play refuses a build number it has already seen
  app.expo.android.versionCode += 1;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  writeFileSync(appFile, (JSON.stringify(app, null, 2) + '\n').replaceAll('\n', eol));
}
const { version, android: { versionCode } } = app.expo;
console.log(`Building PingUp ${version} (build ${versionCode}) as .${kind}${signed ? '' : ', signed with the test key'}`);

// the live server address, never the local one in .env
const { env } = JSON.parse(readFileSync(path.join(root, 'eas.json'), 'utf8')).build.production;
const run = (command, cwd) => {
  const { status } = spawnSync(command, { cwd, stdio: 'inherit', shell: true, env: { ...process.env, ...env, NODE_ENV: 'production' } });
  if (status !== 0) stop(`\nBuild failed at: ${command}`);
};
const android = path.join(root, 'android');
const gradlew = process.platform === 'win32' ? '.\\gradlew.bat' : './gradlew';
const task = kind === 'apk'
  ? ':app:assembleRelease -PreactNativeArchitectures=arm64-v8a -Pexpo.useLegacyPackaging=true'
  : ':app:bundleRelease';
run('npx expo prebuild --platform android --no-clean', root);
run(`${gradlew} ${task} --max-workers=2${dryRun ? ' --dry-run' : ''}`, android);
if (dryRun) process.exit(0);

try {
  const saved = saveBuild({ kind, version, versionCode, outputs: path.join(android, 'app/build/outputs'), project: path.dirname(root) });
  console.log(`\nDone:\n${saved.join('\n')}`);
} catch (e) {
  stop(`\n${e.message}`);
}
