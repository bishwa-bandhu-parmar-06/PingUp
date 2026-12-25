/** Erases everything PingUp keeps on this phone after the server has deleted the account (Play policy, DPDP). */
import { Directory, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { E2EE_SECURE_ENTRIES, e2eeSecureKey } from '@/lib/e2ee/store';
import { chatLockSecureKeys } from '@/lib/chatLockCore';
import { CRASH_SECURE_KEYS } from '@/lib/crashReportsCore';
import { getMediaStore, getSqlDb, storageSupported } from '@/lib/storage/expo';
import { ROOT_NAME } from '@/lib/storage/paths';
import { appLockSession } from '@/lib/appLock';
import { reloadLocalStores } from '@/lib/localExtras';
import { clearPinVault } from '@/services/pinVault';
import { removeBackupFor } from '@/lib/backup/device';
import { PENDING_DELETION_KEY } from '@/lib/backup/manager';
import { forgetDrive } from '@/lib/backup/drive';
import { clearReminder } from '@/lib/twoStep';
import { homeWidget } from '@/lib/widget';
import { shareIntake } from '@/lib/share/shareIntake';
import { cancelMessageReminders } from '@/lib/messageReminders';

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
    // broadcast lists, scheduled texts and sticker packs still in memory would be saved again
    await step('memory', () => reloadLocalStores());
    await step('files', () => {
      const root = new Directory(Paths.document, ROOT_NAME);
      if (root.exists) root.delete();
    });
    // the next account needs the empty folders, without an app restart
    await step('folders', () => getMediaStore()?.reset());
    await step('cache', () => {
      for (const item of new Directory(Paths.cache).list()) item.delete();
    });
  }
  if (myId) await step('keys', () => Promise.all(e2eeSecureKeys(myId).map((k) => SecureStore.deleteItemAsync(k, SECURE_OPTS))));
  // the Chat-lock secret code is kept per account; 'local' is the one set while no account was loaded
  await step('chatlock', () => Promise.all([...(myId ? [myId] : []), 'local'].flatMap((o) => Object.values(chatLockSecureKeys(o)))
    .map((k) => SecureStore.deleteItemAsync(k, SECURE_OPTS))));
  // crash-report opt-in is this person's choice; their queued reports must not go out under the next account
  await step('crash', () => Promise.all(Object.values(CRASH_SECURE_KEYS).map((k) => SecureStore.deleteItemAsync(k))));
  await step('pin', async () => { await clearPinVault(); appLockSession.disabled(); });
  // Google Drive link (token only on this phone), two-step reminder, home-screen widget, shared files
  if (myId) await step('drive', () => forgetDrive(myId));
  if (myId) await step('twostep', () => clearReminder(myId));
  await step('widget', () => homeWidget.clear());
  await step('share', () => shareIntake.clearAll());
  // "Remind me" notifications hold chat names: none may fire after this
  await step('reminders', () => cancelMessageReminders());
  return { failed };
}
