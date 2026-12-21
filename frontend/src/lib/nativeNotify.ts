import { requireOptionalNativeModule } from 'expo';

/** modules/pingup-notify (Android). Absent in Expo Go / web / tests → every call is a harmless no-op. */
export interface PickedTone { uri: string; title: string }
export interface CallAction { action: 'open' | 'answer'; callId: string; chatId: string; media: string; callerId: string }

interface NativeNotify {
  sync(json: string): void;
  showChat(chatId: string, kind: string, group: boolean, title: string, sender: string, text: string): void;
  showSimple(kind: string, title: string, text: string, link: string, tag: string): void;
  showMissedCall(name: string, media: string): void;
  showCall(json: string, timeoutMs: number): void;
  cancelCall(callId: string | null): void;
  cancelChat(chatId: string): void;
  cancelMissedCalls(): void;
  cancelAll(): void;
  consumeCallAction(): CallAction | null;
  setShowWhenLocked(on: boolean): void;
  canUseFullScreenIntent(): boolean;
  openFullScreenIntentSettings(): void;
  openNotificationSettings(): void;
  toneTitle(uri: string, ringtone: boolean): string;
  pickTone(ringtone: boolean, current: string): Promise<PickedTone | null>;
  importTone(fileUri: string, name: string, mimeType: string, ringtone: boolean): Promise<PickedTone>;
  playTone(uri: string, ringtone: boolean, loop: boolean): void;
  vibrate(pattern: number[], repeat: boolean): void;
  stopTone(): void;
  addListener(event: 'onCallAction', fn: (a: CallAction) => void): { remove(): void };
}

const mod = requireOptionalNativeModule<NativeNotify>('PingUpNotify');

/** Runs `fn` on the native module if it's there (a native build with the module), never throws. */
function call<T>(fn: (m: NativeNotify) => T, fallback: T): T {
  if (!mod) return fallback;
  try {
    return fn(mod);
  } catch {
    return fallback;
  }
}

export const nativeNotify = {
  available: !!mod,
  sync: (json: string) => call((m) => m.sync(json), undefined),
  showChat: (chatId: string, kind: 'message' | 'reaction', group: boolean, title: string, sender: string, text: string) => call((m) => m.showChat(chatId, kind, group, title, sender, text), undefined),
  showSimple: (kind: string, title: string, text: string, link: string, tag: string) => call((m) => m.showSimple(kind, title, text, link, tag), undefined),
  showMissedCall: (name: string, media: string) => call((m) => m.showMissedCall(name, media), undefined),
  showCall: (c: { callId: string; chatId: string; media: string; callerId: string; name: string }, timeoutMs: number) => call((m) => m.showCall(JSON.stringify(c), timeoutMs), undefined),
  cancelCall: (callId?: string) => call((m) => m.cancelCall(callId ?? null), undefined),
  cancelChat: (chatId: string) => call((m) => m.cancelChat(chatId), undefined),
  cancelMissedCalls: () => call((m) => m.cancelMissedCalls(), undefined),
  cancelAll: () => call((m) => m.cancelAll(), undefined),
  consumeCallAction: () => call((m) => m.consumeCallAction(), null),
  onCallAction: (fn: (a: CallAction) => void) => call((m) => m.addListener('onCallAction', fn), { remove() {} }),
  setShowWhenLocked: (on: boolean) => call((m) => m.setShowWhenLocked(on), undefined),
  canUseFullScreenIntent: () => call((m) => m.canUseFullScreenIntent(), true),
  openFullScreenIntentSettings: () => call((m) => m.openFullScreenIntentSettings(), undefined),
  openNotificationSettings: () => call((m) => m.openNotificationSettings(), undefined),
  toneTitle: (uri: string, ringtone: boolean) => call((m) => m.toneTitle(uri, ringtone), ''),
  async pickTone(ringtone: boolean, current: string): Promise<PickedTone | null> {
    if (!mod) throw new Error('unavailable');
    return mod.pickTone(ringtone, current);
  },
  async importTone(fileUri: string, name: string, mimeType: string, ringtone: boolean): Promise<PickedTone> {
    if (!mod) throw new Error('unavailable');
    return mod.importTone(fileUri, name, mimeType, ringtone);
  },
  playTone: (uri: string, ringtone: boolean, loop = false) => call((m) => m.playTone(uri, ringtone, loop), undefined),
  vibrate: (pattern: number[], repeat = false) => call((m) => m.vibrate(pattern, repeat), undefined),
  stopTone: () => call((m) => m.stopTone(), undefined),
};
