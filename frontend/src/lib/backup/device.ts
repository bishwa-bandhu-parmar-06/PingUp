/**
 * App wiring for encrypted chat backups:
 *  - folder: PingUpBackup/ in the app's private files. Android Auto Backup (on by default, to the
 *    user's own Google account) copies it, so after a reinstall + sign-in it's found again. The file
 *    is encrypted with the user's passphrase before it is written: Google only ever holds ciphertext.
 *  - "Export backup": shares the same encrypted file (Drive, Files, a USB stick…)
 *  - "Restore from file": picks a .pubak file (e.g. after a reinstall without Google backup)
 *  - backup key: Android Keystore, this device only (never backed up)
 */
import { Directory, File, Paths } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import * as SecureStore from 'expo-secure-store';
import * as Sharing from 'expo-sharing';
import type { SecureStoreLike } from '@/lib/e2ee/store';
import { getMessageDb } from '@/lib/e2ee/device';
import { getCatalog, storageSupported } from '@/lib/storage/expo';
import { backupFileName } from './format';
import { createBackupManager, type BackupFs, type BackupManager } from './manager';

export const BACKUP_DIR = 'PingUpBackup';
const dir = () => new Directory(Paths.document, BACKUP_DIR);

const backupFs: BackupFs = {
  async list() {
    const d = dir();
    return d.exists ? d.list().filter((x): x is File => x instanceof File).map((f) => f.name) : [];
  },
  read: (name) => new File(dir(), name).bytes(),
  /** write next to it, then swap: a crash mid-write never destroys the previous good backup */
  async write(name, bytes) {
    const d = dir();
    if (!d.exists) d.create({ intermediates: true });
    const tmp = new File(d, `${name}.tmp`);
    if (tmp.exists) tmp.delete();
    tmp.create();
    await tmp.write(bytes);
    const dest = new File(d, name);
    if (dest.exists) dest.delete();
    tmp.rename(name);
  },
  async remove(name) {
    const f = new File(dir(), name);
    if (f.exists) f.delete();
  },
  async size(name) {
    const f = new File(dir(), name);
    return f.exists ? f.size : undefined;
  },
};

const SECURE_OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const keystore: SecureStoreLike = {
  getItemAsync: (k) => SecureStore.getItemAsync(k, SECURE_OPTS),
  setItemAsync: (k, v) => SecureStore.setItemAsync(k, v, SECURE_OPTS),
  deleteItemAsync: (k) => SecureStore.deleteItemAsync(k, SECURE_OPTS),
};

let manager: BackupManager | undefined;
/** The phone's backup manager (undefined on web: no private files / Keystore). */
export function getBackupManager(): BackupManager | undefined {
  if (!storageSupported) return undefined;
  return (manager ??= createBackupManager({
    fs: backupFs,
    prefs: { get: (k) => getCatalog().getPref(k), set: (k, v) => getCatalog().setPref(k, v) },
    secrets: keystore,
    data: getMessageDb(),
  }));
}

/** Share this account's encrypted backup file (it stays encrypted wherever it goes). */
export async function exportBackup(owner: string): Promise<boolean> {
  const f = new File(dir(), backupFileName(owner));
  if (!f.exists || !(await Sharing.isAvailableAsync())) return false;
  await Sharing.shareAsync(f.uri, { mimeType: 'application/octet-stream', dialogTitle: 'Save your encrypted PingUp backup' });
  return true;
}

/** Let the user pick a backup file; returns its bytes (null if cancelled). */
export async function pickBackupFile(): Promise<Uint8Array | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
  if (r.canceled || !r.assets?.[0]) return null;
  const f = new File(r.assets[0].uri);
  try {
    return await f.bytes();
  } finally {
    try { if (f.exists) f.delete(); } catch { /* cache copy; Android cleans it */ }
  }
}

/** Delete one account's backup + key on this phone (account deletion, "clear local data"). */
export async function removeBackupFor(owner: string) {
  await getBackupManager()?.disable(owner);
}
