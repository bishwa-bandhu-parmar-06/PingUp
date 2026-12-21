import { Linking, PermissionsAndroid, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { checkContactsPermission } from '@/lib/useContacts';
import { getCatalog } from '@/lib/storage/expo';

export type PermKey = 'contacts' | 'notifications' | 'camera' | 'microphone' | 'media';
/** granted · can be asked · blocked (Android won't ask again: Settings only) */
export type PermState = 'granted' | 'ask' | 'blocked';

type Res = { granted: boolean; canAskAgain?: boolean };
const toState = (r: Res): PermState => (r.granted ? 'granted' : r.canAskAgain === false ? 'blocked' : 'ask');

/** POST_NOTIFICATIONS exists from Android 13 (API 33); before that notifications are on by default. */
const needsNotifPermission = () => Platform.OS === 'android' && Number(Platform.Version) >= 33;
const NOTIF = 'android.permission.POST_NOTIFICATIONS' as const;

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
      case 'media': return toState(await ImagePicker.getMediaLibraryPermissionsAsync());
    }
  } catch {
    return 'ask';
  }
}

/**
 * Ask Android for one permission (each package's own API). Contacts goes through `askContacts` so the
 * contacts store knows the answer.
 */
export async function requestPermission(key: PermKey, askContacts: () => Promise<string>): Promise<PermState> {
  try {
    switch (key) {
      case 'contacts': {
        const p = await askContacts();
        return p === 'granted' ? 'granted' : p === 'denied' ? 'blocked' : 'ask';
      }
      case 'notifications': {
        if (!needsNotifPermission()) return 'granted';
        const r = await PermissionsAndroid.request(NOTIF);
        return r === PermissionsAndroid.RESULTS.GRANTED ? 'granted' : r === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN ? 'blocked' : 'ask';
      }
      case 'camera': return toState(await ImagePicker.requestCameraPermissionsAsync());
      case 'microphone': return toState(await requestRecordingPermissionsAsync());
      case 'media': return toState(await ImagePicker.requestMediaLibraryPermissionsAsync());
    }
  } catch {
    return 'ask';
  }
}

export const openAppSettings = () => void Linking.openSettings().catch(() => {});

/* ---------- shown once per install (local prefs) ---------- */
const DONE_KEY = 'onboarding.permissions.done';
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
}
