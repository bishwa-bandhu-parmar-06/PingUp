/** Where the private keys live — only ever on this phone. */
import type { SqlDb, SqlStmt } from '@/lib/storage/catalog';
import { fromB64, fromUtf8, randomBytes, toB64, utf8 } from './bytes';
import { open, seal } from './primitives';

/** Async key-value store for E2EE state (JSON strings). */
export interface SecretKV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
  /** these writes (null = delete) as SQL, so they can be saved in one transaction with something else */
  statements?(writes: [string, string | null][]): Promise<SqlStmt[]>;
}

/** The subset of expo-secure-store we use. */
export interface SecureStoreLike {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

/** In memory (tests; never used by the app). */
export function memoryKV(): SecretKV & { dump(): Map<string, string> } {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
    list: async (p) => [...m.keys()].filter((k) => k.startsWith(p)),
    dump: () => m,
  };
}

const SCHEMA = 'CREATE TABLE IF NOT EXISTS e2ee_kv (owner TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (owner, k));';
/** Small values that must be in the Keystore itself (SecureStore keys allow [A-Za-z0-9._-]). */
const IN_SECURE_STORE = new Set(['identity']);

/** Keystore entry name for one account's secret (SecureStore keys allow [A-Za-z0-9._-]). */
export const e2eeSecureKey = (owner: string, k: string) => `pingup.e2ee.${owner.replace(/[^A-Za-z0-9._-]/g, '_')}.${k}`;
/** Every Keystore entry createDeviceKV can write for an account (the rest is sealed in SQLite). */
export const E2EE_SECURE_ENTRIES = ['identity', 'vault'] as const;

/** The device store for one account. `owner` = my user id (two accounts on one phone never share keys). Values are
 *  sealed with the vault key; the row key is the associated data, so rows can't be swapped. */
export function createDeviceKV(deps: { secure: SecureStoreLike; db: SqlDb; owner: string }): SecretKV {
  const { secure, db, owner } = deps;
  const secureKey = (k: string) => e2eeSecureKey(owner, k);
  let vault: Promise<Uint8Array> | undefined;
  let ready: Promise<void> | undefined;
  const init = () => (ready ??= db.execAsync(SCHEMA));
  const vaultKey = () =>
    (vault ??= (async () => {
      const existing = await secure.getItemAsync(secureKey('vault'));
      if (existing) return fromB64(existing);
      const k = randomBytes(32);
      await secure.setItemAsync(secureKey('vault'), toB64(k));
      return k;
    })());
  const ad = (k: string) => utf8(`${owner}|${k}`);
  const setStmt = async (k: string, v: string): Promise<SqlStmt> => {
    const iv = randomBytes(12);
    const sealed = `${toB64(iv)}.${toB64(seal(await vaultKey(), iv, utf8(v), ad(k)))}`;
    return { sql: 'INSERT INTO e2ee_kv (owner, k, v) VALUES (?, ?, ?) ON CONFLICT(owner, k) DO UPDATE SET v = excluded.v', params: [owner, k, sealed] };
  };
  const deleteStmt = (k: string): SqlStmt => ({ sql: 'DELETE FROM e2ee_kv WHERE owner = ? AND k = ?', params: [owner, k] });

  return {
    async get(k) {
      if (IN_SECURE_STORE.has(k)) return secure.getItemAsync(secureKey(k));
      await init();
      const row = await db.getFirstAsync<{ v: string }>('SELECT v FROM e2ee_kv WHERE owner = ? AND k = ?', [owner, k]);
      if (!row) return null;
      const [iv, ct] = row.v.split('.');
      return fromUtf8(open(await vaultKey(), fromB64(iv), fromB64(ct), ad(k)));
    },
    async set(k, v) {
      if (IN_SECURE_STORE.has(k)) return secure.setItemAsync(secureKey(k), v);
      await init();
      const s = await setStmt(k, v);
      await db.runAsync(s.sql, s.params);
    },
    async delete(k) {
      if (IN_SECURE_STORE.has(k)) return secure.deleteItemAsync(secureKey(k));
      await init();
      const s = deleteStmt(k);
      await db.runAsync(s.sql, s.params);
    },
    async statements(writes) {
      await init();
      return Promise.all(writes.map(([k, v]) => (v === null ? deleteStmt(k) : setStmt(k, v))));
    },
    async list(prefix) {
      await init();
      const rows = await db.getAllAsync<{ k: string }>('SELECT k FROM e2ee_kv WHERE owner = ? AND k LIKE ? ESCAPE \'\\\'', [owner, `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`]);
      return rows.map((r) => r.k);
    },
  };
}
