import { isOAuthRedirect, toSafeRoute } from '@/lib/deepLinks';

/**
 * Every incoming deep link is rewritten to an allow-listed internal route (see lib/deepLinks.ts).
 * The Google Sign-In redirect is the one exception: while the app is open it returns '' so Expo Router
 * stays on the login screen, and expo-web-browser (listening for the same URL) finishes the sign-in.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  try {
    if (isOAuthRedirect(path)) return initial ? '/' : '';
    return toSafeRoute(path);
  } catch {
    return '/';
  }
}
