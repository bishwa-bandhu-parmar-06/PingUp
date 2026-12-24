import { requireOptionalNativeModule } from 'expo';
import { withSystemUi } from '@/lib/appLock';
import { buildLocation, type SharedLocation } from './shareCards';

type LocationModule = typeof import('expo-location');
let lib: LocationModule | null | undefined;

/** expo-location, or null in an app built before it was added (importing it would crash every screen). */
function locationLib(): LocationModule | null {
  if (lib !== undefined) return lib;
  lib = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    if (requireOptionalNativeModule('ExpoLocation')) lib = require('expo-location') as LocationModule;
  } catch {
    lib = null;
  }
  return lib;
}

export type LocateResult =
  | { ok: true; location: SharedLocation }
  | { ok: false; reason: 'unavailable' | 'denied' | 'blocked' | 'off' | 'failed' };

/**
 * One fix of where the phone is now, only when the user asks to send it. Foreground permission only: PingUp never
 * reads location in the background.
 */
export async function locateOnce(): Promise<LocateResult> {
  const L = locationLib();
  if (!L) return { ok: false, reason: 'unavailable' };
  let perm = await L.getForegroundPermissionsAsync();
  if (!perm.granted) {
    if (perm.canAskAgain === false) return { ok: false, reason: 'blocked' };
    perm = await withSystemUi(() => L.requestForegroundPermissionsAsync());
    if (!perm.granted) return { ok: false, reason: perm.canAskAgain === false ? 'blocked' : 'denied' };
  }
  if (!(await L.hasServicesEnabledAsync())) {
    // Android's own "turn on location" prompt; declined → tell the user
    await withSystemUi(() => L.enableNetworkProviderAsync()).catch(() => {});
    if (!(await L.hasServicesEnabledAsync())) return { ok: false, reason: 'off' };
  }
  try {
    const fix = await Promise.race([
      L.getCurrentPositionAsync({ accuracy: L.Accuracy.High }),
      new Promise<null>((r) => setTimeout(() => r(null), 15_000)),
    ]);
    // indoors a fresh fix can take long: a recent last-known one is still "where I am"
    const pos = fix ?? (await L.getLastKnownPositionAsync({ maxAge: 2 * 60_000 }));
    const loc = pos ? buildLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy) : null;
    return loc ? { ok: true, location: loc } : { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export const LOCATE_ERRORS: Record<Exclude<LocateResult, { ok: true }>['reason'], string> = {
  unavailable: 'Update PingUp to share your location',
  denied: 'PingUp needs location access to share where you are',
  blocked: 'Location access is off for PingUp. Turn it on in Settings',
  off: 'Turn on your phone’s location to share it',
  failed: 'Couldn’t find your location. Try again near a window',
};
