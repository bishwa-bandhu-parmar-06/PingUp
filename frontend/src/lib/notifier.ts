import { withSystemUi } from '@/lib/appLock';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { notificationsLib } from './notificationsLib';
import { nativeNotify, type CallAction, type RingingNotice } from './nativeNotify';
import { channelSpecs, clearsOnOpen, REMINDER_DELAY_MS, reminderText, vibrationPattern } from './notifySettingsCore';
import { notifySettings, syncNativeNotify } from './notifySettings';
import { startAppStateBeacon } from './appStateBeacon';
import { contactsStore } from './contactsStore';
import { ringLeftMs, toneAllowed } from './ringRulesCore';
import { nativeReads } from './bg/readsCore';

/** Notifications while Vaanio runs (pushes while it's closed are handled natively, see modules/pingup-notify). */

/* ------------------------------ state ------------------------------ */

let viewingChat: string | null = null;
/** the chat screen that's open (its messages are seen as they arrive) */
export function setViewingChat(chatId: string | null) {
  viewingChat = chatId;
  if (chatId) nativeNotify.cancelChat(chatId);
}

const appActive = () => AppState.currentState === 'active';

/* ------------------------------ tones ------------------------------ */

let toneIn: AudioPlayer | null = null;
let toneOut: AudioPlayer | null = null;
function play(which: 'in' | 'out') {
  if (!notifySettings.get().conversationTones || !appActive()) return;
  // Silent / Vibrate, Do Not Disturb, or a call (Vaanio's or another app's) going on: no tone
  const state = nativeNotify.soundState();
  if (state && !toneAllowed(state)) return;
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
  /** merges with the push for the same message (the push may come first, or second) */
  messageId?: string;
}

/** A message / reaction for me arrived over the live connection. Returns true when the caller should show its
 *  in-app banner (the app is open on another screen). */
export function onIncoming(e: IncomingChatEvent): boolean {
  if (e.muted) return false;
  const s = notifySettings.get();
  if (e.kind === 'reaction' && !(e.group ? s.groups.reactions : s.messages.reactions)) return false;
  if (appActive()) {
    play('in');
    return viewingChat !== e.chatId;
  }
  nativeNotify.showChat(e.chatId, e.kind, e.group, e.title, e.sender, e.text, e.messageId);
  return false;
}

/** missed call / status reaction etc. while in the background (in the open app the banner shows it) */
export function onBackgroundEvent(kind: 'missed_call' | 'status_reaction' | 'status_mention' | 'call_event', title: string, text: string, link: string, tag: string, media?: string, callId?: string) {
  // Status › Reactions off: no notification and no in-app banner either (true = handled, nothing to show)
  if (kind === 'status_reaction' && !notifySettings.get().status.reactions) return true;
  if (appActive()) return false;
  // callId: the hang-up push reports the same call; it is listed once
  if (kind === 'missed_call') nativeNotify.showMissedCall(title, media ?? 'voice', callId);
  else nativeNotify.showSimple(kind, title, text, link, tag);
  return true;
}

/* ------------------------------ calls ------------------------------ */

/** waiting: it rings during another call — no ringtone in the open app (the call-waiting sheet beeps softly) */
/** until: the server's ring deadline (ringUntil), else 30 s from when it reached the app */
type RingingCall = RingingNotice & { until: number; waiting?: boolean };
let ringing: RingingCall | null = null;

/** An incoming call over the live connection: rings in the open app; a call notification when in the background. */
export function onIncomingCall(c: Omit<RingingCall, 'until'>) {
  if (ringing?.callId === c.callId) return;
  const left = ringLeftMs(c.callId);
  // arrived after the server stopped ringing it: it's a missed call, never rung
  if (left <= 0) return;
  ringing = { ...c, until: Date.now() + left };
  const { waiting: _w, ...notice } = c;
  // already answered from the notification / lock screen: it connects without ringing again
  if (pendingAnswer === c.callId) return;
  if (appActive()) { if (!c.waiting) startRinging(); }
  else nativeNotify.showCall(notice, left);
}

/** The call stopped ringing (answered, declined, cancelled, timed out). */
export function onCallCleared(callId?: string) {
  if (callId && ringing && ringing.callId !== callId) return;
  ringing = null;
  stopRinging();
  if (callId) nativeNotify.callOver(callId);
  else nativeNotify.cancelCall();
}

/** Leaving the app while it rings moves the ringing to the call notification (CallRinger takes it over, also
 *  when the push already showed it), and back again. */
function moveRinging(active: boolean) {
  if (!ringing || pendingAnswer === ringing.callId) return;
  const left = ringing.until - Date.now();
  if (left <= 0) return;
  if (active) {
    // cancel, not callOver: going to the background again must be able to ring it natively; a late push
    // meanwhile only posts the quiet notification (the open app rings)
    nativeNotify.cancelCall(ringing.callId);
    if (!ringing.waiting) startRinging();
  } else {
    stopRinging();
    const { until: _until, waiting: _w, ...c } = ringing;
    nativeNotify.showCall(c, left);
  }
}

/** in the open app: the call channel's ringtone + vibration (as the closed app rings), under the ringer switch
 *  and Do Not Disturb, looping */
export function startRinging() {
  if (ringing && nativeNotify.ringInApp(ringing.callId, ringing.callerId)) return;
  // older native builds: the app's own ringtone setting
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
let pendingAction: CallAction | null = null;
export const consumePendingAnswer = (callId: string) => {
  if (pendingAnswer !== callId) return false;
  pendingAnswer = null;
  pendingAction = null;
  return true;
};
/** Opened by Answer: that call, read before the first screen decides where to go (null: no answer waiting). */
export function launchCallAction(): CallAction | null {
  handleCallAction(nativeNotify.consumeCallAction());
  return pendingAnswer && pendingAction?.callId === pendingAnswer ? pendingAction : null;
}
function handleCallAction(a: CallAction | null) {
  if (!a?.callId) return;
  if (a.action === 'answer') { pendingAnswer = a.callId; pendingAction = a; }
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
  // Answer pressed on the notification: known before the ring moves back into the app (it mustn't ring again)
  if (s === 'active') handleCallAction(nativeNotify.consumeCallAction());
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
    // "Mark as read" tapped on a notification while Vaanio was in the background / closed
    const reads = nativeNotify.consumePendingReads();
    if (reads.length) {
      // the badge keeps them at 0 until the app's state shows them read
      nativeReads.add(reads, Date.now());
      onMarkRead(reads);
    }
    // notifications allowed later in the phone's settings, or the token didn't reach the server (offline)
    void retryPush();
  } else if (s === 'background') {
    void scheduleReminder();
  }
}

/* ------------------------------ push token ------------------------------ */

type Request = (path: string, opts: { method: string; body: unknown }) => Promise<unknown>;
let tokenSub: { remove(): void } | null = null;
let lastToken: string | null = null;
/** signed in: how to reach the server (kept for retries when the app comes back to the foreground) */
let pushRequest: Request | null = null;
let retrying = false;

/** Coming back to the app: register now if permission was granted meanwhile or the last try failed. Never prompts. */
async function retryPush() {
  const request = pushRequest;
  if (!request || lastToken || retrying || Platform.OS !== 'android') return;
  const N = notificationsLib();
  if (!N) return;
  retrying = true;
  try {
    if ((await N.getPermissionsAsync()).granted && pushRequest === request) await registerPush(request);
  } catch {
    // next time
  } finally {
    retrying = false;
  }
}

/** After sign-in: ask for notification permission (Android 13+ shows it once a channel exists), get the FCM token
 *  and give it to the server. */
export async function registerPush(request: Request): Promise<'ok' | 'denied' | 'unavailable'> {
  if (Platform.OS !== 'android') return 'unavailable';
  pushRequest = request;
  syncNativeNotify();
  const Notifications = notificationsLib();
  if (!Notifications) return 'unavailable';
  try {
    const perm = await Notifications.getPermissionsAsync();
    const granted = perm.granted || (perm.canAskAgain && (await withSystemUi(() => Notifications.requestPermissionsAsync())).granted);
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
  pushRequest = null;
  tokenSub?.remove();
  tokenSub = null;
  lastToken = null;
  nativeNotify.cancelAll();
  void cancelReminder();
  lastCallers = '';
  nativeNotify.setCallerNumbers({});
  nativeNotify.setSavedNames({});
}

/** Saved contacts' numbers and names (this phone's address book) → native: DND "calls from contacts", saved names. Never sent. */
let lastCallers = '';
function syncCallerNumbers() {
  const map: Record<string, string> = {};
  const names: Record<string, string> = {};
  for (const r of contactsStore.get().book?.onPingUp ?? []) {
    if (r.number) map[r.user.id] = r.number;
    if (r.contactName.trim()) names[r.user.id] = r.contactName.trim();
  }
  const json = JSON.stringify([map, names]);
  if (json === lastCallers) return;
  lastCallers = json;
  nativeNotify.setCallerNumbers(map);
  nativeNotify.setSavedNames(names);
}

/* ------------------------------ start ------------------------------ */

let started = false;
let onMarkRead: (chatIds: string[]) => void = () => {};
/** Once, from the app root. `probe` counts unread chats / missed calls for reminders; `markRead` gets the chats
 *  marked read from a notification while the app wasn't open. */
export function startNotifier(probe: typeof unreadProbe, onAction: (a: CallAction) => void, markRead?: (chatIds: string[]) => void) {
  unreadProbe = probe;
  if (markRead) onMarkRead = markRead;
  if (started) return;
  started = true;
  startAppStateBeacon();
  syncNativeNotify();
  contactsStore.subscribe(syncCallerNumbers);
  syncCallerNumbers();
  AppState.addEventListener('change', onAppState);
  onAppState((AppState.currentState ?? 'active') as AppStateStatus);
  nativeNotify.onCallAction((a) => {
    handleCallAction(a);
    onAction(a);
  });
}
