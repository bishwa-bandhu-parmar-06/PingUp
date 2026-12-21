import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';
import { api, isApiConfigured } from '@/services/api';
import { DEFAULT_PRIVACY, parsePrivacy, settingsPatch, type ListKey, type PrivacyChoices } from './privacyCore';

export * from './privacyCore';

/**
 * Settings › Privacy choices, kept on the account (the server enforces them) with a copy on this phone
 * so the pages open offline. Plus "Allow camera effects", which is a setting of this phone only.
 */
const KEY = 'privacy.v1';
const EFFECTS_KEY = 'privacy.cameraEffects';
interface Snapshot { choices: PrivacyChoices; loaded: boolean; cameraEffects: boolean }
let snap: Snapshot = { choices: DEFAULT_PRIVACY, loaded: false, cameraEffects: true };
let started = false;
const subs = new Set<() => void>();
const set = (patch: Partial<Snapshot>) => {
  snap = { ...snap, ...patch };
  subs.forEach((f) => f());
};

function start() {
  if (started) return;
  started = true;
  void (async () => {
    const cat = getCatalog();
    const [saved, effects] = await Promise.all([cat?.getPref(KEY).catch(() => null), cat?.getPref(EFFECTS_KEY).catch(() => null)]);
    if (saved) set({ choices: parsePrivacy(JSON.parse(saved)), loaded: true });
    if (effects != null) set({ cameraEffects: effects !== '0' });
    await privacy.refresh();
  })().catch(() => undefined);
}

const keep = (choices: PrivacyChoices) => void getCatalog()?.setPref(KEY, JSON.stringify(choices)).catch(() => undefined);

export const privacy = {
  get: () => { start(); return snap; },
  subscribe(f: () => void) {
    start();
    subs.add(f);
    return () => { subs.delete(f); };
  },
  /** latest from the server (quietly keeps the saved copy when offline) */
  async refresh() {
    if (!isApiConfigured) return set({ loaded: true });
    try {
      const r = await api.request<unknown>('/users/me/privacy');
      const choices = parsePrivacy(r);
      keep(choices);
      set({ choices, loaded: true });
    } catch {
      set({ loaded: true });
    }
  },
  /**
   * Change levels and/or "except" lists. Shown at once; undone if the server refuses.
   * Returns false when it couldn't be saved.
   */
  async save(change: Partial<Omit<PrivacyChoices, 'exceptions'>> & { exceptions?: Partial<Record<ListKey, string[]>> }): Promise<boolean> {
    const before = snap.choices;
    const next: PrivacyChoices = { ...before, ...change, exceptions: { ...before.exceptions, ...(change.exceptions ?? {}) } };
    set({ choices: next });
    if (!isApiConfigured) {
      keep(next);
      return true;
    }
    try {
      await api.request('/users/me/settings', { method: 'PATCH', body: settingsPatch(change) });
      keep(next);
      return true;
    } catch {
      set({ choices: before });
      return false;
    }
  },
  setCameraEffects(on: boolean) {
    set({ cameraEffects: on });
    void getCatalog()?.setPref(EFFECTS_KEY, on ? '1' : '0').catch(() => undefined);
  },
  /** sign-out: forget this account's copy */
  reset() {
    snap = { choices: DEFAULT_PRIVACY, loaded: false, cameraEffects: snap.cameraEffects };
    started = false;
    void getCatalog()?.setPref(KEY, '').catch(() => undefined);
    subs.forEach((f) => f());
  },
};

export function usePrivacy(): Snapshot {
  return useSyncExternalStore(privacy.subscribe, privacy.get);
}
