/** App lock — the parts with no native code (so they run under node tests): the PIN's salted hash, the auto-lock
 *  timing and the lock session's state machine. */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { t, type TKey } from '@/i18n/core';

/* ---------------- PIN ---------------- */

export const PIN_LENGTH = 4;
export const isAppLockPin = (pin: string) => /^\d{4}$/.test(pin);

/** What's kept in the OS keystore: never the PIN itself. */
export interface PinRecord { v: 1; salt: string; hash: string }

const DOMAIN = 'pingup-app-lock-pin-v1';
/** SHA-256 over a domain tag, a random per-device salt and the PIN. */
export const hashAppLockPin = (pin: string, salt: string) => bytesToHex(sha256(utf8ToBytes(`${DOMAIN}|${salt}|${pin}`)));

export function makePinRecord(pin: string, salt: string): PinRecord {
  if (!isAppLockPin(pin)) throw new Error('PIN must be 4 digits');
  if (!/^[0-9a-f]{32,}$/.test(salt)) throw new Error('salt must be ≥16 random bytes, hex');
  return { v: 1, salt, hash: hashAppLockPin(pin, salt) };
}

/** Constant-time comparison so timing doesn't leak how many characters matched. */
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function pinMatches(record: PinRecord | null, pin: string): boolean {
  if (!record || record.v !== 1 || !isAppLockPin(pin)) return false;
  return safeEqual(record.hash, hashAppLockPin(pin, record.salt));
}

export function parsePinRecord(raw: string | null | undefined): PinRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Partial<PinRecord>;
    return r.v === 1 && typeof r.salt === 'string' && typeof r.hash === 'string' && /^[0-9a-f]{64}$/.test(r.hash) ? (r as PinRecord) : null;
  } catch {
    return null;
  }
}

/* ---------------- auto-lock timing ---------------- */

export type AutoLockDelay = 'immediate' | '1m' | '30m';
export const AUTO_LOCK_MS: Record<AutoLockDelay, number> = { immediate: 0, '1m': 60_000, '30m': 30 * 60_000 };
export const DEFAULT_AUTO_LOCK: AutoLockDelay = '1m';
const AUTO_LOCK_LABEL: Record<AutoLockDelay, TKey> = { immediate: 'auth.autoLockImmediate', '1m': 'auth.autoLock1m', '30m': 'auth.autoLock30m' };
export const autoLockLabel = (d: AutoLockDelay) => t(AUTO_LOCK_LABEL[d]);
export const AUTO_LOCK_OPTIONS: readonly AutoLockDelay[] = ['immediate', '1m', '30m'];

export const parseAutoLock = (raw: string | null | undefined): AutoLockDelay =>
  raw === 'immediate' || raw === '1m' || raw === '30m' ? raw : DEFAULT_AUTO_LOCK;

/** Back from the background: lock when it was away at least `delayMs`. A clock that went backwards (the user
 *  changed the phone's time) counts as "long enough": fail closed. */
export function shouldLockOnResume(lastBackgroundAt: number | null, now: number, delayMs: number): boolean {
  if (lastBackgroundAt === null) return false;
  const away = now - lastBackgroundAt;
  return away < 0 || away >= delayMs;
}

/** A trip PingUp itself started into a system screen (a permission prompt, the phone's own lock for Chat lock…)
 *  pauses the app on Android like leaving it does. */
export const SYSTEM_UI_GRACE_MS = 60_000;

/* ---------------- lock session ---------------- */

export interface AppLockSnapshot {
  /** the enabled flag and delay have been read from the keystore */
  ready: boolean;
  enabled: boolean;
  delay: AutoLockDelay;
  /** the PIN pad is required */
  locked: boolean;
  /** PingUp is in the background: a plain cover hides the content from the app switcher */
  covered: boolean;
}

/** Cold start → locked (when enabled). Background → covered, and the time is noted. Active again → locked if it was
 *  away ≥ the auto-lock delay, else uncovered. */
export function createAppLockSession(now: () => number = Date.now) {
  let snap: AppLockSnapshot = { ready: false, enabled: false, delay: DEFAULT_AUTO_LOCK, locked: false, covered: false };
  let lastBackgroundAt: number | null = null;
  /** system screens PingUp has open right now, and whether the current trip away began on one */
  let systemUi = 0;
  let awayViaSystemUi = false;
  const subs = new Set<() => void>();
  const set = (patch: Partial<AppLockSnapshot>) => {
    const next = { ...snap, ...patch };
    if ((Object.keys(next) as (keyof AppLockSnapshot)[]).every((k) => next[k] === snap[k])) return;
    snap = next;
    subs.forEach((f) => f());
  };
  return {
    get: () => snap,
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
    /** first load at launch: an enabled lock starts locked */
    coldStart(cfg: { enabled: boolean; delay: AutoLockDelay }) {
      set({ ready: true, enabled: cfg.enabled, delay: cfg.delay, locked: cfg.enabled });
    },
    /** turned on in Settings (the user is in the app, so it starts unlocked) */
    enabled(delay: AutoLockDelay) { set({ enabled: true, delay, locked: false }); },
    disabled() { lastBackgroundAt = null; set({ enabled: false, locked: false, covered: false }); },
    setDelay(delay: AutoLockDelay) { set({ delay }); },
    unlock() { lastBackgroundAt = null; set({ locked: false, covered: false }); },
    /** PingUp is about to open a system screen (permission prompt, the phone's lock screen…): the pause it causes
     *  gets SYSTEM_UI_GRACE_MS before it counts as leaving. Call the returned function when it's done. */
    expectSystemUi(): () => void {
      systemUi += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        systemUi = Math.max(0, systemUi - 1);
      };
    },
    /** app lifecycle: 'active' | 'background' | 'inactive' (Android sends only active / background) */
    onAppState(state: string) {
      if (state === 'background') {
        if (!snap.enabled) return;
        if (lastBackgroundAt === null) awayViaSystemUi = systemUi > 0;
        lastBackgroundAt ??= now();
        set({ covered: true });
        return;
      }
      if (state !== 'active') return;
      const away = lastBackgroundAt;
      lastBackgroundAt = null;
      const delayMs = awayViaSystemUi ? Math.max(AUTO_LOCK_MS[snap.delay], SYSTEM_UI_GRACE_MS) : AUTO_LOCK_MS[snap.delay];
      awayViaSystemUi = false;
      const lock = snap.enabled && (snap.locked || shouldLockOnResume(away, now(), delayMs));
      set({ locked: lock, covered: false });
    },
  };
}

/* ---------------- incoming calls ---------------- */

/** The PIN pad steps aside for a ringing (or answered) call, so it can be seen and answered; the app stays locked
 *  and the pad comes back as soon as the call screen is left. */
export const callMayShowOverLock = (pathname: string, call: { incoming: boolean; active: boolean }) =>
  pathname.startsWith('/call/') && (call.incoming || call.active);
