import { Linking, PermissionsAndroid, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { withSystemUi } from '@/lib/appLock';
import { checkContactsPermission } from '@/lib/useContacts';
import { getCatalog } from '@/lib/storage/expo';
import { nativeNotify } from '@/lib/nativeNotify';

export type PermKey = 'contacts' | 'notifications' | 'camera' | 'microphone' | 'fullScreen';
/** granted · can be asked · blocked (Android won't ask again: Settings only) */
export type PermState = 'granted' | 'ask' | 'blocked';

type Res = { granted: boolean; canAskAgain?: boolean };
const toState = (r: Res): PermState => (r.granted ? 'granted' : r.canAskAgain === false ? 'blocked' : 'ask');

/** POST_NOTIFICATIONS exists from Android 13 (API 33); before that notifications are on by default. */
const needsNotifPermission = () => Platform.OS === 'android' && Number(Platform.Version) >= 33;
const NOTIF = 'android.permission.POST_NOTIFICATIONS' as const;
/** Android 14+: calls over the lock screen need the user's OK in Settings (no prompt exists) */
export const needsFullScreenPermission = () => Platform.OS === 'android' && Number(Platform.Version) >= 34;
const fullScreenState = (): PermState => (!needsFullScreenPermission() || nativeNotify.canUseFullScreenIntent() ? 'granted' : 'blocked');

export async function checkPermission(key: PermKey): Promise<PermState> {
  try {
    switch (key) {
      case 'contacts': {
        const p = await checkContactsPermission();
        return p === 'granted' ? 'granted' : p === 'denied' ? 'blocked' : 'ask';
      }
      case 'notifications':
        if (!needsNotifPermission()) return 'granted';
        return (await PermissionsAndroid.check(NOTIF)) ? 'granted' : 'ask';
      case 'camera': return toState(await ImagePicker.getCameraPermissionsAsync());
      case 'microphone': return toState(await getRecordingPermissionsAsync());
      case 'fullScreen': return fullScreenState();
    }
  } catch {
    return 'ask';
  }
}

/** Ask Android for one permission (each package's own API). Contacts goes through `askContacts` so the contacts
 *  store knows the answer. */
export async function requestPermission(key: PermKey, askContacts: () => Promise<string>): Promise<PermState> {
  try {
    switch (key) {
      case 'contacts': {
        const p = await askContacts();
        return p === 'granted' ? 'granted' : p === 'denied' ? 'blocked' : 'ask';
      }
      case 'notifications': {
        if (!needsNotifPermission()) return 'granted';
        const r = await withSystemUi(() => PermissionsAndroid.request(NOTIF));
        return r === PermissionsAndroid.RESULTS.GRANTED ? 'granted' : r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN ? 'blocked' : 'ask';
      }
      case 'camera': return toState(await withSystemUi(() => ImagePicker.requestCameraPermissionsAsync()));
      case 'microphone': return toState(await withSystemUi(() => requestRecordingPermissionsAsync()));
      // its own Settings screen; the answer is read again when PingUp comes back
      case 'fullScreen':
        if (fullScreenState() !== 'granted') nativeNotify.openFullScreenIntentSettings();
        return fullScreenState();
    }
  } catch {
    return 'ask';
  }
}

export const openAppSettings = () => void Linking.openSettings().catch(() => {});

/* ---------- shown once per install (local prefs) ---------- */
const DONE_KEY = 'onboarding.permissions.done';
const FULL_SCREEN_KEY = 'onboarding.fullScreen.asked';
let doneCache: boolean | null = null;
export async function permissionsOnboardingDone(): Promise<boolean> {
  if (doneCache !== null) return doneCache;
  try {
    doneCache = !!(await getCatalog().getPref(DONE_KEY));
  } catch {
    doneCache = true; // storage unavailable: never block the app on this
  }
  return doneCache;
}
export async function markPermissionsOnboardingDone() {
  doneCache = true;
  await getCatalog().setPref(DONE_KEY, String(Date.now())).catch(() => undefined);
  await getCatalog().setPref(FULL_SCREEN_KEY, String(Date.now())).catch(() => undefined);
}

/** Installs that finished the step before it had full-screen calls: asked once more, only while it's off. */
export async function fullScreenAskDue(): Promise<boolean> {
  if (fullScreenState() === 'granted') return false;
  try {
    if (await getCatalog().getPref(FULL_SCREEN_KEY)) return false;
    await getCatalog().setPref(FULL_SCREEN_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}
