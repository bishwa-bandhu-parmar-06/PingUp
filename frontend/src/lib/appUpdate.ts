import { useSyncExternalStore } from 'react';
import { AppState, Linking } from 'react-native';
import * as Application from 'expo-application';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { api, isApiConfigured } from '@/services/api';
import { CHECK_EVERY_MS, parseLater, shouldOffer, updateStatus, type UpdateLater, type UpdateStatus, type VersionInfo } from './appUpdateCore';

/** This app's version, from app.json (change it with `npm run bump`). */
export const APP_VERSION = Constants.expoConfig?.version ?? '1.0.0';
/** Google Play's build number. In Expo Go it would be Expo Go's own number, so it's left out. */
const BUILD = Constants.executionEnvironment === ExecutionEnvironment.StoreClient ? null : Application.nativeBuildVersion;
export const VERSION_LABEL = `v${APP_VERSION}${BUILD ? ` (build ${BUILD})` : ''}`;

const KEY = 'pingup.updateLater.v1';
const RETRY_MS = 60_000;

const readLater = (): UpdateLater | null => {
  try { return parseLater(SecureStore.getItem(KEY)); } catch { return null; }
};

interface Snapshot { status: UpdateStatus; info: VersionInfo | null; /** show the optional prompt now */ offer: boolean }
let snap: Snapshot = { status: 'none', info: null, offer: false };
let later = readLater();
let checkedAt = 0;
let started = false;
const subs = new Set<() => void>();

function set(info: VersionInfo | null) {
  const status = updateStatus(APP_VERSION, info);
  snap = { status, info, offer: status === 'optional' && shouldOffer(info?.latest ?? null, later, Date.now()) };
  subs.forEach((f) => f());
}

export const appUpdate = {
  get: () => snap,
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
  /** Asks the server. Throws when it can't be reached: the app then carries on as before. */
  async check(): Promise<UpdateStatus> {
    const info = await api.request<VersionInfo>('/app/version', { auth: false });
    checkedAt = Date.now();
    set(info);
    return snap.status;
  },
  later() {
    if (!snap.info?.latest) return;
    later = { version: snap.info.latest, at: Date.now() };
    try { SecureStore.setItem(KEY, JSON.stringify(later)); } catch { /* asks again next launch */ }
    set(snap.info);
  },
  /** Opens Google Play. false = nothing on this phone could open the link. */
  async open(): Promise<boolean> {
    if (!snap.info) return false;
    try { await Linking.openURL(snap.info.url); return true; } catch { return false; }
  },
  /** Checks at launch and when coming back to the app. A sleeping server gets one more try. */
  start() {
    if (started || !isApiConfigured) return;
    started = true;
    const quiet = () => appUpdate.check().then(() => true, () => false);
    void quiet().then((ok) => { if (!ok) setTimeout(() => void quiet(), RETRY_MS); });
    AppState.addEventListener('change', (s) => {
      if (s === 'active' && Date.now() - checkedAt >= CHECK_EVERY_MS) void quiet();
    });
  },
};

export const useAppUpdate = () => useSyncExternalStore(appUpdate.subscribe, appUpdate.get);
