/** A small per-account JSON store on this phone (the message database's local_extras table). Signing in as someone
 *  else starts from empty; "Log out and clear local data" wipes the table with the rest of the database. */
import { useSyncExternalStore } from 'react';

export interface ExtrasDb {
  readonly owner: string | undefined;
  getExtra(kind: string): Promise<string | null>;
  setExtra(kind: string, data: string | null): Promise<void>;
}

const all = new Set<{ reset(): void }>();
/** After a backup restore: read every store again from the database. */
export const reloadLocalStores = () => all.forEach((s) => s.reset());

export function createLocalStore<T>(kind: string, parse: (raw: unknown) => T, empty: T, getDb: () => ExtrasDb | null) {
  let owner: string | null | undefined;
  let value = empty;
  let ready = false;
  let loading: Promise<void> | null = null;
  const subs = new Set<() => void>();
  const emit = () => subs.forEach((f) => f());
  let writes: Promise<unknown> = Promise.resolve();
  /** changes made before the saved value was read: applied to it once it is, so they never overwrite it */
  let queued: ((cur: T) => T)[] = [];

  function persist() {
    const db = getDb();
    const json = JSON.stringify(value);
    if (db && owner) {
      const forOwner = owner;
      writes = writes.then(() => (getDb()?.owner === forOwner ? db.setExtra(kind, json) : undefined)).catch(() => undefined);
    }
    return writes;
  }

  function ensure() {
    const db = getDb();
    const now = db?.owner ?? null;
    if (now === owner) return;
    owner = now;
    value = empty;
    ready = !now;
    loading = null;
    queued = [];
    if (now && db) {
      const forOwner = now;
      loading = db.getExtra(kind).then((raw) => {
        if (owner !== forOwner) return;
        let parsed = empty;
        try { parsed = raw ? parse(JSON.parse(raw)) : empty; } catch { parsed = empty; }
        const later = queued;
        queued = [];
        value = later.reduce((cur, f) => f(cur), parsed);
        ready = true;
        emit();
        if (later.length) void persist();
      }, () => {
        if (owner !== forOwner) return;
        // unreadable: keep the changes in memory only, never overwrite what may be stored
        value = queued.reduce((cur, f) => f(cur), value);
        queued = [];
        ready = true;
        emit();
      });
    }
    queueMicrotask(emit);
  }

  const store = {
    get(): T { ensure(); return value; },
    /** the saved value has been read (empty before that isn't the real one) */
    async loaded(): Promise<T> { ensure(); await loading; return value; },
    isReady: () => { ensure(); return ready; },
    set(next: T | ((cur: T) => T)) {
      ensure();
      const f = typeof next === 'function' ? (next as (cur: T) => T) : () => next;
      if (!ready && loading) {
        queued.push(f);
        return loading.then(() => writes);
      }
      value = f(value);
      emit();
      return persist();
    },
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
    /** tests / sign-out: forget the cached copy */
    reset() { owner = undefined; value = empty; ready = false; queued = []; emit(); },
  };
  all.add(store);
  return store;
}

export function useLocalStore<T>(s: { get(): T; subscribe(f: () => void): () => void }): T {
  return useSyncExternalStore(s.subscribe, s.get);
}
