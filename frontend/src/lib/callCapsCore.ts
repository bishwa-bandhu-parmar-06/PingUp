/** Which way each call feature works on a phone, from its Android version (API level) and maker (pure,
 *  unit-tested). Mirrors the Build.VERSION gates in modules/pingup-notify; minSdk is 24. */
import { hasAutostartScreen, hasLockScreenPermission, hasSamsungSleep } from './backgroundHelpCore';

export type OemStep = 'autostart' | 'miuiLockScreen' | 'samsungNeverSleep';

export interface CallCaps {
  /** notification channels (8.0+): the call channel's sound / vibration; below, the app's saved settings */
  channels: boolean;
  /** CallRinger starts with the phoneCall foreground type (10+); plain startForeground below */
  typedPhoneCallService: boolean;
  /** FOREGROUND_SERVICE_PHONE_CALL is checked before starting (14+) */
  phoneCallServicePermission: boolean;
  /** starting a foreground service from the background needs the high-priority push exemption (12+) */
  backgroundStartLimits: boolean;
  /** the full-screen call screen needs the user's OK (14+) */
  fullScreenPermission: boolean;
  /** a phone / WhatsApp call holds PingUp's instead of ending it (core-telecom, 9+) */
  telecom: boolean;
  /** CallStyle buttons (12+); older phones get the same buttons as plain actions (NotificationCompat) */
  callStyle: boolean;
  /** the ringtone loops through MediaPlayer on every version (Ringtone.isLooping is 9+ only) */
  ringer: 'mediaPlayer';
  /** if the service can't start (MIUI, Sleeping apps): the ringtone plays directly from the push */
  directRingFallback: true;
  vibrator: 'vibratorManager' | 'vibratorService';
  vibrationUsage: 'vibrationAttributes' | 'audioAttributes' | 'legacyPattern';
  /** transient audio focus: AudioFocusRequest (8.0+) or the old stream call */
  focus: 'request' | 'stream';
  /** over the lock screen: activity setters (8.1+) or window flags */
  overLock: 'activity' | 'windowFlags';
  /** phone settings the person must change by hand for calls while PingUp is closed */
  oemSteps: OemStep[];
}

export function callCapabilities(sdk: number, maker: string): CallCaps {
  const oemSteps: OemStep[] = [];
  if (hasAutostartScreen(maker)) oemSteps.push('autostart');
  if (hasLockScreenPermission(maker)) oemSteps.push('miuiLockScreen');
  if (hasSamsungSleep(maker)) oemSteps.push('samsungNeverSleep');
  return {
    channels: sdk >= 26,
    typedPhoneCallService: sdk >= 29,
    phoneCallServicePermission: sdk >= 34,
    backgroundStartLimits: sdk >= 31,
    fullScreenPermission: sdk >= 34,
    telecom: sdk >= 28,
    callStyle: sdk >= 31,
    ringer: 'mediaPlayer',
    directRingFallback: true,
    vibrator: sdk >= 31 ? 'vibratorManager' : 'vibratorService',
    vibrationUsage: sdk >= 33 ? 'vibrationAttributes' : sdk >= 26 ? 'audioAttributes' : 'legacyPattern',
    focus: sdk >= 26 ? 'request' : 'stream',
    overLock: sdk >= 27 ? 'activity' : 'windowFlags',
    oemSteps,
  };
}
