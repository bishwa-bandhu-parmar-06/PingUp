import { useEffect, useState } from 'react';
import { attemptsLeft, formatCooldown, initialLockout, isLocked, remainingMs, type LockoutState } from '@/lib/pinLockout';
import { getLockout, type VerifyResult } from '@/services/pinVault';

/** "Incorrect PIN", with a heads-up when the cooldown is close. */
export function incorrectPinMessage(l: LockoutState): string {
  const left = attemptsLeft(l);
  return left > 0 && left <= 2 ? `Incorrect PIN · ${left} attempt${left === 1 ? '' : 's'} left` : 'Incorrect PIN';
}

/**
 * Wraps an App-lock PIN check with the persisted cooldown: 5 wrong PINs → 30 s with a live countdown
 * (then it doubles each further miss, up to 1 hour). Used by the lock overlay and the settings flows.
 */
export function usePinCheck(check: (pin: string) => Promise<VerifyResult>) {
  const [lockout, setLockout] = useState<LockoutState>(initialLockout);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    getLockout().then((l) => { if (live) { setLockout(l); setNow(Date.now()); } }).catch(() => {});
    return () => { live = false; };
  }, []);
  const locked = isLocked(lockout, now);
  useEffect(() => {
    if (!locked) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [locked]);

  const attempt = async (pin: string): Promise<boolean> => {
    if (locked) return false;
    const r = await check(pin);
    if (r.ok) {
      setLockout(initialLockout);
      setError(undefined);
      return true;
    }
    setLockout(r.lockout);
    setNow(Date.now());
    setError(isLocked(r.lockout) ? undefined : incorrectPinMessage(r.lockout));
    return false;
  };

  const cooldown = locked ? `Too many attempts. Try again in ${formatCooldown(remainingMs(lockout, now))}` : undefined;
  return { locked, attempt, error: cooldown ?? error, clearError: () => setError(undefined) };
}
