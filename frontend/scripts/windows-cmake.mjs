/** The Android SDK's default CMake 3.22 can't build paths over 260 characters on Windows; 4.0.2 and newer can. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const parts = (v) => v.split('.').map(Number);
const compare = (a, b) => parts(a).reduce((d, n, i) => d || n - (parts(b)[i] ?? 0), 0);

/** Points android/local.properties (lost when that folder is made again) at the newest CMake. False: none is installed. */
export function pickNewCmake(androidDir, env) {
  const file = path.join(androidDir, 'local.properties');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const read = (key) => text.match(new RegExp(`^${key}\\s*=\\s*(.+?)\\s*$`, 'm'))?.[1].replace(/\\(.)/g, '$1');
  const chosen = read('cmake\\.dir');
  if (chosen && existsSync(path.join(chosen, 'bin'))) return true;
  const sdk = read('sdk\\.dir') ?? env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT ?? path.join(env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
  const folder = path.join(sdk, 'cmake');
  const newest = (existsSync(folder) ? readdirSync(folder) : [])
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v) && compare(v, '4.0.2') >= 0 && existsSync(path.join(folder, v, 'bin', 'ninja.exe')))
    .sort(compare).at(-1);
  if (!newest) return false;
  const rest = text.split(/\r?\n/).filter((l) => l && !/^cmake\.dir\s*=/.test(l));
  const value = path.join(folder, newest).replaceAll('\\', '\\\\').replace(':', '\\:');
  writeFileSync(file, [...rest, `cmake.dir=${value}`, ''].join('\n'));
  return true;
}
