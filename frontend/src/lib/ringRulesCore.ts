/** Ring, tone, ring-deadline and notification-tap rules; pure and unit-tested. Native mirrors them
 *  (CallRinger.kt RingPlan / RingTime, Notifier.kt CallActionGuard / waitingAlert). */

export type RingerMode = 'normal' | 'vibrate' | 'silent';
/** Android's interruption filter (Do Not Disturb); 'all' = off */
export type DndFilter = 'all' | 'priority' | 'alarms' | 'none' | 'unknown';

/** AudioManager modes */
export const AUDIO_MODE = { NORMAL: 0, RINGTONE: 1, IN_CALL: 2, IN_COMMUNICATION: 3, CALL_SCREENING: 4 } as const;

/** vibrate mode with the call vibration off still vibrates (like Android's own ringer) */
export const DEFAULT_RING_VIBRATION = [0, 1000, 1000];

/** Do Not Disturb silences this call: alarms-only and total silence always; priority-only unless it lets the caller in. */
export function dndBlocks(filter: DndFilter, priorityAllows: boolean): boolean {
  if (filter === 'alarms' || filter === 'none') return true;
  if (filter === 'priority') return !priorityAllows;
  return false;
}

/** Sound and / or vibration for an incoming call. The ringer switch and DND win, then the call's own choices. */
export function ringDecision(o: { ringerMode: RingerMode; filter: DndFilter; priorityAllows: boolean; blocked: boolean; hasSound: boolean; vibrates: boolean }): { sound: boolean; vibrate: boolean } {
  if (o.blocked || dndBlocks(o.filter, o.priorityAllows)) return { sound: false, vibrate: false };
  if (o.ringerMode === 'silent') return { sound: false, vibrate: false };
  if (o.ringerMode === 'vibrate') return { sound: false, vibrate: true };
  return { sound: o.hasSound, vibrate: o.vibrates };
}

/** What native reports for tones (nativeNotify.soundState). */
export interface SoundState { ringerMode: RingerMode; filter: DndFilter; audioMode: number; inCall: boolean; ringing: boolean }

/** Conversation tones: only on a normal ringer, DND off, and no call (Vaanio's or another app's) or ring going on. */
export function toneAllowed(s: SoundState): boolean {
  if (s.ringerMode !== 'normal') return false;
  if (s.filter !== 'all' && s.filter !== 'unknown') return false;
  if (s.inCall || s.ringing) return false;
  return s.audioMode !== AUDIO_MODE.RINGTONE && s.audioMode !== AUDIO_MODE.IN_CALL && s.audioMode !== AUDIO_MODE.IN_COMMUNICATION && s.audioMode !== AUDIO_MODE.CALL_SCREENING;
}

/* ------------------------------ ring deadline ------------------------------ */

/** the backend's CALL_RING_TIMEOUT_SECONDS default (used when the server sends no deadline) */
export const DEFAULT_RING_MS = 30_000;

/** The server's ring deadline (epoch ms, number or string); undefined when missing or invalid. */
export function parseRingUntil(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** How long to ring: the app's limit cut to the server's deadline. 0 = already over (never ring). */
export function ringWindowMs(ringMs: number, ringUntil: number | undefined | null, now: number): number {
  const base = ringMs > 0 ? ringMs : DEFAULT_RING_MS;
  if (ringUntil == null || !(ringUntil > 0)) return base;
  const left = ringUntil - now;
  return left <= 0 ? 0 : Math.min(base, left);
}

/** The deadline on this phone's clock: with the server's send time (sentAt / sa) a wrong phone clock can't
 *  cut the ring short or stop it. Without sentAt (older server) the deadline is used as sent. */
export function localRingUntil(ringUntil: number | undefined, sentAt: unknown, now: number): number | undefined {
  const sa = parseRingUntil(sentAt);
  return ringUntil === undefined || sa === undefined ? ringUntil : now + (ringUntil - sa);
}

const deadlines = new Map<string, number>();
/** call:incoming / gcall:incoming carried ringUntil (+ sentAt): remembered for the ring of that call */
export function noteRingUntil(callId: string, v: unknown, sentAt?: unknown, now = Date.now()) {
  const t = localRingUntil(parseRingUntil(v), sentAt, now);
  if (!callId || t === undefined) return;
  deadlines.delete(callId);
  deadlines.set(callId, t);
  while (deadlines.size > 20) deadlines.delete(deadlines.keys().next().value as string);
}
/** ms this call may still ring (DEFAULT_RING_MS without a known deadline; 0 = over) */
export const ringLeftMs = (callId: string, now = Date.now(), ringMs = DEFAULT_RING_MS) => ringWindowMs(ringMs, deadlines.get(callId), now);

/* ------------------------------ call-notification taps ------------------------------ */

/** an Answer / open tap older than this is a replay (Recents, a restored intent), never a live call */
export const CALL_ACTION_MAX_AGE_MS = 3 * 60_000;
/** taps already handled are remembered this long */
export const CALL_ACTION_SEEN_TTL_MS = 30 * 60_000;

/** one tap = this call's notification posted at `at` (a group call asked again is a new tap) */
export const callActionKey = (callId: string, at: number) => (at > 0 ? `${callId}@${at}` : callId);

/** true: drop it (opened from Recents, too old, from the future, or handled already). */
export function callActionStale(a: { callId: string; at: number; now: number; fromHistory: boolean; seen: Record<string, number> }): boolean {
  if (a.fromHistory || !a.callId) return true;
  if (a.at > 0 && (a.now - a.at > CALL_ACTION_MAX_AGE_MS || a.at - a.now > 60_000)) return true;
  const t = a.seen[callActionKey(a.callId, a.at)];
  return t !== undefined && a.now - t >= 0 && a.now - t < CALL_ACTION_SEEN_TTL_MS;
}

/* ------------------------------ call waiting ------------------------------ */

/** A call push while I'm on a Vaanio call: no ringing over it. The open app's waiting sheet beeps itself;
 *  in the background a small heads-up (never the full-screen screen). */
export function waitingAlert(o: { pingUpInCall: boolean; appForeground: boolean }): 'ring' | 'quiet' | 'none' {
  if (!o.pingUpInCall) return 'ring';
  return o.appForeground ? 'none' : 'quiet';
}
