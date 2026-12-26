/** Which way each message feature works on a phone, from (Android API level, maker). Mirrors
 *  modules/pingup-notify/.../Caps.kt (tests check both); minSdk is 24. */

export type BadgeMode = 'miui' | 'samsung' | 'number';

export const MUTABLE_REPLY_SDK = 31;
export const SERVICE_LIMIT_SDK = 26;
export const NOTIFY_PERMISSION_SDK = 33;
export const MAX_FAILURES = 2;
export const FAILURE_PAUSE_MS = 30 * 60_000;

export function badgeMode(maker: string): BadgeMode {
  const m = maker.trim().toLowerCase();
  if (m === 'xiaomi' || m === 'redmi' || m === 'poco') return 'miui';
  if (m === 'samsung') return 'samsung';
  return 'number';
}

export interface Capabilities {
  /** launcher badge: Xiaomi's extraNotification count, Samsung's broadcast + setNumber, or setNumber */
  badge: BadgeMode;
  /** the Reply PendingIntent must be FLAG_MUTABLE (RemoteInput writes into it) */
  mutableReply: boolean;
  /** inline reply from the notification (RemoteInput, API 24+) */
  inlineReply: boolean;
  /** a background service start needs the high-priority push / notification-tap allowance; else run in the push */
  serviceStartLimited: boolean;
  /** notifications need the runtime permission */
  notifyPermission: boolean;
  /** MessagingStyle with names (NotificationCompat on every level) */
  messagingStyle: boolean;
}

export function capabilities(sdk: number, maker: string): Capabilities {
  return {
    badge: badgeMode(maker),
    mutableReply: sdk >= MUTABLE_REPLY_SDK,
    inlineReply: sdk >= 24,
    serviceStartLimited: sdk >= SERVICE_LIMIT_SDK,
    notifyPermission: sdk >= NOTIFY_PERMISSION_SDK,
    messagingStyle: true,
  };
}

/** After two failed headless runs in a row (a 2 GB phone), pushes keep the plain text for a while, then try again. */
export const headlessAllowed = (failures: number, sinceLastFailureMs: number) => failures < MAX_FAILURES || sinceLastFailureMs >= FAILURE_PAUSE_MS;

/** how long the in-push fallback waits for JavaScript (longer under 3 GB RAM) */
export const fallbackWaitMs = (lowRam: boolean) => (lowRam ? 9_500 : 8_000);
