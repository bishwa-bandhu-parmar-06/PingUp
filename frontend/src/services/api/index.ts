import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { authApi } from './auth';
import { createApiClient, type StoredSession, type TokenStorage } from './client';

export { ApiError } from './client';
export type { ApiUser, AuthPayload } from './client';

/**
 * Base URL of the PingUp API, from `EXPO_PUBLIC_API_URL` (see .env.example).
 * Unset → the app runs in offline demo mode with the bundled sample data.
 * (EXPO_PUBLIC_* values are inlined into the bundle: never put secrets in them.)
 */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').trim();
export const isApiConfigured = API_URL.length > 0;
/** Socket.io runs on the API server itself, so its URL is always derived from `EXPO_PUBLIC_API_URL`. */
export const SOCKET_URL = API_URL;
/** Google sign-in OAuth client ids (public values, not secrets). Web id is required; Android id for app builds. */
export const GOOGLE_CLIENT_IDS = {
  web: (process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID ?? '').trim(),
  android: (process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID ?? '').trim(),
};

const KEY = 'pingup.session';
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/** Refresh token lives only in the OS keystore (Keychain / Android Keystore) — never AsyncStorage. */
const secureStorage: TokenStorage = {
  async get() {
    try {
      const v = await SecureStore.getItemAsync(KEY, OPTS);
      return v ? (JSON.parse(v) as StoredSession) : null;
    } catch {
      return null;
    }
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

export const api = createApiClient({
  baseUrl: API_URL || 'http://localhost:4000',
  storage: secureStorage,
  device,
  onSessionEnded: (reason) => sessionEndedListeners.forEach((l) => l(reason)),
});

export const auth = authApi(api, device);
