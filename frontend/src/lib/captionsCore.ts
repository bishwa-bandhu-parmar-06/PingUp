/** Live captions, the pure part: the messages phones send each other over the call's data channel, and what
 *  each phone shows. Each phone turns only its own speech into text, and only while someone in the call asks. */

import { t } from '@/i18n';

export const MAX_CAPTION_CHARS = 300;
/** a "show me captions" ask is repeated this often; one not heard again for WANT_TTL_MS has lapsed */
export const WANT_REPEAT_MS = 10_000;
export const WANT_TTL_MS = 25_000;
/** a finished line stays this long; a line still being spoken a little longer */
const FINAL_SHOW_MS = 5_000;
const PARTIAL_SHOW_MS = 8_000;
/** no word from someone this long after asking: their app likely can't make captions */
export const NO_ANSWER_MS = 12_000;

export type CaptionMsg =
  | { t: 'cc-want'; on: boolean }
  | { t: 'cc'; text: string; final: boolean }
  | { t: 'cc-na'; reason: CaptionUnavailable };

export type CaptionUnavailable = 'unavailable' | 'language' | 'audio' | 'permission' | 'service' | 'error';

export function parseCaption(msg: unknown): CaptionMsg | null {
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  if (m.t === 'cc-want' && typeof m.on === 'boolean') return { t: 'cc-want', on: m.on };
  if (m.t === 'cc' && typeof m.text === 'string' && typeof m.final === 'boolean') {
    const text = m.text.replace(/\s+/g, ' ').trim().slice(-MAX_CAPTION_CHARS);
    return text ? { t: 'cc', text, final: m.final } : null;
  }
  if (m.t === 'cc-na' && typeof m.reason === 'string') {
    const reasons: CaptionUnavailable[] = ['unavailable', 'language', 'audio', 'permission', 'service'];
    return { t: 'cc-na', reason: reasons.includes(m.reason as CaptionUnavailable) ? (m.reason as CaptionUnavailable) : 'error' };
  }
  return null;
}

export interface CaptionLine { text: string; final: boolean; at: number }
export interface CaptionState {
  /** I asked to see captions */
  want: boolean;
  wantSince: number;
  /** who asked me for captions, and when they last said so */
  wantedBy: Record<string, number>;
  lines: Record<string, CaptionLine>;
  /** people whose phone said it can't make captions */
  unavailable: Record<string, CaptionUnavailable>;
}

export const emptyCaptions = (): CaptionState => ({ want: false, wantSince: 0, wantedBy: {}, lines: {}, unavailable: {} });

export function applyCaption(s: CaptionState, from: string, msg: CaptionMsg, now: number): CaptionState {
  switch (msg.t) {
    case 'cc-want': {
      const { [from]: _was, ...rest } = s.wantedBy;
      return { ...s, wantedBy: msg.on ? { ...rest, [from]: now } : rest };
    }
    case 'cc': {
      const { [from]: _na, ...unavailable } = s.unavailable;
      return { ...s, unavailable, lines: { ...s.lines, [from]: { text: msg.text, final: msg.final, at: now } } };
    }
    case 'cc-na':
      return { ...s, unavailable: { ...s.unavailable, [from]: msg.reason } };
  }
}

/** asks not repeated for a while have lapsed (they left, or their app closed) */
export function liveWanters(s: CaptionState, now: number): string[] {
  return Object.entries(s.wantedBy).filter(([, at]) => now - at < WANT_TTL_MS).map(([id]) => id);
}

/** my phone turns my speech into text only while someone asks and my microphone is really on */
export function shouldTranscribe(s: CaptionState, now: number, mic: { muted: boolean; held?: boolean }): boolean {
  return !mic.muted && !mic.held && liveWanters(s, now).length > 0;
}

/** the CC mark everyone sees: someone in this call has captions on */
export function captionsActive(s: CaptionState, now: number): boolean {
  return s.want || liveWanters(s, now).length > 0;
}

/** what to show under someone's video right now (null: nothing) */
export function visibleCaption(s: CaptionState, from: string, now: number): string | null {
  if (!s.want) return null;
  const l = s.lines[from];
  if (!l) return null;
  return now - l.at < (l.final ? FINAL_SHOW_MS : PARTIAL_SHOW_MS) ? l.text : null;
}

/** why someone's captions aren't coming, in words (null: nothing to say yet) */
export function captionProblem(s: CaptionState, from: string, name: string, now: number): string | null {
  if (!s.want) return null;
  const why = s.unavailable[from];
  if (why === 'unavailable') return t('callExtras.problemUnavailable', { name });
  if (why === 'language') return t('callExtras.problemLanguage', { name });
  if (why === 'audio') return t('callExtras.problemAudio', { name });
  if (why) return t('callExtras.problemStopped', { name });
  if (!s.lines[from] && now - s.wantSince > NO_ANSWER_MS) return t('callExtras.problemNoAnswer', { name });
  return null;
}

/** the toggle's explanation on my own phone (null: captions of my speech work here) */
export function localProblem(a: { onDevice: boolean; tap: boolean; sdk: number } | null): string | null {
  if (!a) return t('callExtras.localNoApp');
  if (!a.onDevice) return a.sdk < 31 ? t('callExtras.localOldAndroid') : t('callExtras.localNoRecognition');
  if (!a.tap && a.sdk < 33) return t('callExtras.localAndroid12Mic');
  return null;
}
