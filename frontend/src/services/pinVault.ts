import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import {
  DEFAULT_AUTO_LOCK, isAppLockPin, makePinRecord, parseAutoLock, parsePinRecord, pinMatches, type AutoLockDelay,
} from '@/lib/appLockCore';
import { createCooldownGuard, parseLockout, registerFailure, registerSuccess, type LockoutState } from '@/lib/pinLockout';

/** App-lock PIN storage (this device only). */
const K = {
  pin: 'pingup.applock.pin.v1',
  delay: 'pingup.applock.delay',
  lockout: 'pingup.pin.lockout',
} as const;
/** The old demo vault (seeded with a fixed PIN nobody chose): dropped, so App lock starts Off. */
const LEGACY = ['pingup.pin.salt', 'pingup.pin.hash'] as const;
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

const get = (k: string) => SecureStore.getItemAsync(k, OPTS);
const put = (k: string, v: string) => SecureStore.setItemAsync(k, v, OPTS);
const del = (k: string) => SecureStore.deleteItemAsync(k, OPTS).catch(() => undefined);

export interface AppLockConfig { enabled: boolean; delay: AutoLockDelay }

export async function loadAppLockConfig(): Promise<AppLockConfig> {
  const [pin, delay] = await Promise.all([get(K.pin), get(K.delay)]);
  if (!pin) void Promise.all(LEGACY.map(del));
  return { enabled: !!parsePinRecord(pin), delay: parseAutoLock(delay) };
}

/** Sets (or replaces) the PIN and resets the failed-attempt counter. */
export async function savePin(pin: string): Promise<void> {
  if (!isAppLockPin(pin)) throw new Error('PIN must be 4 digits');
  const salt = Array.from(await Crypto.getRandomBytesAsync(16), (b) => b.toString(16).padStart(2, '0')).join('');
  await put(K.pin, JSON.stringify(makePinRecord(pin, salt)));
  await put(K.lockout, JSON.stringify(registerSuccess()));
  guard.clear();
}

export async function saveAutoLock(delay: AutoLockDelay = DEFAULT_AUTO_LOCK): Promise<void> {
  await put(K.delay, delay);
}

/** keeps a cooldown running when the phone's clock is moved (see createCooldownGuard) */
const guard = createCooldownGuard();

export async function getLockout(): Promise<LockoutState> {
  return guard.apply(parseLockout(await get(K.lockout)));
}

export type VerifyResult = { ok: true } | { ok: false; lockout: LockoutState };

/** Checks a PIN; wrong ones count towards the cooldown (5 free tries), during which nothing is checked. */
export async function verifyPin(pin: string): Promise<VerifyResult> {
  const lockout = await getLockout();
  if (lockout.lockedUntil > Date.now()) return { ok: false, lockout };
  if (pinMatches(parsePinRecord(await get(K.pin)), pin)) {
    if (lockout.failures) await put(K.lockout, JSON.stringify(registerSuccess()));
    guard.clear();
    return { ok: true };
  }
  const next = guard.apply(registerFailure(lockout));
  await put(K.lockout, JSON.stringify(next));
  return { ok: false, lockout: next };
}

/** Turn App lock off, log out (Forgot PIN) or account deletion: forget the PIN, its delay and counter. */
export async function clearPinVault(): Promise<void> {
  guard.clear();
  await Promise.all([...Object.values(K), ...LEGACY].map(del));
}
