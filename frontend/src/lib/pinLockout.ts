/**
 * Pure PIN-attempt lockout policy (no storage, no React → unit-testable).
 *
 * 5 free attempts, then a cooldown that doubles with every further failure:
 * 30 s → 60 s → 2 min → … capped at 1 hour. A success resets everything.
 */
export interface LockoutState {
  failures: number;
  lockedUntil: number; // epoch ms, 0 = not locked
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
  return { failures, lockedUntil: now + cooldown };
}

export const registerSuccess = (): LockoutState => ({ ...initialLockout });

/** Parses persisted JSON defensively (tampered/garbled storage → safe default that still counts as locked if unsure). */
export function parseLockout(raw: string | null): LockoutState {
  if (!raw) return { ...initialLockout };
  try {
    const v = JSON.parse(raw) as Partial<LockoutState>;
    const failures = Number.isInteger(v.failures) && (v.failures as number) >= 0 ? (v.failures as number) : 0;
    const lockedUntil = Number.isFinite(v.lockedUntil) && (v.lockedUntil as number) >= 0 ? (v.lockedUntil as number) : 0;
    return { failures: Math.min(failures, 1000), lockedUntil };
  } catch {
    return { failures: FREE_ATTEMPTS, lockedUntil: Date.now() + BASE_COOLDOWN_MS };
  }
}

export function formatCooldown(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}
