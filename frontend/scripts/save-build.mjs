/** Keeps every .aab with its mapping file in release/<version>/, and only the newest APK in apk/. */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export function saveBuild({ kind, version, versionCode, outputs, project }) {
  if (kind === 'apk') {
    const apk = path.join(project, 'apk', 'PingUp.apk');
    mkdirSync(path.dirname(apk), { recursive: true });
    copyFileSync(path.join(outputs, 'apk/release/app-release.apk'), apk);
    return [apk];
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
  return [aab, savedMapping];
}
