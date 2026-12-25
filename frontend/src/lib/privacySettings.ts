import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';
import { api, isApiConfigured } from '@/services/api';
import { DEFAULT_PRIVACY, parsePrivacy, settingsPatch, type ListKey, type PrivacyChoices } from './privacyCore';

export * from './privacyCore';

/** Settings › Privacy choices, kept on the account (the server enforces them) with a copy on this phone so the
 *  pages open offline. */
const KEY = 'privacy.v1';
interface Snapshot { choices: PrivacyChoices; loaded: boolean }
let snap: Snapshot = { choices: DEFAULT_PRIVACY, loaded: false };
let started = false;
/** which sign-in an answer belongs to: one that arrives after signing out is dropped */
let gen = 0;
const subs = new Set<() => void>();
const set = (patch: Partial<Snapshot>) => {
  snap = { ...snap, ...patch };
  subs.forEach((f) => f());
};

function start() {
  if (started) return;
  started = true;
  const mine = gen;
  void (async () => {
    const cat = getCatalog();
    const saved = await cat?.getPref(KEY).catch(() => null);
    if (mine !== gen) return;
    if (saved) set({ choices: parsePrivacy(JSON.parse(saved)), loaded: true });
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
  /** latest from the server; false = couldn't be loaded, the saved copy stays */
  async refresh(): Promise<boolean> {
    if (!isApiConfigured) {
      set({ loaded: true });
      return true;
    }
    const mine = gen;
    try {
      const r = await api.request<unknown>('/users/me/privacy');
      if (mine !== gen) return false;
      const choices = parsePrivacy(r);
      keep(choices);
      set({ choices, loaded: true });
      return true;
    } catch {
      if (mine === gen) set({ loaded: true });
      return false;
    }
  },
  /** Change levels and/or "except" lists. Shown at once; undone if the server refuses. Returns false when it
   *  couldn't be saved. */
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
  /** sign-out: forget this account's copy */
  reset() {
    gen += 1;
    snap = { choices: DEFAULT_PRIVACY, loaded: false };
    started = false;
    void getCatalog()?.setPref(KEY, '').catch(() => undefined);
    subs.forEach((f) => f());
  },
};

export function usePrivacy(): Snapshot {
  return useSyncExternalStore(privacy.subscribe, privacy.get);
}
