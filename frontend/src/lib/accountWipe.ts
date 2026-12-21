/**
 * After the server has deleted the account: erase everything PingUp keeps on this phone, so nothing of
 * the deleted account survives locally (Play account-deletion policy, DPDP right to erasure).
 *  - the SQLite database: message history, media catalogue, sealed E2EE keys and sessions, settings
 *  - Android Keystore entries: this account's identity key + vault key, the app-lock PIN
 *  - the private PingUp/ folder (sent / received media, call recordings, logs) and cached uploads
 *  - this account's encrypted chat backup + its backup key (other accounts' backups keep their own
 *    24-hour deletion schedule)
 * Each step is best-effort and independent: one failure never stops the others.
 */
import { Directory, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { E2EE_SECURE_ENTRIES, e2eeSecureKey } from '@/lib/e2ee/store';
import { getSqlDb, storageSupported } from '@/lib/storage/expo';
import { ROOT_NAME } from '@/lib/storage/paths';
import { appLockSession } from '@/lib/appLock';
import { clearPinVault } from '@/services/pinVault';
import { removeBackupFor } from '@/lib/backup/device';
import { PENDING_DELETION_KEY } from '@/lib/backup/manager';

const SECURE_OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/** The Keystore entries lib/e2ee/store.ts keeps for one account. */
export const e2eeSecureKeys = (owner: string) => E2EE_SECURE_ENTRIES.map((k) => e2eeSecureKey(owner, k));

export async function wipeLocalData(myId?: string): Promise<{ failed: string[] }> {
  const failed: string[] = [];
  const step = async (name: string, fn: () => Promise<unknown> | unknown) => {
    try {
      await fn();
    } catch {
      failed.push(name);
    }
  };
  // first: its settings row is then wiped with the rest of the database
  if (myId && storageSupported) await step('backup', () => removeBackupFor(myId));
  if (storageSupported) {
    await step('database', async () => {
      const db = getSqlDb();
      const tables = await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'", []);
      // other accounts' backups keep their 24-hour deletion deadline (purged on the next launch)
      const pending = await db.getFirstAsync<{ v: string }>('SELECT v FROM prefs WHERE k = ?', [PENDING_DELETION_KEY]).catch(() => null);
      for (const t of tables) await db.execAsync(`DELETE FROM "${t.name.replace(/"/g, '""')}";`);
      if (pending) await db.runAsync('INSERT INTO prefs (k, v) VALUES (?, ?)', [PENDING_DELETION_KEY, pending.v]);
    });
    await step('files', () => {
      const root = new Directory(Paths.document, ROOT_NAME);
      if (root.exists) root.delete();
    });
    await step('cache', () => {
      for (const item of new Directory(Paths.cache).list()) item.delete();
    });
  }
  if (myId) await step('keys', () => Promise.all(e2eeSecureKeys(myId).map((k) => SecureStore.deleteItemAsync(k, SECURE_OPTS))));
  await step('pin', async () => { await clearPinVault(); appLockSession.disabled(); });
  return { failed };
}
