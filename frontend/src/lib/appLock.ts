import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { createAppLockSession, type AppLockSnapshot, type AutoLockDelay } from '@/lib/appLockCore';
import { log } from '@/lib/storage/expo';
import { clearPinVault, loadAppLockConfig, saveAutoLock, savePin, verifyPin, type VerifyResult } from '@/services/pinVault';

/** App lock runtime: one lock session for the whole app, started from the root layout. The PIN pad itself is
 *  components/AppLockOverlay.tsx; settings are app/app-lock.tsx. */
export const appLockSession = createAppLockSession();

/** Opens a system screen (picker, camera, share sheet) without it counting as leaving the app, so "Immediately"
 *  doesn't relock. */
export async function withSystemUi<T>(open: () => Promise<T>): Promise<T> {
  const done = appLockSession.expectSystemUi();
  try {
    return await open();
  } finally {
    setTimeout(done, 800); // the app's own resume is delivered just after the screen answers
  }
}

let started = false;
/** Root layout, once: read the keystore (cold start locks when enabled) and follow the app's lifecycle. */
export function startAppLock() {
  if (started) return;
  started = true;
  AppState.addEventListener('change', (s) => appLockSession.onAppState(s));
  // the keystore can be briefly unavailable right after boot / an update: retry a few times before
  // giving up, so a passing read error doesn't quietly switch the protection off
  const load = async (tries = 3): Promise<void> => {
    try {
      appLockSession.coldStart(await loadAppLockConfig());
    } catch (e) {
      if (tries > 1) {
        await new Promise((r) => setTimeout(r, 400));
        return load(tries - 1);
      }
      // still unreadable: don't trap the user behind a PIN that can't be checked
      log.warn('app_lock_load_failed', { err: e });
      appLockSession.coldStart({ enabled: false, delay: '1m' });
    }
  };
  void load();
}

export const appLock = {
  async enable(pin: string, delay: AutoLockDelay) {
    await savePin(pin);
    await saveAutoLock(delay);
    appLockSession.enabled(delay);
  },
  /** Turning it off needs the current PIN. */
  async disable(currentPin: string): Promise<VerifyResult> {
    const r = await verifyPin(currentPin);
    if (r.ok) { await clearPinVault(); appLockSession.disabled(); }
    return r;
  },
  /** `currentPin` must already have passed `verify` in the same flow. */
  async changePin(newPin: string) { await savePin(newPin); },
  async setDelay(delay: AutoLockDelay) { await saveAutoLock(delay); appLockSession.setDelay(delay); },
  verify: (pin: string) => verifyPin(pin),
  /** The PIN pad: a correct PIN opens the app. */
  async unlock(pin: string): Promise<VerifyResult> {
    const r = await verifyPin(pin);
    if (r.ok) appLockSession.unlock();
    return r;
  },
  /** Log out / Forgot PIN: the PIN on this phone is forgotten; signing back in doesn't need it. */
  async reset() {
    await clearPinVault().catch((e) => log.warn('app_lock_reset_failed', { err: e }));
    appLockSession.disabled();
  },
};

export function useAppLock(): AppLockSnapshot {
  return useSyncExternalStore(appLockSession.subscribe, appLockSession.get);
}
