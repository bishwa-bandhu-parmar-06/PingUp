import { useCallback, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { getMessageDb } from '@/lib/e2ee/device';
import { getCatalog, storageSupported } from '@/lib/storage/expo';
import { auth } from '@/services/api';
import { contactsStore, type ContactsCache, type ContactsDeps, type ContactsPermission } from './contactsStore';
import { askContactsPermission, contactsPermission, readPhoneBook, sha256Hex } from './phoneBook';

/** The last sync, kept in this phone's SQLite database (per account). */
export const contactsCache = (): ContactsCache | undefined =>
  storageSupported
    ? { save: (data, at) => getMessageDb().saveContacts(data, at), load: () => getMessageDb().loadContacts(), clear: () => getMessageDb().clearContacts() }
    : undefined;

export const deviceContactsDeps = (): ContactsDeps => ({ readBook: readPhoneBook, hash: sha256Hex, request: auth.syncContacts, cache: contactsCache() });

/** Current OS permission, without asking. */
export async function checkContactsPermission(): Promise<ContactsPermission> {
  const p: ContactsPermission = await contactsPermission().catch(() => 'unknown' as const);
  contactsStore.setPermission(p);
  return p;
}

/** After sign-in: show the cached contacts at once, then — if the user already allowed contacts and the copy is old
 *  — refresh quietly in the background (like WhatsApp). */
/** Contact settings › Vaanio contacts, saved on this phone ('0' = off; on by default). */
const SYNC_PREF = 'contactSync';
async function loadSyncPref(): Promise<boolean> {
  if (!storageSupported) return true;
  return (await getCatalog().getPref(SYNC_PREF).catch(() => undefined)) !== '0';
}

/** Startup, before the server answers: the last synced names from this phone's database. */
export async function warmContacts() {
  const cache = contactsCache();
  if (cache && (await loadSyncPref())) await contactsStore.loadCache(cache);
}

export async function bootContacts() {
  const cache = contactsCache();
  if (!cache) return;
  if (!(await loadSyncPref())) return void contactsStore.setEnabled(false, cache);
  await contactsStore.loadCache(cache);
  if ((await checkContactsPermission()) === 'granted' && contactsStore.isStale()) {
    await contactsStore.refresh(deviceContactsDeps()).catch(() => {});
  }
}

/** Contacts state for screens + the actions they need. */
export function useContacts() {
  const state = useSyncExternalStore(contactsStore.subscribe, contactsStore.get);
  /** Sync now (permission must already be granted). */
  const refresh = useCallback(() => contactsStore.refresh(deviceContactsDeps()), []);
  /** Ask the OS (call after Vaanio's own explanation). Returns the new state. */
  const ask = useCallback(async (): Promise<ContactsPermission> => {
    const ok = await askContactsPermission().catch(() => false);
    return ok ? (contactsStore.setPermission('granted'), 'granted') : checkContactsPermission();
  }, []);
  const openSettings = useCallback(() => void Linking.openSettings().catch(() => {}), []);
  /** Contact settings › Vaanio contacts on/off (off also forgets the synced list on this phone). */
  const setSyncEnabled = useCallback(async (on: boolean) => {
    if (storageSupported) await getCatalog().setPref(SYNC_PREF, on ? '1' : '0').catch(() => {});
    await contactsStore.setEnabled(on, contactsCache());
  }, []);
  return { ...state, refresh, ask, check: checkContactsPermission, openSettings, setSyncEnabled };
}
