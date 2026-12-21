/**
 * The synced address book, shared by every screen (New chat, Chats search, chat titles).
 * Like WhatsApp: the last result is kept on the phone (SQLite) so the screen opens instantly and
 * offline; a refresh re-reads the phonebook, hashes the numbers and asks the server who's on PingUp.
 * Pure (no React Native imports): the phone-specific parts come in as `ContactsDeps`.
 */
import { registerPeople, setSavedNames } from '@/data/people';
import { matchContacts, type BookEntry, type MatchedUser, type SyncResult } from './contactSync';

export type ContactsPermission = 'granted' | 'denied' | 'undetermined' | 'unknown';

export interface ContactsState {
  book: SyncResult | null;
  syncedAt: number | null;
  syncing: boolean;
  permission: ContactsPermission;
  /** Contact settings › PingUp contacts: off = never read the phonebook, nothing synced is kept */
  enabled: boolean;
}

export interface ContactsCache {
  save(data: string, syncedAt: number): Promise<void>;
  load(): Promise<{ data: string; syncedAt: number } | null>;
  clear?(): Promise<void>;
}

export interface ContactsDeps {
  readBook(): Promise<BookEntry[]>;
  hash(e164: string): Promise<string>;
  request(hashes: string[]): Promise<MatchedUser[]>;
  cache?: ContactsCache;
  now?: () => number;
}

/** A silent background refresh happens at most this often (a manual refresh always runs). */
export const CONTACTS_STALE_MS = 12 * 60 * 60 * 1000;

const EMPTY: ContactsState = { book: null, syncedAt: null, syncing: false, permission: 'unknown', enabled: true };

function isBook(x: unknown): x is SyncResult {
  const b = x as SyncResult | null;
  return !!b && Array.isArray(b.onPingUp) && Array.isArray(b.invite) && b.onPingUp.every((r) => !!r?.user?.id && typeof r.contactName === 'string');
}

export function createContactsStore() {
  let state: ContactsState = EMPTY;
  const subs = new Set<() => void>();
  let inFlight: Promise<SyncResult> | null = null;
  /** bumps on reset, so a sync that finishes after logout is dropped */
  let epoch = 0;

  const set = (patch: Partial<ContactsState>) => {
    state = { ...state, ...patch };
    subs.forEach((f) => f());
  };

  /** Make names + profiles known app-wide (chat titles, headers, group senders, search). */
  const apply = (book: SyncResult, syncedAt: number) => {
    registerPeople(book.onPingUp.map((r) => ({ id: r.user.id, name: r.user.name, username: r.user.username, about: r.user.about ?? '', avatarUrl: r.user.avatarUrl })));
    setSavedNames(Object.fromEntries(book.onPingUp.map((r) => [r.user.id, r.contactName])));
    set({ book, syncedAt });
  };

  return {
    get: () => state,
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => { subs.delete(fn); };
    },
    setPermission(permission: ContactsPermission) {
      if (permission !== state.permission) set({ permission });
    },
    /** Show the last sync right away (no network). */
    async loadCache(cache: ContactsCache): Promise<boolean> {
      const e = epoch;
      const row = await cache.load().catch(() => null);
      if (!row || e !== epoch || state.book || !state.enabled) return false;
      try {
        const book: unknown = JSON.parse(row.data);
        if (!isBook(book)) return false;
        apply(book, row.syncedAt);
        return true;
      } catch {
        return false;
      }
    },
    isStale(now = Date.now()) {
      return !state.syncedAt || now - state.syncedAt > CONTACTS_STALE_MS;
    },
    /** Read the phonebook → hash → match → save. One at a time; callers share the running sync. */
    refresh(deps: ContactsDeps): Promise<SyncResult> {
      if (!state.enabled) return Promise.reject(new Error('contacts_off'));
      if (inFlight) return inFlight;
      const e = epoch;
      set({ syncing: true });
      inFlight = (async () => {
        try {
          const entries = await deps.readBook();
          const book = await matchContacts(entries, { hash: deps.hash, request: deps.request });
          if (e !== epoch) return book;
          const at = (deps.now ?? Date.now)();
          apply(book, at);
          await deps.cache?.save(JSON.stringify(book), at).catch(() => {});
          return book;
        } finally {
          inFlight = null;
          if (e === epoch) set({ syncing: false });
        }
      })();
      return inFlight;
    },
    /** Turn PingUp contacts on/off. Off: drop the synced list (here and in the phone's cache) and stop syncing. */
    async setEnabled(enabled: boolean, cache?: ContactsCache) {
      if (enabled) {
        if (!state.enabled) set({ enabled: true });
        return;
      }
      epoch++; // a sync still running is dropped
      inFlight = null;
      setSavedNames({});
      set({ book: null, syncedAt: null, syncing: false, enabled: false });
      await cache?.clear?.().catch(() => {});
    },
    /** Logout: forget this account's contacts (the SQLite copy is per account and stays). */
    reset() {
      epoch++;
      inFlight = null;
      setSavedNames({});
      state = EMPTY;
      subs.forEach((f) => f());
    },
  };
}

export type ContactsStore = ReturnType<typeof createContactsStore>;

/** The app's one store. */
export const contactsStore = createContactsStore();
