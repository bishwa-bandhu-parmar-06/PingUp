import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { pickApiUrl } from '../../lib/apiUrl';
import { authApi } from './auth';
import { createApiClient, type StoredSession, type TokenStorage } from './client';

export { ApiError, errorText } from './client';
export type { ApiUser, AuthPayload } from './client';

/** Base URL of the PingUp API. Development finds the PC running Expo by itself; release uses the live server.
 *  See lib/apiUrl.ts. (EXPO_PUBLIC_* values are inlined into the bundle: never put secrets in them.) */
export const API_URL = pickApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__, Constants.expoConfig?.hostUri);
if (__DEV__) console.log(API_URL ? `[api] using ${API_URL}` : '[api] no server: running as the offline demo');
export const isApiConfigured = API_URL.length > 0;
/** Socket.io runs on the API server itself, so its URL is always the same URL. */
export const SOCKET_URL = API_URL;
/** Google sign-in OAuth client ids (public values, not secrets). Web id is required; Android id for app builds. */
export const GOOGLE_CLIENT_IDS = {
  web: (process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID ?? '').trim(),
  android: (process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID ?? '').trim(),
};

const KEY = 'pingup.session';
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/** Android's keystore can fail for a moment: tried again, then it throws ("couldn't read" is not "signed out"). */
async function readSecure(key: string): Promise<string | null> {
  for (const wait of [150, 400]) {
    try { return await SecureStore.getItemAsync(key, OPTS); } catch { await new Promise((r) => setTimeout(r, wait)); }
  }
  return SecureStore.getItemAsync(key, OPTS);
}

/** Refresh token lives only in the OS keystore (Keychain / Android Keystore) — never AsyncStorage. */
const secureStorage: TokenStorage = {
  async get() {
    const v = await readSecure(KEY);
    try { return v ? (JSON.parse(v) as StoredSession) : null; } catch { return null; }
  },
  set: (s) => SecureStore.setItemAsync(KEY, JSON.stringify(s), OPTS),
  clear: () => SecureStore.deleteItemAsync(KEY, OPTS),
};

const sessionEndedListeners = new Set<(reason: string) => void>();
/** Subscribe to "the server ended this session" (logout elsewhere, password reset…) to route to /login. */
export const onSessionEnded = (fn: (reason: string) => void) => {
  sessionEndedListeners.add(fn);
  return () => void sessionEndedListeners.delete(fn);
};

const device = { name: `${Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android' : 'Web'} app`, platform: (Platform.OS === 'ios' || Platform.OS === 'android' || Platform.OS === 'web' ? Platform.OS : 'other') as 'ios' | 'android' | 'web' | 'other' };

/** Refresh tokens still to revoke after a logout while offline (keystore, like the session itself). */
const REVOKE_KEY = 'pingup.pendingRevokes';
const revokeQueue = {
  async get(): Promise<string[]> {
    try {
      const v = await readSecure(REVOKE_KEY);
      const list: unknown = v ? JSON.parse(v) : [];
      return Array.isArray(list) ? list.filter((t): t is string => typeof t === 'string') : [];
    } catch {
      return [];
    }
  },
  set: (tokens: string[]) => (tokens.length ? SecureStore.setItemAsync(REVOKE_KEY, JSON.stringify(tokens), OPTS) : SecureStore.deleteItemAsync(REVOKE_KEY, OPTS)),
};

/** Set while Settings › Account › Delete my account is talking to the server. */
let deletingAccount = false;
export function beginAccountDeletion(): () => void {
  deletingAccount = true;
  return () => { deletingAccount = false; };
}

const notifySessionEnded = (reason: string) => sessionEndedListeners.forEach((l) => l(reason));

export const api = createApiClient({
  baseUrl: API_URL || 'http://localhost:4000',
  storage: secureStorage,
  device,
  revokeQueue,
  onSessionEnded: (reason, userId) => {
    if (deletingAccount) {
      if (reason !== 'account_deleted') return; // the delete screen finishes the job and ends the session
      deletingAccount = false;
      notifySessionEnded(reason);
      return;
    }
    if (reason === 'account_deleted') {
      // deleted from the web (or another session): nothing of the account may stay on this phone
      void import('@/lib/accountWipe')
        .then((m) => m.wipeLocalData(userId))
        .catch(() => {})
        .finally(() => notifySessionEnded(reason));
      return;
    }
    notifySessionEnded(reason);
  },
});
// a logout made while offline: revoke its token on the server as soon as we can (no-op when none)
if (isApiConfigured) setTimeout(() => void api.flushRevokes(), 5_000);

export const auth = authApi(api, device);
