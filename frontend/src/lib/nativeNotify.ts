import { requireOptionalNativeModule } from 'expo';
import type { SoundState } from './ringRulesCore';
import { notifyLines } from './notifyLineHooks';

/** modules/pingup-notify (Android). Absent in Expo Go / web / tests → every call is a harmless no-op. */
export interface PickedTone { uri: string; title: string }
export interface PlayUpdateInfo { available: boolean; inProgress: boolean; flexible: boolean; immediate: boolean; status: string; versionCode: number }
export interface PlayInstallState { status: string; downloaded: number; total: number }
export interface CallAction { action: 'open' | 'answer'; callId: string; chatId: string; media: string; callerId: string; /** a group call (callId is the room) */ group?: boolean }
/** The ringing call notification. A group call: callId is the room, name the group (or the caller), caller who's
 *  calling. token: the server's one-call decline token, so Decline works without opening Vaanio. */
export interface RingingNotice { callId: string; chatId: string; media: string; callerId: string; name: string; token?: string; group?: boolean; caller?: string }

interface NativeNotify {
  sync(json: string): void;
  showChat(chatId: string, kind: string, group: boolean, title: string, sender: string, text: string, messageId: string | null): void;
  showSimple(kind: string, title: string, text: string, link: string, tag: string): void;
  showMissedCall(name: string, media: string, callId: string | null): void;
  isRoaming(): boolean;
  showCall(json: string, timeoutMs: number): void;
  cancelCall(callId: string | null): void;
  callOver?(callId: string): void;
  cancelChat(chatId: string): void;
  cancelMissedCalls(): void;
  cancelAll(): void;
  consumePendingReads?(): string[];
  isChatLocked?(chatId: string): boolean;
  setBadgeCounts?(json: string): void;
  replyDone?(chatId: string, sent: boolean): void;
  replyResult?(chatId: string, replyId: string, result: string): void;
  updateChatLines?(chatId: string, messageIds: string[], text: string | null): void;
  consumeReplyDraft?(chatId: string): string;
  bgTaskDone?(): void;
  takeCrashes?(): string;
  setSecureScreen?(on: boolean): void;
  consumeCallAction(): CallAction | null;
  setShowWhenLocked(on: boolean): void;
  hideCallCover?(): void;
  canUseFullScreenIntent(): boolean;
  openFullScreenIntentSettings(): void;
  openNotificationSettings(): void;
  toneTitle(uri: string, ringtone: boolean): string;
  pickTone(ringtone: boolean, current: string): Promise<PickedTone | null>;
  importTone(fileUri: string, name: string, mimeType: string, ringtone: boolean): Promise<PickedTone>;
  playTone(uri: string, ringtone: boolean, loop: boolean): void;
  vibrate(pattern: number[], repeat: boolean): void;
  stopTone(): void;
  ringInApp?(callId: string, callerId: string): boolean;
  soundState?(): SoundState;
  setCallerNumbers?(json: string): void;
  setSavedNames?(json: string): void;
  syncChatShortcuts?(json: string, keep: string[] | null): void;
  checkPlayUpdate?(): Promise<PlayUpdateInfo>;
  startPlayUpdate?(immediate: boolean): Promise<boolean>;
  completePlayUpdate?(): void;
  clearChatShortcuts?(): void;
  addListener(event: 'onCallAction', fn: (a: CallAction) => void): { remove(): void };
  addListener(event: 'onPlayUpdateState', fn: (s: PlayInstallState) => void): { remove(): void };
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
  /** this build can tell roaming apart from mobile data (isRoaming) */
  canDetectRoaming: typeof mod?.isRoaming === 'function',
  sync: (json: string) => call((m) => m.sync(json), undefined),
  showChat: (chatId: string, kind: 'message' | 'reaction', group: boolean, title: string, sender: string, text: string, messageId?: string) => call((m) => m.showChat(chatId, kind, group, title, sender, text, messageId ?? null), undefined),
  showSimple: (kind: string, title: string, text: string, link: string, tag: string) => call((m) => m.showSimple(kind, title, text, link, tag), undefined),
  showMissedCall: (name: string, media: string, callId?: string) => call((m) => m.showMissedCall(name, media, callId ?? null), undefined),
  showCall: (c: RingingNotice, timeoutMs: number) => call((m) => m.showCall(JSON.stringify(c), timeoutMs), undefined),
  cancelCall: (callId?: string) => call((m) => m.cancelCall(callId ?? null), undefined),
  /** answered, declined or over: its alert stops, and one that arrives late doesn't ring */
  callOver: (callId: string) => call((m) => (typeof m.callOver === 'function' ? m.callOver(callId) : m.cancelCall(callId)), undefined),
  cancelChat: (chatId: string) => call((m) => m.cancelChat(chatId), undefined),
  cancelMissedCalls: () => call((m) => m.cancelMissedCalls(), undefined),
  cancelAll: () => call((m) => m.cancelAll(), undefined),
  /** chats the user marked read from a notification's "Mark as read" (read once; [] on older builds) */
  consumePendingReads: (): string[] => call((m) => (typeof m.consumePendingReads === 'function' ? m.consumePendingReads() ?? [] : []), []),
  /** Chat lock as native knows it (what notifications follow); true when unsure, so nothing leaks */
  isChatLocked: (chatId: string): boolean => call((m) => (typeof m.isChatLocked === 'function' ? !!m.isChatLocked(chatId) : true), true),
  /** launcher badge: unread per chat as the app counts it, and chats that never badge */
  setBadgeCounts: (sync: { counts: Record<string, number>; skip: string[] }) => call((m) => m.setBadgeCounts?.(JSON.stringify(sync)), undefined),
  /** a reply typed into a notification: sent (the notification goes) or not (it says so) */
  replyDone: (chatId: string, sent: boolean) => call((m) => m.replyDone?.(chatId, sent), undefined),
  /** one notification reply settled: sent, queued (goes out from the message database: no "not sent") or failed */
  replyResult: (chatId: string, replyId: string, result: 'sent' | 'queued' | 'failed') =>
    call((m) => (typeof m.replyResult === 'function' ? m.replyResult(chatId, replyId, result) : result !== 'queued' ? m.replyDone?.(chatId, result === 'sent') : undefined), undefined),
  /** messages edited (their new preview) or deleted / disappeared (null): their notification lines follow, quietly */
  updateChatLines: (chatId: string, messageIds: string[], text: string | null) => call((m) => m.updateChatLines?.(chatId, messageIds, text), undefined),
  /** a notification reply that couldn't go out, for the message box ('' when none; read once) */
  consumeReplyDraft: (chatId: string): string => call((m) => (typeof m.consumeReplyDraft === 'function' ? m.consumeReplyDraft(chatId) ?? '' : ''), ''),
  /** the background run got through (native pauses runs after repeated failures) */
  bgTaskDone: () => call((m) => m.bgTaskDone?.(), undefined),
  /** why the app stopped since the last call, as JSON (read once; see crashReport.ts) */
  takeCrashes: (): string => call((m) => (typeof m.takeCrashes === 'function' ? m.takeCrashes() : '[]'), '[]'),
  /** App lock: block screenshots / screen recording and blank the Recent-apps preview (FLAG_SECURE) */
  setSecureScreen: (on: boolean) => call((m) => (typeof m.setSecureScreen === 'function' ? m.setSecureScreen(on) : undefined), undefined),
  consumeCallAction: () => call((m) => m.consumeCallAction(), null),
  onCallAction: (fn: (a: CallAction) => void) => call((m) => m.addListener('onCallAction', fn), { remove() {} }),
  /** using mobile data on a roaming network right now (false on Wi-Fi, in Expo Go and tests) */
  isRoaming: () => call((m) => (typeof m.isRoaming === 'function' ? !!m.isRoaming() : false), false),
  setShowWhenLocked: (on: boolean) => call((m) => m.setShowWhenLocked(on), undefined),
  /** the call screen is up: remove the "Connecting call…" cover a locked phone shows instead of the chats */
  hideCallCover: () => call((m) => m.hideCallCover?.(), undefined),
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
  /** the open app rings with the call channel's sound under the ringer switch / DND (false: older build) */
  ringInApp: (callId: string, callerId: string): boolean => call((m) => (typeof m.ringInApp === 'function' ? !!m.ringInApp(callId, callerId) : false), false),
  /** ringer mode, DND, audio mode and calls, for conversation tones (null: not known here) */
  soundState: (): SoundState | null => call((m) => (typeof m.soundState === 'function' ? m.soundState() ?? null : null), null),
  /** { userId: E.164 } of saved contacts, kept on this phone: DND "calls from contacts" for their calls */
  setCallerNumbers: (map: Record<string, string>) => call((m) => m.setCallerNumbers?.(JSON.stringify(map)), undefined),
  /** { userId: name saved in contacts }: notifications and the call screen use these over profile names */
  setSavedNames: (map: Record<string, string>) => call((m) => m.setSavedNames?.(JSON.stringify(map)), undefined),
  /** long-press shortcuts for these chats; chat shortcuts outside `keep` (also pinned ones) are disabled */
  syncChatShortcuts: (list: { id: string; label: string; uri: string; launcher?: false }[], keep: string[] | null) => call((m) => m.syncChatShortcuts?.(JSON.stringify(list), keep), undefined),
  /** Google Play in-app updates: null when this build or install can't use them (dev / sideloaded) */
  async checkPlayUpdate(): Promise<PlayUpdateInfo | null> {
    if (typeof mod?.checkPlayUpdate !== 'function') return null;
    try { return await mod.checkPlayUpdate(); } catch { return null; }
  },
  /** true: the person accepted Play's update screen; null: Play couldn't start it */
  async startPlayUpdate(immediate: boolean): Promise<boolean | null> {
    if (typeof mod?.startPlayUpdate !== 'function') return null;
    try { return await mod.startPlayUpdate(immediate); } catch { return null; }
  },
  completePlayUpdate: () => call((m) => m.completePlayUpdate?.(), undefined),
  onPlayUpdateState: (fn: (s: PlayInstallState) => void) => call((m) => m.addListener('onPlayUpdateState', fn), { remove() {} }),
  /** logout: every chat shortcut stops working */
  clearChatShortcuts: () => call((m) => m.clearChatShortcuts?.(), undefined),
};

// secure.ts reports edits and deletes here (it has no native imports)
notifyLines.bind((chatId, ids, text) => nativeNotify.updateChatLines(chatId, ids, text));
