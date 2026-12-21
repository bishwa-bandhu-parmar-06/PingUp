import { requireOptionalNativeModule } from 'expo';

type NotificationsModule = typeof import('expo-notifications');
let lib: NotificationsModule | null | undefined;

/**
 * expo-notifications, or null in an app built before it was added (its native part is missing, and
 * importing it then throws at load — which would take every screen down with it). Notifications simply
 * stay off until the next `npx expo run:android`.
 */
export function notificationsLib(): NotificationsModule | null {
  if (lib !== undefined) return lib;
  lib = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    if (requireOptionalNativeModule('ExpoPushTokenManager')) lib = require('expo-notifications') as NotificationsModule;
  } catch {
    lib = null;
  }
  return lib;
}
