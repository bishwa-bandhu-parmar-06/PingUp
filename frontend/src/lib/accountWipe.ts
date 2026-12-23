/** Erases everything PingUp keeps on this phone after the server has deleted the account (Play policy, DPDP). */
import { Directory, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { E2EE_SECURE_ENTRIES, e2eeSecureKey } from '@/lib/e2ee/store';
import { chatLockSecureKeys } from '@/lib/chatLockCore';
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
  // the Chat-lock secret code is kept per account; 'local' is the one set while no account was loaded
  await step('chatlock', () => Promise.all([...(myId ? [myId] : []), 'local'].flatMap((o) => Object.values(chatLockSecureKeys(o)))
    .map((k) => SecureStore.deleteItemAsync(k, SECURE_OPTS))));
  await step('pin', async () => { await clearPinVault(); appLockSession.disabled(); });
  return { failed };
}
