import { useSyncExternalStore } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { getCatalog } from '@/lib/storage/expo';
import {
  allowsAutoDownload, DEFAULT_DATA_SETTINGS, parseDataSettings, setAutoDownloadGate, setCallDataSaver,
  type DataSettings, type NetworkKind,
} from './dataSettingsCore';

export * from './dataSettingsCore';

/**
 * Settings › Storage and data, saved on this phone and observable. Also knows which network the phone
 * is on (Wi-Fi / mobile data) so received media follows the auto-download rules.
 */
const KEY = 'dataSettings.v1';
let current: DataSettings = DEFAULT_DATA_SETTINGS;
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  if (loaded) return;
  loaded = true;
  void getCatalog()?.getPref(KEY).then((v) => {
    if (!v) return;
    current = parseDataSettings(v);
    emit();
  }).catch(() => undefined);
}

export const dataSettings = {
  get: () => { load(); return current; },
  set(patch: Partial<DataSettings>) {
    current = parseDataSettings(JSON.stringify({ ...current, ...patch }));
    emit();
    void getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
  },
  subscribe(f: () => void) {
    load();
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

let network: NetworkKind = 'mobile';
let watching = false;
const fromType = (t?: string): NetworkKind => (t === 'WIFI' || t === 'ETHERNET' ? 'wifi' : 'mobile');
function watchNetwork() {
  if (watching || !netLib) return;
  watching = true;
  void netLib.getNetworkStateAsync().then((s) => { network = fromType(s.type); }).catch(() => undefined);
  netLib.addNetworkStateListener((s) => { network = fromType(s.type); });
}
/** Wi-Fi or mobile data right now. Roaming can't be told apart from mobile data on this build. */
export function currentNetwork(): NetworkKind {
  watchNetwork();
  return network;
}
export const canDetectNetwork = () => !!netLib;

// received media and the call engine follow these settings
setAutoDownloadGate((mime) => allowsAutoDownload(dataSettings.get(), currentNetwork(), mime));
setCallDataSaver(() => dataSettings.get().lessDataCalls);
