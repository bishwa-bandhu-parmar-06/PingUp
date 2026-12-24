import { useEffect, useState, useSyncExternalStore } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { applyCaption, emptyCaptions, parseCaption, type CaptionMsg, type CaptionState, type CaptionUnavailable } from './captionsCore';

/** On-device speech recognition of my own speech (modules/pingup-pip). Absent in Expo Go / tests: captions of my
 *  speech are unavailable, captions from others still show. */
interface NativeCaptions {
  availability(): { onDevice: boolean; tap: boolean; sdk: number };
  start(): Promise<{ ok: boolean; reason?: string; language?: string; tap?: boolean }>;
  stop(): Promise<void>;
  addListener(event: 'onCaption', fn: (e: { text: string; final: boolean }) => void): { remove(): void };
  addListener(event: 'onCaptionError', fn: (e: { code: string }) => void): { remove(): void };
}
const mod = requireOptionalNativeModule<NativeCaptions>('PingUpCaptions');

export const captionsNative = {
  availability: () => { try { return mod?.availability() ?? null; } catch { return null; } },
  async start(): Promise<{ ok: true; tap: boolean } | { ok: false; reason: CaptionUnavailable }> {
    if (!mod) return { ok: false, reason: 'unavailable' };
    try {
      const r = await mod.start();
      return r.ok ? { ok: true, tap: !!r.tap } : { ok: false, reason: r.reason === 'unavailable' ? 'unavailable' : 'error' };
    } catch {
      return { ok: false, reason: 'service' };
    }
  },
  stop: () => { try { void mod?.stop().catch(() => {}); } catch { /* gone */ } },
  onCaption: (fn: (text: string, final: boolean) => void) => mod?.addListener('onCaption', (e) => fn(e.text, e.final)) ?? { remove() {} },
  onError: (fn: (code: CaptionUnavailable) => void) => mod?.addListener('onCaptionError', (e) => {
    const c = e.code;
    fn(c === 'language' || c === 'audio' || c === 'permission' || c === 'service' ? c : 'error');
  }) ?? { remove() {} },
};

/* the call's caption state, shared by the host (CaptionsHost) and the call screens */
let state: CaptionState = emptyCaptions();
let speaking = false;
let snap = { s: state, speaking };
const subs = new Set<() => void>();
const emit = () => { snap = { s: state, speaking }; for (const l of subs) l(); };

export const captions = {
  get: () => state,
  snapshot: () => snap,
  subscribe(l: () => void) { subs.add(l); return () => void subs.delete(l); },
  reset() { state = emptyCaptions(); speaking = false; emit(); },
  receive(from: string, raw: unknown, now: number) {
    const msg = parseCaption(raw);
    if (msg) { state = applyCaption(state, from, msg, now); emit(); }
  },
  setWant(on: boolean, now: number) { state = { ...state, want: on, wantSince: on ? now : 0, ...(on ? {} : { lines: {}, unavailable: {} }) }; emit(); },
  /** my phone is turning my speech into text (the CC mark shows it) */
  setSpeaking(on: boolean) { if (speaking !== on) { speaking = on; emit(); } },
  speaking: () => speaking,
};
export type { CaptionMsg };

/** caption state, re-read every second while captions are on (lines fade out) */
export function useCaptions(): { s: CaptionState; now: number; speaking: boolean } {
  const { s, speaking } = useSyncExternalStore(captions.subscribe, captions.snapshot, captions.snapshot);
  const on = s.want || Object.keys(s.wantedBy).length > 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [on]);
  return { s, now, speaking };
}
