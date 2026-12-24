import { useSyncExternalStore } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { getCatalog } from '@/lib/storage/expo';
import {
  allowsAutoDownload, classifyNetwork, DEFAULT_DATA_SETTINGS, parseDataSettings, setAutoDownloadGate, setCallDataSaver,
  type DataSettings, type NetworkKind,
} from './dataSettingsCore';
import { nativeNotify } from './nativeNotify';

export * from './dataSettingsCore';

/** Settings › Storage and data, saved on this phone and observable. Also knows which network the phone is on (Wi-Fi
 *  / mobile data / roaming) so received media follows the auto-download rules. */
const KEY = 'dataSettings.v1';
let current: DataSettings = DEFAULT_DATA_SETTINGS;
let loading: Promise<void> | null = null;
/** changes made before the saved copy came back: they win over the saved values */
let early: Partial<DataSettings> | null = {};
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load(): Promise<void> {
  return (loading ??= (async () => {
    try {
      const v = await getCatalog()?.getPref(KEY);
      if (!v) return;
      const saved = JSON.parse(v) as Partial<DataSettings>;
      current = parseDataSettings(JSON.stringify({ ...saved, ...early }));
      emit();
      if (early && Object.keys(early).length) void getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
    } catch { /* no storage / corrupt → defaults */ } finally {
      early = null;
    }
  })());
}

export const dataSettings = {
  get: () => { void load(); return current; },
  /** resolves once the saved settings are read */
  ready: () => load(),
  set(patch: Partial<DataSettings>) {
    if (early) early = { ...early, ...patch };
    current = parseDataSettings(JSON.stringify({ ...current, ...patch }));
    emit();
    void getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
  },
  subscribe(f: () => void) {
    void load();
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useDataSettings(): DataSettings {
  return useSyncExternalStore(dataSettings.subscribe, dataSettings.get);
}

/* ---------------- the phone's network ---------------- */
type NetworkModule = typeof import('expo-network');
/** expo-network is native: an app built before it was added simply doesn't know (→ treated as mobile data). */
const netLib: NetworkModule | null = (() => {
  if (!requireOptionalNativeModule('ExpoNetwork')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-network') as NetworkModule;
  } catch {
    return null;
  }
})();

/** expo-network's type (undefined until known / without the module) */
let netType: string | undefined;
let watching = false;
function watchNetwork() {
  if (watching || !netLib) return;
  watching = true;
  void netLib.getNetworkStateAsync().then((s) => { netType = s.type; }).catch(() => undefined);
  netLib.addNetworkStateListener((s) => { netType = s.type; roamingAt = 0; });
}
/** Roaming comes from the phone itself (modules/pingup-notify: the active mobile network isn't the home one). Asked
 *  at most every few seconds — a batch of received media checks it once per file. */
let roaming = false;
let roamingAt = 0;
function isRoaming() {
  if (netType === 'WIFI' || netType === 'ETHERNET') return false;
  if (Date.now() - roamingAt > 5_000) {
    roaming = nativeNotify.isRoaming();
    roamingAt = Date.now();
  }
  return roaming;
}
/** Asks the phone first: a background task can't wait for the listener. */
export async function currentNetworkAsync(): Promise<NetworkKind> {
  const s = await netLib?.getNetworkStateAsync().catch(() => null);
  if (s) netType = s.type;
  return currentNetwork();
}
/** Wi-Fi, mobile data or roaming right now (each has its own auto-download rule and usage count). */
export function currentNetwork(): NetworkKind {
  watchNetwork();
  return classifyNetwork(netType, isRoaming());
}
export const canDetectNetwork = () => !!netLib;
export const canDetectRoaming = () => nativeNotify.canDetectRoaming;

// received media and the call engine follow these settings
setAutoDownloadGate((mime) => allowsAutoDownload(dataSettings.get(), currentNetwork(), mime));
setCallDataSaver(() => dataSettings.get().lessDataCalls);
// read the saved rules (and the network) at startup, so the first media of a cold start — often a
// whole batch queued while the phone was off — doesn't download under the defaults
void load();
watchNetwork();
