import { useEffect, useState, useSyncExternalStore } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { getCatalog } from '@/lib/storage/expo';
import { applyCaption, applyTranslation, emptyCaptions, parseCaption, type CaptionMsg, type CaptionState, type CaptionUnavailable } from './captionsCore';

/** On-device speech recognition of my own speech (modules/pingup-pip). Absent in Expo Go / tests: captions of my
 *  speech are unavailable, captions from others still show. */
interface NativeCaptions {
  availability(): { onDevice: boolean; tap: boolean; sdk: number };
  start(spoken: string[]): Promise<{ ok: boolean; reason?: string; language?: string; tap?: boolean }>;
  stop(): Promise<void>;
  addListener(event: 'onCaption', fn: (e: { text: string; final: boolean; lang?: string }) => void): { remove(): void };
  addListener(event: 'onCaptionError', fn: (e: { code: string }) => void): { remove(): void };
}
const mod = requireOptionalNativeModule<NativeCaptions>('PingUpCaptions');
/** On-device translation (ML Kit, modules/pingup-pip): captions shown in English. Absent: shown as spoken. */
const tr = requireOptionalNativeModule<{ translate(text: string, from: string, to: string): Promise<string | null>; release(): void }>('PingUpTranslate');

export const captionTranslate = {
  available: () => !!tr,
  translate: async (text: string, from: string, to: string): Promise<string | null> => {
    if (!tr) return null;
    try { return await tr.translate(text, from, to); } catch { return null; }
  },
  release: () => { try { tr?.release(); } catch { /* gone */ } },
};

export const captionsNative = {
  availability: () => { try { return mod?.availability() ?? null; } catch { return null; } },
  /** spoken: the languages I may speak, most likely first (BCP-47, e.g. hi-IN) */
  async start(spoken: string[]): Promise<{ ok: true; tap: boolean } | { ok: false; reason: CaptionUnavailable }> {
    if (!mod) return { ok: false, reason: 'unavailable' };
    try {
      const r = await mod.start(spoken);
      return r.ok ? { ok: true, tap: !!r.tap } : { ok: false, reason: r.reason === 'unavailable' ? 'unavailable' : 'error' };
    } catch {
      return { ok: false, reason: 'service' };
    }
  },
  stop: () => { try { void mod?.stop().catch(() => {}); } catch { /* gone */ } },
  onCaption: (fn: (text: string, final: boolean, lang?: string) => void) => mod?.addListener('onCaption', (e) => fn(e.text, e.final, e.lang)) ?? { remove() {} },
  onError: (fn: (code: CaptionUnavailable) => void) => mod?.addListener('onCaptionError', (e) => {
    const c = e.code;
    fn(c === 'language' || c === 'audio' || c === 'permission' || c === 'service' ? c : 'error');
  }) ?? { remove() {} },
};

/* my caption settings (this phone): the language I speak (null: automatic) and captions shown in English */
const PREF_KEY = 'captions.prefs';
export interface CaptionPrefs { speech: string | null; english: boolean }
let prefs: CaptionPrefs = { speech: null, english: true };
let prefsLoaded = false;
export const captionPrefs = {
  get: () => prefs,
  async load(): Promise<CaptionPrefs> {
    if (prefsLoaded) return prefs;
    prefsLoaded = true;
    try {
      const v = JSON.parse((await getCatalog().getPref(PREF_KEY)) ?? '{}') as Partial<CaptionPrefs>;
      prefs = { speech: typeof v.speech === 'string' && v.speech.length < 16 ? v.speech : null, english: v.english !== false };
      emit();
    } catch { /* the defaults */ }
    return prefs;
  },
  set(p: Partial<CaptionPrefs>) {
    prefs = { ...prefs, ...p };
    emit();
    void getCatalog().setPref(PREF_KEY, JSON.stringify(prefs)).catch(() => undefined);
  },
};

/* the call's caption state, shared by the host (CaptionsHost) and the call screens */
let state: CaptionState = emptyCaptions();
let speaking = false;
let snap = { s: state, speaking, prefs: { speech: null as string | null, english: true } };
const subs = new Set<() => void>();
const emit = () => { snap = { s: state, speaking, prefs }; for (const l of subs) l(); };

export const captions = {
  get: () => state,
  snapshot: () => snap,
  subscribe(l: () => void) { subs.add(l); return () => void subs.delete(l); },
  reset() { state = emptyCaptions(); speaking = false; emit(); },
  receive(from: string, raw: unknown, now: number) {
    const msg = parseCaption(raw);
    if (msg) { state = applyCaption(state, from, msg, now); emit(); }
  },
  translated(from: string, original: string, text: string) {
    const next = applyTranslation(state, from, original, text);
    if (next !== state) { state = next; emit(); }
  },
  setWant(on: boolean, now: number) { state = { ...state, want: on, wantSince: on ? now : 0, ...(on ? {} : { lines: {}, unavailable: {} }) }; emit(); },
  /** my phone is turning my speech into text (the CC mark shows it) */
  setSpeaking(on: boolean) { if (speaking !== on) { speaking = on; emit(); } },
  speaking: () => speaking,
};
export type { CaptionMsg };

/** caption state, re-read every second while captions are on (lines fade out) */
export function useCaptions(): { s: CaptionState; now: number; speaking: boolean; prefs: CaptionPrefs } {
  const { s, speaking, prefs: p } = useSyncExternalStore(captions.subscribe, captions.snapshot, captions.snapshot);
  const on = s.want || Object.keys(s.wantedBy).length > 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [on]);
  return { s, now, speaking, prefs: p };
}
