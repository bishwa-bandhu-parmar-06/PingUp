/**
 * App wiring for end-to-end encryption on the phone:
 *  - CSPRNG: expo-crypto's getRandomValues (native secure random) for every key, IV and nonce
 *  - private keys: expo-secure-store (Android Keystore), "this device only" — never backed up or synced
 *  - sealed key store + message database: the app's local SQLite file
 *  - encrypted attachment blobs: written to the cache only while they upload
 */
import * as Crypto from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { getSqlDb, log } from '@/lib/storage/expo';
import { createMessageDb, type MessageDb } from '@/lib/storage/messageDb';
import type { ApiClient } from '@/services/api/client';
import type { SecureDeps } from '@/store/secure';
import { createE2ee } from './client';
import { keysApi } from './keysApi';
import { createDeviceKV, type SecureStoreLike } from './store';

/** Make `crypto.getRandomValues` (used by the E2EE code and @noble) the native secure generator. */
export function installSecureRandom() {
  const g = globalThis as { crypto?: { getRandomValues?: unknown } };
  if (typeof g.crypto?.getRandomValues === 'function') return;
  const impl = { ...(g.crypto ?? {}), getRandomValues: Crypto.getRandomValues };
  try {
    g.crypto = impl;
  } catch {
    Object.defineProperty(globalThis, 'crypto', { value: impl, configurable: true });
  }
}

const SECURE_OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const secureStore: SecureStoreLike = {
  getItemAsync: (k) => SecureStore.getItemAsync(k, SECURE_OPTS),
  setItemAsync: (k, v) => SecureStore.setItemAsync(k, v, SECURE_OPTS),
  deleteItemAsync: (k) => SecureStore.deleteItemAsync(k, SECURE_OPTS),
};

let messageDb: MessageDb | undefined;
/** The phone's message database (one per app; rows are per account). */
export const getMessageDb = () => (messageDb ??= createMessageDb(getSqlDb()));

export function deviceSecureDeps(api: ApiClient): SecureDeps {
  installSecureRandom();
  return {
    async open(myId, hooks) {
      const kv = createDeviceKV({ secure: secureStore, db: getSqlDb(), owner: myId });
      const e2ee = createE2ee({ kv, keys: keysApi(api), myId: () => myId, onIdentityChanged: hooks.onIdentityChanged, log });
      return { e2ee, db: getMessageDb() };
    },
    files: {
      read: (uri) => new File(uri).bytes(),
      size: async (uri) => {
        const f = new File(uri);
        return f.exists ? f.size : undefined;
      },
      async writeTemp(bytes, name) {
        const f = new File(Paths.cache, name.replace(/[^A-Za-z0-9._-]/g, '_'));
        if (f.exists) f.delete();
        f.create();
        await f.write(bytes);
        return f.uri;
      },
      async remove(uri) {
        const f = new File(uri);
        if (f.exists) f.delete();
      },
    },
  };
}
