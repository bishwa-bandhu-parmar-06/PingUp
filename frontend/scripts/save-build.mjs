/** Keeps every .aab in release/<version>/, and only the newest APK in apk/. The mapping and .js.map files saved
 *  with them turn the places in a crash log back into source lines. */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const JS_MAP = 'generated/sourcemaps/react/release/index.android.bundle.map';

export function saveBuild({ kind, version, versionCode, outputs, project }) {
  if (kind === 'apk') {
    const apk = path.join(project, 'apk', 'PingUp.apk');
    mkdirSync(path.dirname(apk), { recursive: true });
    copyFileSync(path.join(outputs, 'apk/release/app-release.apk'), apk);
    const saved = [apk];
    const extras = [[path.join(path.dirname(outputs), JS_MAP), 'PingUp.js.map'], [path.join(outputs, 'mapping/release/mapping.txt'), 'PingUp-mapping.txt']];
    for (const [from, name] of extras) {
      if (!existsSync(from)) continue;
      const to = path.join(project, 'apk', name);
      copyFileSync(from, to);
      saved.push(to);
    }
    return saved;
  }
  const dir = path.join(project, 'release', version);
  const aab = path.join(dir, `PingUp-${version}-${versionCode}.aab`);
  mkdirSync(dir, { recursive: true });
  copyFileSync(path.join(outputs, 'bundle/release/app-release.aab'), aab);
  const mapping = path.join(outputs, 'mapping/release/mapping.txt');
  if (!existsSync(mapping)) throw new Error(`The .aab is saved (${aab}), but its mapping.txt was not found.`);
  // the build number keeps two builds of the same version apart
  const savedMapping = path.join(dir, `mapping-${version}-${versionCode}.txt`);
  copyFileSync(mapping, savedMapping);
  const saved = [aab, savedMapping];
  const jsMap = path.join(path.dirname(outputs), JS_MAP);
  if (existsSync(jsMap)) {
    const to = path.join(dir, `PingUp-${version}-${versionCode}.js.map`);
    copyFileSync(jsMap, to);
    saved.push(to);
  }
  return saved;
}
