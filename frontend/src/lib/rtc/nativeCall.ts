import { requireOptionalNativeModule } from 'expo';

/**
 * The call-related parts of modules/pingup-notify (Android): audio routing for calls, and Silence
 * unknown callers for call pushes that arrive while PingUp is closed. Absent in Expo Go / tests →
 * every call is a harmless no-op.
 */
interface NativeCall {
  setCallAudio?(route: 'speaker' | 'earpiece' | 'off'): void;
  setCallSilence?(json: string): void;
  silencedCalls?(): string;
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
  setAudio: (route: 'speaker' | 'earpiece' | 'off') => run((m) => m.setCallAudio?.(route), undefined),
  /** who may ring this phone when PingUp is closed (Silence unknown callers) */
  setSilence: (on: boolean, contacts: readonly string[]) => run((m) => m.setCallSilence?.(JSON.stringify({ on, contacts })), undefined),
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
