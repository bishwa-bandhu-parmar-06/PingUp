import { AppState, Platform, type AppStateStatus } from 'react-native';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { notificationsLib } from './notificationsLib';
import { nativeNotify, type CallAction } from './nativeNotify';
import { channelSpecs, clearsOnOpen, REMINDER_DELAY_MS, reminderText, vibrationPattern } from './notifySettingsCore';
import { notifySettings, syncNativeNotify } from './notifySettings';

/**
 * Notifications while PingUp runs (pushes while it's closed are handled natively, see modules/pingup-notify):
 *  - push token → server (FCM), refreshed when Firebase rotates it
 *  - a message that arrives while PingUp is in the background → a notification with the real preview
 *    (the phone decrypted it); in the open app → conversation tone + in-app banner
 *  - conversation tones for incoming / outgoing messages in the open app
 *  - app icon badge: clears when PingUp opens (default) or as chats / calls are viewed
 *  - reminders: one nudge a few hours after you leave unread chats or missed calls
 *  - incoming call while in the background → the ringing call notification; Answer / tap from it
 */

/* ------------------------------ state ------------------------------ */

let viewingChat: string | null = null;
/** the chat screen that's open (its messages are seen as they arrive) */
export function setViewingChat(chatId: string | null) {
  viewingChat = chatId;
  if (chatId) nativeNotify.cancelChat(chatId);
}
export const isViewingChat = (chatId: string) => viewingChat === chatId && AppState.currentState === 'active';

const appActive = () => AppState.currentState === 'active';

/* ------------------------------ tones ------------------------------ */

let toneIn: AudioPlayer | null = null;
let toneOut: AudioPlayer | null = null;
function play(which: 'in' | 'out') {
  if (!notifySettings.get().conversationTones || !appActive()) return;
  try {
    if (which === 'in') toneIn ??= createAudioPlayer(require('../../assets/sounds/tone-in.wav'));
    else toneOut ??= createAudioPlayer(require('../../assets/sounds/tone-out.wav'));
    const p = which === 'in' ? toneIn : toneOut;
    void p?.seekTo(0).then(() => p.play()).catch(() => {});
  } catch {
    // a courtesy sound
  }
}
/** a message I sent went out */
export const playOutgoingTone = () => play('out');

/* ------------------------------ incoming ------------------------------ */

export interface IncomingChatEvent {
  chatId: string;
  kind: 'message' | 'reaction';
  group: boolean;
  /** chat name (group title or the person) */
  title: string;
  /** who wrote / reacted */
  sender: string;
  /** preview: "Hi!", "📷 Photo", "Reacted 👍 to “hi”" */
  text: string;
  muted: boolean;
}

/**
 * A message / reaction for me arrived over the live connection. Returns true when the caller should
 * show its in-app banner (the app is open on another screen).
 */
export function onIncoming(e: IncomingChatEvent): boolean {
  if (e.muted) return false;
  const s = notifySettings.get();
  if (e.kind === 'reaction' && !(e.group ? s.groups.reactions : s.messages.reactions)) return false;
  if (appActive()) {
    play('in');
    return viewingChat !== e.chatId;
  }
  nativeNotify.showChat(e.chatId, e.kind, e.group, e.title, e.sender, e.text);
  return false;
}

/** missed call / status reaction etc. while in the background (in the open app the banner shows it) */
export function onBackgroundEvent(kind: 'missed_call' | 'status_reaction' | 'status_mention' | 'call_event', title: string, text: string, link: string, tag: string, media?: string) {
  if (appActive()) return false;
  if (kind === 'missed_call') nativeNotify.showMissedCall(title, media ?? 'voice');
  else nativeNotify.showSimple(kind, title, text, link, tag);
  return true;
}

/* ------------------------------ calls ------------------------------ */

type RingingCall = { callId: string; chatId: string; media: string; callerId: string; name: string; since: number };
let ringing: RingingCall | null = null;
const RING_MS = 35_000;

/** An incoming call over the live connection: rings in the open app; a call notification when in the background. */
export function onIncomingCall(c: Omit<RingingCall, 'since'>) {
  if (ringing?.callId === c.callId) return;
  ringing = { ...c, since: Date.now() };
  if (appActive()) startRinging();
  else nativeNotify.showCall(c, RING_MS);
}

/** The call stopped ringing (answered, declined, cancelled, timed out). */
export function onCallCleared(callId?: string) {
  if (callId && ringing && ringing.callId !== callId) return;
  ringing = null;
  stopRinging();
  nativeNotify.cancelCall(callId);
}

/** Leaving the app while it rings moves the ringing to the call notification, and back again. */
function moveRinging(active: boolean) {
  if (!ringing) return;
  const left = RING_MS - (Date.now() - ringing.since);
  if (left <= 0) return;
  if (active) {
    nativeNotify.cancelCall(ringing.callId);
    startRinging();
  } else {
    stopRinging();
    const { since: _since, ...c } = ringing;
    nativeNotify.showCall(c, left);
  }
}

/** in the open app: the chosen ringtone + vibration, looping */
export function startRinging() {
  const s = notifySettings.get().calls;
  nativeNotify.playTone(s.ringtone.uri, true, true);
  const v = vibrationPattern(s.vibrate, true);
  if (v.length) nativeNotify.vibrate(v, true);
}
export function stopRinging() {
  nativeNotify.stopTone();
}

/** What a call notification's button asked for (handled once the call reaches the app). */
let pendingAnswer: string | null = null;
export const consumePendingAnswer = (callId: string) => {
  if (pendingAnswer !== callId) return false;
  pendingAnswer = null;
  return true;
};
function handleCallAction(a: CallAction | null) {
  if (!a?.callId) return;
  if (a.action === 'answer') pendingAnswer = a.callId;
  // the server rings this phone again when it connects → the incoming-call screen opens (and answers)
}

/* ------------------------------ badge + reminders ------------------------------ */

let reminderId: string | null = null;
let unreadProbe: () => { unreadChats: number; missedCalls: number } = () => ({ unreadChats: 0, missedCalls: 0 });

async function cancelReminder() {
  const id = reminderId;
  reminderId = null;
  if (id) await notificationsLib()?.cancelScheduledNotificationAsync(id).catch(() => {});
}

async function scheduleReminder() {
  await cancelReminder();
  if (!notifySettings.get().reminders) return;
  const { unreadChats, missedCalls } = unreadProbe();
  const t = reminderText(unreadChats, missedCalls);
  if (!t) return;
  const N = notificationsLib();
  if (!N) return;
  const channelId = channelSpecs(notifySettings.get()).find((c) => c.base === 'other')?.id;
  reminderId = await N.scheduleNotificationAsync({
    content: { title: t.title, body: t.body, data: { type: 'reminder' } },
    trigger: { type: N.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: Math.round(REMINDER_DELAY_MS / 1000), channelId },
  }).catch(() => null);
}

function onAppState(s: AppStateStatus) {
  if (s === 'active' || s === 'background') moveRinging(s === 'active');
  if (s === 'active') {
    void cancelReminder();
    if (clearsOnOpen(notifySettings.get())) {
      nativeNotify.cancelAll();
      void notificationsLib()?.setBadgeCountAsync(0).catch(() => {});
    } else if (viewingChat) {
      nativeNotify.cancelChat(viewingChat);
    }
    handleCallAction(nativeNotify.consumeCallAction());
  } else if (s === 'background') {
    void scheduleReminder();
  }
}

/* ------------------------------ push token ------------------------------ */

type Request = (path: string, opts: { method: string; body: unknown }) => Promise<unknown>;
let tokenSub: { remove(): void } | null = null;
let lastToken: string | null = null;

/**
 * After sign-in: ask for notification permission (Android 13+ shows it once a channel exists), get the
 * FCM token and give it to the server. Without google-services.json in the build there's no token —
 * pushes are off, everything else still works.
 */
export async function registerPush(request: Request): Promise<'ok' | 'denied' | 'unavailable'> {
  if (Platform.OS !== 'android') return 'unavailable';
  syncNativeNotify();
  const Notifications = notificationsLib();
  if (!Notifications) return 'unavailable';
  try {
    const perm = await Notifications.getPermissionsAsync();
    const granted = perm.granted || (perm.canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
    if (!granted) return 'denied';
    const send = async (token: string) => {
      if (!token || token === lastToken) return;
      await request('/users/me/push-token', { method: 'PUT', body: { token } });
      lastToken = token;
    };
    tokenSub?.remove();
    tokenSub = Notifications.addPushTokenListener((t) => void send(String(t.data)).catch(() => {}));
    const t = await Notifications.getDevicePushTokenAsync();
    await send(String(t.data));
    return 'ok';
  } catch {
    return 'unavailable';
  }
}
/** signed out: the server already dropped this device's token with the session */
export function unregisterPush() {
  tokenSub?.remove();
  tokenSub = null;
  lastToken = null;
  nativeNotify.cancelAll();
  void cancelReminder();
}

/* ------------------------------ start ------------------------------ */

let started = false;
/** Once, from the app root. `probe` counts unread chats / missed calls for reminders. */
export function startNotifier(probe: typeof unreadProbe, onAction: (a: CallAction) => void) {
  unreadProbe = probe;
  if (started) return;
  started = true;
  syncNativeNotify();
  AppState.addEventListener('change', onAppState);
  onAppState((AppState.currentState ?? 'active') as AppStateStatus);
  nativeNotify.onCallAction((a) => {
    handleCallAction(a);
    onAction(a);
  });
}
