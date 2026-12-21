import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';
import { currentNetwork } from './dataSettings';
import { addUsage, emptyUsage, mergeUsage, parseUsage, setUsageSink, type NetUsage } from './dataSettingsCore';

/**
 * Settings › Storage and data › Network usage: bytes PingUp sent and received on this phone, by
 * category and network, since the last reset. Saved a few seconds after each change.
 */
const KEY = 'netUsage.v1';
let current: NetUsage = emptyUsage(Date.now());
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  if (loaded) return;
  loaded = true;
  void getCatalog()?.getPref(KEY).then((v) => {
    // traffic counted before the saved totals came back is added on top
    if (v) current = mergeUsage(parseUsage(v, Date.now()), current);
    emit();
  }).catch(() => undefined);
}
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
  }, 3000);
}

export const netUsage = {
  get: () => { load(); return current; },
  async reset() {
    current = emptyUsage(Date.now());
    emit();
    await getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
  },
  subscribe(f: () => void) {
    load();
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useNetUsage(): NetUsage {
  return useSyncExternalStore(netUsage.subscribe, netUsage.get);
}

setUsageSink((cat, sent, received) => {
  load();
  current = addUsage(current, cat, currentNetwork(), sent, received);
  emit();
  saveSoon();
});
