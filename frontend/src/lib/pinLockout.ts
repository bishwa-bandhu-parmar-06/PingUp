/** Pure PIN-attempt lockout policy (no storage, no React → unit-testable). */
import { intlTag, t } from '@/i18n/core';
export interface LockoutState {
  failures: number;
  lockedUntil: number; // epoch ms, 0 = not locked
  /** epoch ms the running cooldown started (lets a clock set backwards be noticed) */
  lockedAt?: number;
}

export const FREE_ATTEMPTS = 5;
export const BASE_COOLDOWN_MS = 30_000;
export const MAX_COOLDOWN_MS = 60 * 60_000;

export const initialLockout: LockoutState = { failures: 0, lockedUntil: 0 };

export const isLocked = (s: LockoutState, now = Date.now()) => s.lockedUntil > now;
export const remainingMs = (s: LockoutState, now = Date.now()) => Math.max(0, s.lockedUntil - now);
export const attemptsLeft = (s: LockoutState) => Math.max(0, FREE_ATTEMPTS - s.failures);

export function registerFailure(s: LockoutState, now = Date.now()): LockoutState {
  const failures = s.failures + 1;
  if (failures < FREE_ATTEMPTS) return { failures, lockedUntil: 0 };
  const step = failures - FREE_ATTEMPTS; // 0, 1, 2, …
  const cooldown = Math.min(BASE_COOLDOWN_MS * 2 ** step, MAX_COOLDOWN_MS);
  return { failures, lockedUntil: now + cooldown, lockedAt: now };
}

/** The phone's clock can be changed by whoever holds it. Setting it back must not stretch a cooldown past its own
 *  length (and never past the 1 h cap): the cooldown restarts from "now" with its length. */
export function normalizeLockout(s: LockoutState, now = Date.now()): LockoutState {
  if (!s.lockedUntil) return s;
  const span = Math.min(
    s.lockedAt !== undefined && s.lockedAt <= s.lockedUntil ? s.lockedUntil - s.lockedAt : MAX_COOLDOWN_MS,
    MAX_COOLDOWN_MS,
  );
  const wentBack = s.lockedAt !== undefined && now < s.lockedAt;
  if (wentBack || s.lockedUntil - now > span) return { ...s, lockedAt: now, lockedUntil: now + span };
  return s;
}

const defaultMono = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());

/** Setting the clock forward would end a cooldown at once. */
export function createCooldownGuard(mono: () => number = defaultMono) {
  let until = 0; // monotonic deadline, 0 = none seen
  return {
    /** the lockout as it should be enforced right now */
    apply(s: LockoutState, now = Date.now()): LockoutState {
      const n = normalizeLockout(s, now);
      const m = mono();
      const wallLeft = Math.max(0, n.lockedUntil - now);
      if (wallLeft > 0) until = Math.max(until, m + wallLeft);
      const monoLeft = Math.max(0, until - m);
      if (monoLeft > wallLeft && n.failures >= FREE_ATTEMPTS) return { ...n, lockedUntil: now + monoLeft, lockedAt: n.lockedAt ?? now };
      return n;
    },
    /** a correct PIN / code */
    clear() { until = 0; },
  };
}

export const registerSuccess = (): LockoutState => ({ ...initialLockout });

/** Parses persisted JSON defensively (tampered/garbled storage → safe default that still counts as locked if unsure). */
export function parseLockout(raw: string | null): LockoutState {
  if (!raw) return { ...initialLockout };
  try {
    const v = JSON.parse(raw) as Partial<LockoutState>;
    const failures = Number.isInteger(v.failures) && (v.failures as number) >= 0 ? (v.failures as number) : 0;
    const lockedUntil = Number.isFinite(v.lockedUntil) && (v.lockedUntil as number) >= 0 ? (v.lockedUntil as number) : 0;
    const lockedAt = Number.isFinite(v.lockedAt) && (v.lockedAt as number) >= 0 ? (v.lockedAt as number) : undefined;
    const base = { failures: Math.min(failures, 1000), lockedUntil };
    return lockedAt === undefined ? base : { ...base, lockedAt };
  } catch {
    return { failures: FREE_ATTEMPTS, lockedUntil: Date.now() + BASE_COOLDOWN_MS };
  }
}

export function formatCooldown(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return t('auth.cooldownSec', { s });
  let sec: string;
  try { sec = new Intl.NumberFormat(intlTag(), { minimumIntegerDigits: 2 }).format(s % 60); } catch { sec = String(s % 60).padStart(2, '0'); }
  return t('auth.cooldownMinSec', { m: Math.floor(s / 60), s: sec });
}
