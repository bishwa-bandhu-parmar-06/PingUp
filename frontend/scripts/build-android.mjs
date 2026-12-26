/** `npm run apk` / `npm run aab`: builds Vaanio on this PC, without Expo's servers. Saved by save-build.mjs. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveBuild } from './save-build.mjs';
import { pickNewCmake } from './windows-cmake.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kind = process.argv[2];
const dryRun = process.argv.includes('--dry-run');
const stop = (message) => { console.error(message); process.exit(1); };
if (kind !== 'apk' && kind !== 'aab') stop('Use: npm run apk | npm run aab');

const signed = existsSync(path.join(root, 'credentials.json'));
if (kind === 'aab' && !signed) stop('credentials.json is missing, and Google Play refuses an .aab without your upload key. See "Get your signing key" in README.md.');

// the privacy policy and terms inside the app must be complete before Google Play or its users see them
if (kind === 'aab' && !dryRun && /LEGAL_HAS_PLACEHOLDERS(?:: boolean)? = true/.test(readFileSync(path.join(root, 'src/lib/legalDocs.generated.ts'), 'utf8'))) {
  stop('The legal pages still have blanks. Fill in PingUp-Docs/legal/legal.config.json, then run: node build.mjs --release (in that folder).');
}

const appFile = path.join(root, 'app.json');
const text = readFileSync(appFile, 'utf8');
const app = JSON.parse(text);
const pkg = app.expo.android.package;
// a Firebase file for another app ID fails late in the build, so stop before anything changes
const services = path.join(root, 'google-services.json');
if (existsSync(services) && !readFileSync(services, 'utf8').includes(`"${pkg}"`)) {
  stop(`google-services.json has no app called ${pkg}. Add it in the Firebase console, then download the new file into the frontend folder.`);
}
if (kind === 'aab' && !dryRun) {
  // Google Play refuses a build number it has already seen
  app.expo.android.versionCode += 1;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  writeFileSync(appFile, (JSON.stringify(app, null, 2) + '\n').replaceAll('\n', eol));
}
const { version, android: { versionCode } } = app.expo;
console.log(`Building Vaanio ${version} (build ${versionCode}) as .${kind}${signed ? '' : ', signed with the test key'}`);

// the live server address, never the local one in .env
const { env } = JSON.parse(readFileSync(path.join(root, 'eas.json'), 'utf8')).build.production;
const run = (command, cwd) => {
  const { status } = spawnSync(command, { cwd, stdio: 'inherit', shell: true, env: { ...process.env, ...env, NODE_ENV: 'production' } });
  if (status !== 0) stop(`\nBuild failed at: ${command}`);
};
const android = path.join(root, 'android');
const gradlew = process.platform === 'win32' ? '.\\gradlew.bat' : './gradlew';
// 32-bit too: phones like the Redmi 9A run 32-bit Android and refuse a 64-bit-only APK
const task = kind === 'apk'
  ? ':app:assembleRelease -PreactNativeArchitectures=armeabi-v7a,arm64-v8a -Pexpo.useLegacyPackaging=true'
  : ':app:bundleRelease';
// a new app ID needs a fresh android folder (it is generated)
const gradle = path.join(android, 'app/build.gradle');
const renamed = existsSync(gradle) && !new RegExp(`applicationId ['"]${pkg}['"]`).test(readFileSync(gradle, 'utf8'));
run(`npx expo prebuild --platform android ${renamed ? '--clean' : '--no-clean'}`, root);
if (process.platform === 'win32' && !pickNewCmake(android, process.env)) {
  stop('Windows needs CMake 4.0.2 or newer for this build. Install it in Android Studio > SDK Manager > SDK Tools > CMake, then run this again.');
}
run(`${gradlew} ${task} --max-workers=1${dryRun ? ' --dry-run' : ''}`, android);
if (dryRun) process.exit(0);

try {
  const saved = saveBuild({ kind, version, versionCode, outputs: path.join(android, 'app/build/outputs'), project: path.dirname(root) });
  console.log(`\nDone:\n${saved.join('\n')}`);
} catch (e) {
  stop(`\n${e.message}`);
}
