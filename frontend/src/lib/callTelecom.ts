import { requireOptionalNativeModule } from 'expo';
import type { AudioMode, FocusKind } from './callFocusCore';
import type { TelecomEvent } from './callTelecomCore';

/** modules/pingup-notify: Android Telecom (CallTelecom.kt) and call audio focus (CallFocus.kt).
 *  Absent in Expo Go / tests, or on older builds → harmless no-ops. */
interface Native {
  telecomUpdate?(json: string): void;
  telecomManaged?(): boolean;
  telecomOwnsFocus?(): boolean;
  telecomOtherCall?(): boolean;
  setCallFocusHeld?(held: boolean): void;
  addListener?(event: 'onTelecom', fn: (e: { action: TelecomEvent; key: string }) => void): { remove(): void };
  addListener?(event: 'onCallFocus', fn: (e: { focus: FocusKind; mode: AudioMode }) => void): { remove(): void };
}

const mod = requireOptionalNativeModule<Native>('PingUpNotify');
const none = { remove() {} };

function run<T>(fn: (m: Native) => T | undefined, fallback: T): T {
  if (!mod) return fallback;
  try {
    return fn(mod) ?? fallback;
  } catch {
    return fallback;
  }
}

export const callTelecom = {
  /** the Vaanio call as Telecom should know it (see telecomMessage) */
  update: (json: string) => run((m) => m.telecomUpdate?.(json), undefined),
  /** Telecom runs the current call: it asks for hold itself */
  managed: () => run((m) => m.telecomManaged?.(), false),
  /** also while the call is still being added: Telecom has its audio focus already */
  ownsFocus: () => run((m) => m.telecomOwnsFocus?.() ?? m.telecomManaged?.(), false),
  /** a phone / WhatsApp call is on and answering would hold it */
  otherCallActive: () => run((m) => m.telecomOtherCall?.(), false),
  /** held / resumed because of another app's call: its audio is released meanwhile */
  setFocusHeld: (held: boolean) => run((m) => m.setCallFocusHeld?.(held), undefined),
  onEvent: (fn: (e: { action: TelecomEvent; key: string }) => void) => run((m) => m.addListener?.('onTelecom', fn), none),
  onFocus: (fn: (e: { focus: FocusKind; mode: AudioMode }) => void) => run((m) => m.addListener?.('onCallFocus', fn), none),
};
