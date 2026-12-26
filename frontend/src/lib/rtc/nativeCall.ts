import { requireOptionalNativeModule } from 'expo';

/** The call-related parts of modules/pingup-notify (Android): audio routing for calls, and Silence unknown callers
 *  for call pushes that arrive while Vaanio is closed. Absent in Expo Go / tests → every call is a harmless no-op. */
/** 'auto': loudspeaker unless a headset is connected; 'speaker': loudspeaker even then */
export type CallRoute = 'speaker' | 'auto' | 'earpiece' | 'off';
/** a button on the ongoing-call notification */
export type OngoingAction = 'mute' | 'unmute' | 'hangup';

interface NativeCall {
  setCallAudio?(route: CallRoute): void;
  setCallSilence?(json: string): void;
  silencedCalls?(): string;
  /** ongoing-call foreground service (PingUpCallService): keeps the mic / camera while backgrounded */
  startCallService?(title: string, video: boolean, muted: boolean): void;
  stopCallService?(): void;
  setKeepScreenOn?(on: boolean): void;
  addListener?(event: 'onOngoingCall', fn: (e: { action: OngoingAction }) => void): { remove(): void };
}

const mod = requireOptionalNativeModule<NativeCall>('PingUpNotify');

function run<T>(fn: (m: NativeCall) => T | undefined, fallback: T): T {
  if (!mod) return fallback;
  try {
    return fn(mod) ?? fallback;
  } catch {
    return fallback;
  }
}

export const nativeCall = {
  /** loudspeaker, earpiece (a headset / Bluetooth wins), or back to normal once no call is left */
  setAudio: (route: CallRoute) => run((m) => m.setCallAudio?.(route), undefined),
  /** who may ring this phone when Vaanio is closed (Silence unknown callers) */
  setSilence: (on: boolean, contacts: readonly string[]) => run((m) => m.setCallSilence?.(JSON.stringify({ on, contacts })), undefined),
  /** a call connected: keep its microphone (and camera) working while Vaanio is in the background */
  startService: (title: string, video: boolean, muted = false) => run((m) => m.startCallService?.(title, video, muted), undefined),
  /** Mute / Unmute / Hang up tapped on the ongoing-call notification */
  onOngoing: (fn: (action: OngoingAction) => void): { remove(): void } =>
    run((m) => m.addListener?.('onOngoingCall', (e) => fn(e.action)), { remove: () => {} }),
  /** the call ended: drop the "Ongoing call" notification and the foreground service */
  stopService: () => run((m) => m.stopCallService?.(), undefined),
  /** the phone's screen doesn't turn off by itself (video calls) */
  setKeepScreenOn: (on: boolean) => run((m) => m.setKeepScreenOn?.(on), undefined),
  /** call ids the phone silenced from a push */
  silencedCalls: (): string[] => {
    const raw = run((m) => m.silencedCalls?.(), '[]');
    try {
      const list: unknown = JSON.parse(raw);
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  },
};
