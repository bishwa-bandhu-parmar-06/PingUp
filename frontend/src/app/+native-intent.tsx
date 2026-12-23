import { gateRoute, isOAuthRedirect, toSafeRoute } from '@/lib/deepLinks';
import { api, isApiConfigured } from '@/services/api';

/** Rewrites every deep link to an allow-listed internal route; signed-out users land on the splash screen. */
export async function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): Promise<string> {
  try {
    if (isOAuthRedirect(path)) return initial ? '/' : '';
    const route = toSafeRoute(path);
    if (route === '/') return '/';
    const signedIn = isApiConfigured && (await api.hasSession());
    return gateRoute(route, { initial, signedIn });
  } catch {
    return '/';
  }
}
