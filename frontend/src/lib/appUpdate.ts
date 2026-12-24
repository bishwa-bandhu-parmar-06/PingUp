import { useSyncExternalStore } from 'react';
import { AppState, Linking } from 'react-native';
import * as Application from 'expo-application';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { nativeNotify, type PlayInstallState } from '@/lib/nativeNotify';
import { api, isApiConfigured } from '@/services/api';
import { CHECK_EVERY_MS, parseLater, shouldOffer, updateRoute, updateStatus, type UpdateLater, type UpdateStatus, type VersionInfo } from './appUpdateCore';

/** This app's version, from app.json (change it with `npm run bump`). */
export const APP_VERSION = Constants.expoConfig?.version ?? '1.0.0';
/** Google Play's build number. In Expo Go it would be Expo Go's own number, so it's left out. */
const BUILD = Constants.executionEnvironment === ExecutionEnvironment.StoreClient ? null : Application.nativeBuildVersion;
export const VERSION_LABEL = `v${APP_VERSION}${BUILD ? ` (build ${BUILD})` : ''}`;

const KEY = 'pingup.updateLater.v1';
const MIN_KEY = 'pingup.minVersion.v1';
const RETRY_MS = 60_000;

const readLater = (): UpdateLater | null => {
  try { return parseLater(SecureStore.getItem(KEY)); } catch { return null; }
};

/** a Google Play in-app download: progress 0–1; "downloaded" waits for Restart */
export type PlayPhase = 'idle' | 'downloading' | 'downloaded';
interface Snapshot { status: UpdateStatus; info: VersionInfo | null; /** show the optional prompt now */ offer: boolean; play: PlayPhase; progress: number }
let snap: Snapshot = { status: 'none', info: null, offer: false, play: 'idle', progress: 0 };
let later = readLater();
let checkedAt = 0;
let started = false;
const subs = new Set<() => void>();

function set(info: VersionInfo | null) {
  const status = updateStatus(APP_VERSION, info);
  // a download already under way replaces the "Update available" question
  snap = { ...snap, status, info, offer: status === 'optional' && snap.play === 'idle' && shouldOffer(info?.latest ?? null, later, Date.now()) };
  subs.forEach((f) => f());
}
function setPlay(play: PlayPhase, progress = 0) {
  snap = { ...snap, play, progress, offer: play === 'idle' ? snap.offer : false };
  subs.forEach((f) => f());
}
function onPlayState(s: PlayInstallState) {
  if (s.status === 'downloading' || s.status === 'pending') setPlay('downloading', s.total > 0 ? Math.min(1, s.downloaded / s.total) : 0);
  else if (s.status === 'downloaded') setPlay('downloaded', 1);
  else if (s.status === 'failed' || s.status === 'canceled' || s.status === 'installed') setPlay('idle');
}
/** Back in the app: a finished download asks for Restart; an interrupted required update carries on. */
async function resumePlay() {
  if (snap.status === 'none') return;
  const play = await nativeNotify.checkPlayUpdate();
  if (play?.status === 'downloaded') setPlay('downloaded', 1);
  else if (play?.inProgress && snap.status === 'required' && play.immediate) void nativeNotify.startPlayUpdate(true);
}
async function openStore() {
  if (!snap.info) return false;
  try { await Linking.openURL(snap.info.url); return true; } catch { return false; }
}

export const appUpdate = {
  get: () => snap,
  /** The oldest allowed version as last heard, for before this start's check has answered. */
  lastMinimum(): string | null {
    try { return SecureStore.getItem(MIN_KEY) || null; } catch { return null; }
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
  /** Asks the server. Throws when it can't be reached: the app then carries on as before. */
  async check(): Promise<UpdateStatus> {
    const info = await api.request<VersionInfo>('/app/version', { auth: false });
    checkedAt = Date.now();
    try { SecureStore.setItem(MIN_KEY, info.minimum ?? ''); } catch { /* known again after the next check */ }
    set(info);
    return snap.status;
  },
  later() {
    if (!snap.info?.latest) return;
    later = { version: snap.info.latest, at: Date.now() };
    try { SecureStore.setItem(KEY, JSON.stringify(later)); } catch { /* asks again next launch */ }
    set(snap.info);
  },
  /** Updates in the app through Google Play when it can (immediate when required), else opens the Play Store.
   *  false = nothing on this phone could open the link. */
  async open(): Promise<boolean> {
    if (!snap.info) return false;
    const route = updateRoute(snap.status === 'none' ? 'optional' : snap.status, await nativeNotify.checkPlayUpdate());
    if (route === 'downloaded') { nativeNotify.completePlayUpdate(); return true; }
    if (route === 'immediate' || route === 'flexible') {
      const accepted = await nativeNotify.startPlayUpdate(route === 'immediate');
      if (accepted === true && route === 'flexible') setPlay('downloading');
      // false: they closed Play's screen (nothing failed); null: Play couldn't start it, so the store link
      if (accepted !== null) return true;
    }
    return openStore();
  },
  /** "Restart to update" once a background download finished */
  restart() { nativeNotify.completePlayUpdate(); },
  /** Checks at launch and when coming back to the app. A sleeping server gets one more try. */
  start() {
    if (started || !isApiConfigured) return;
    started = true;
    const quiet = () => appUpdate.check().then(() => true, () => false);
    void quiet().then((ok) => { if (ok) void resumePlay(); else setTimeout(() => void quiet(), RETRY_MS); });
    nativeNotify.onPlayUpdateState(onPlayState);
    AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      if (Date.now() - checkedAt >= CHECK_EVERY_MS) void quiet().then(() => resumePlay());
      else void resumePlay();
    });
  },
};

export const useAppUpdate = () => useSyncExternalStore(appUpdate.subscribe, appUpdate.get);
