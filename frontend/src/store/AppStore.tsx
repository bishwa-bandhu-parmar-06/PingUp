import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { contactLabel, locationLabel, type SharedContact, type SharedLocation } from '@/lib/shareCards';
import { Image as RNImage, AppState as RNAppState } from 'react-native';
import { envIce } from '@/lib/rtc/ice';
import type { UploadQuality } from '@/lib/dataSettingsCore';
import { offlineMessage, isOffline, requireOnline, setConnectivity } from '@/lib/connectivity';
import { contactIds, firstName, getPerson, PLACEHOLDER_NAME, savedNameOf } from '@/data/people';
import { noteRequestChats } from '@/lib/messageRequests';
import type { ActiveCall, Banner, CallLog, Chat, ChatId, LinkPreview, Message, MessageId, MessageStatus, PrivacyKey, PrivacyLevel, QuotedMessage, UserId } from '@/data/types';
import { noteCallsDeleted } from '@/lib/callDeletions';
import { callPreviewKind, latestCallByChat } from '@/lib/chatCallCore';
import { cancelChatDeliveries, cancelDeliveries, flightKey } from '@/lib/deliveries';
import { createRateLimiter } from '@/lib/rateLimit';
import { LIMITS, sanitizeAbout, sanitizeGroupName, sanitizeMessage, sanitizeName, sanitizeText } from '@/lib/validation';
import { api as apiClient, isApiConfigured } from '@/services/api';
import { t } from '@/i18n';
// status archive + scheduled list hooks for live.ts
import '@/lib/statusWire';
import '@/lib/scheduledStore';
import { sockets } from '@/services/socket';
import { clockTime, formatStamp } from '@/services/api/mappers';
import { contactsStore } from '@/lib/contactsStore';
import { bootContacts, warmContacts } from '@/lib/useContacts';
import { markChatsCleared } from '@/lib/clearedChats';
import { aboutCacheKey } from '@/lib/aboutList';
import { getBackupManager } from '@/lib/backup/device';
import { backupPrompts } from '@/lib/backup/prompts';
import { runSelfTicks } from './selfTicks';
import { fallbackImage, prepareImage } from '@/lib/imagePrep';
import { ApiError } from '@/services/api/client';
import { transfers, withTimeout } from '@/lib/transfers';

import { mockTransport, type MessageTransport } from '@/services/transport';
import { linksIn } from '@/lib/chatMedia';
import { nowMs } from '@/lib/time';
import { defaultToSeconds, lastShown, nextExpiry, timerLabel, timerNoticeText, visibleMessages } from '@/lib/disappearing';
import { createLiveSync, type ChatActionName, type IceServer, type LiveSync, type NewGroupOptions, type NumberLookup, type StatusAudience, type StatusPost } from './live';
import { getCatalog, getMediaStore, log, setMediaAck, storageSupported } from '@/lib/storage/expo';
import { deviceSecureDeps, getMessageDb } from '@/lib/e2ee/device';
import { chatListStore } from '@/lib/chatListStore';
import { chatFocus } from '@/lib/chatExtras';
import { chatLock } from '@/lib/chatLock';
import { notificationFor } from '@/lib/chatLockCore';
import { createPersister } from './persist';
import { saveReceivedToGallery } from '@/lib/gallery';
import { cancelMessageReminders } from '@/lib/messageReminders';
import { reminderHooks } from '@/lib/reminderHooks';
import { onBackgroundEvent, onCallCleared, onIncoming, onIncomingCall, playOutgoingTone, registerPush, startNotifier, unregisterPush } from '@/lib/notifier';
import { nativeNotify } from '@/lib/nativeNotify';
import { bgRuntime } from '@/lib/bg/runtime';
import { noticeId } from '@/lib/bg/noticeCore';
import { groupCall } from '@/lib/groupCall';
import { waitingChoice } from '@/lib/callWaiting';
import { appLockSession } from '@/lib/appLock';
import { messagePreview } from '@/lib/notifySettingsCore';
import { appUpdate } from '@/lib/appUpdate';
import { peersCanRead } from '@/lib/appUpdateCore';
import { groupInviteUrl } from '@/lib/profileLink';
import { isMutedNow, muteSecondsLeft, nextMuteEnd } from '@/lib/muteUntil';
import { buildPoll } from '@/lib/polls';
import { countdown, slowModeWait } from '@/lib/messageExtras';
import { setSessionOwner } from '@/lib/sessionOwner';
import { slowMode } from '@/lib/slowModeStore';
import { mentionsEveryone, nameMentions, plainPreview } from '@/lib/textFormat';
import { readTickColors, type ReadTickColor } from '@/theme';
import { createRenderBatcher } from './renderBatch';
import { MAX_PINNED, canPin, chatFlagsSnapshot, initialState, pendingMessages, reducer, type Action, type AppState, type CallPrefs, type ChatFlags, type DisappearingTimer, type SettingKey } from './reducer';

/** Resizing a photo must finish within this (else the original is sent). */
const PREPARE_TIMEOUT_MS = 20_000;
/** settings that live on this phone only (read receipts are on the account) */
const LOCAL_SETTINGS = ['silenceUnknown', 'hideTyping'] as const;

export type { AppState, DisappearingTimer, SettingKey } from './reducer';

/* ------------------------------------------------------------------ */
/* Context API                                                          */
/* ------------------------------------------------------------------ */
export interface Api {
  state: AppState;
  /** Returns false (and toasts why) if the message was rejected: empty, blocked or rate-limited. */
  sendMessage: (chatId: ChatId, text: string, replyTo?: QuotedMessage, extras?: TextExtras) => boolean;
  /** Message request › Accept */
  acceptRequest: (chatId: ChatId) => Promise<boolean>;
  /** Attach › Poll: a question with 2–12 options, end-to-end encrypted like any message. False (and why) if not sent. */
  sendPoll: (chatId: ChatId, question: string, options: string[], multi: boolean) => boolean;
  /** a phone-book card / a one-time location pin, end-to-end encrypted like text */
  sendContact: (chatId: ChatId, contact: SharedContact) => boolean;
  sendLocation: (chatId: ChatId, location: SharedLocation) => boolean;
  /** Send a photo or voice note (uploads first in live mode; works offline — queued like text). */
  sendMedia: (chatId: ChatId, input: MediaInput) => boolean;
  /** Several photos at once (the multi-select preview): shown at once, compressed + sent in order. */
  sendMediaBatch: (chatId: ChatId, inputs: MediaInput[]) => boolean;
  /** A photo / file whose upload failed: try again (the phone still has it). */
  retrySend: (chatId: ChatId, id: MessageId) => void;
  /** Profile photo: upload a cropped square (live). Resolves false on failure (the reason is toasted). */
  /** size: the photo's pixel size when known (not square → the centred square is used) */
  setAvatar: (uri: string, size?: { width?: number; height?: number }) => Promise<boolean>;
  /** set a group's icon (group admins, or anyone when the group allows it) */
  setGroupIcon: (chatId: ChatId, uri: string, size?: { width?: number; height?: number }) => Promise<boolean>;
  removeAvatar: () => Promise<boolean>;
  /** Set only the About (WhatsApp's About screen). Resolves false if it couldn't be saved. */
  setAbout: (text: string) => Promise<boolean>;
  aboutHistory: () => Promise<{ id: string; text: string; usedAt: string }[]>;
  deleteAbout: (id: string) => Promise<void>;
  clearAbouts: () => Promise<void>;
  react: (chatId: ChatId, id: MessageId, emoji: string) => void;
  toggleStar: (chatId: ChatId, id: MessageId) => void;
  /** voice note transcript made on this phone (undefined removes it) */
  setTranscript: (chatId: ChatId, id: MessageId, transcript: Message['transcript']) => void;
  editMessage: (chatId: ChatId, id: MessageId, text: string) => void;
  /** Keep in chat / un-keep a disappearing message (synced to everyone in the chat) */
  keepMessage: (chatId: ChatId, id: MessageId, keep: boolean) => Promise<boolean>;
  deleteMessage: (chatId: ChatId, id: MessageId, forEveryone: boolean) => void;
  /** a view-once photo was looked at: mark it opened and remove the file from this phone */
  /** when it shows, so closing the app can't make it openable again; the viewer deletes the file as it closes */
  markViewOnceOpened: (chatId: ChatId, id: MessageId) => void;
  vote: (chatId: ChatId, id: MessageId, optionId: string) => void;
  /** Everything unread in this chat is read, also what isn't loaded yet. Safe to call again and again. */
  markRead: (chatId: ChatId) => void;
  markAllRead: () => void;
  /** Resolves to the new group's id (null if the server refused — the reason is toasted). */
  createGroup: (title: string, description: string, memberIds: string[], opts?: NewGroupOptions & { iconUri?: string; iconSize?: { width?: number; height?: number } }) => Promise<ChatId | null>;
  /** Run a group call against the server; failures are toasted (server reason) and resolve null. */
  groupAction: <T>(run: (l: LiveSync) => Promise<T>, failMsg?: string) => Promise<T | null>;
  /** Demo only (sync): the id of the 1-to-1 chat with this person, creating it if needed. */
  openDirectChat: (personId: UserId) => ChatId;
  /** Both modes: open (or create, on the server in live mode) the 1-to-1 chat with this person. */
  openChatWith: (personId: UserId) => Promise<ChatId | null>;
  /** A chat screen opened: load its history from the server (no-op in demo mode). */
  openChat: (chatId: ChatId) => void;
  /** Scrolled to the top of a chat: load the previous page (live mode). */
  loadOlder: (chatId: ChatId) => void;
  /** Search in this chat: its whole history on this phone, newest first (at most 200) */
  searchChat: (chatId: ChatId, query: string) => Promise<Message[]>;
  /** Every photo, video, voice note, file and link of this chat on this phone, newest first */
  chatMedia: (chatId: ChatId) => Promise<Message[]>;
  /** Load history until this message is in `state` (false: it isn't on this phone) */
  loadUntil: (chatId: ChatId, messageId: MessageId) => Promise<boolean>;
  /** I'm typing in this chat (throttled; live mode only). */
  typing: (chatId: ChatId) => void;
  /** Find people on Vaanio by name / @username (live mode; demo searches the mock contacts). */
  searchUsers: (q: string) => Promise<UserId[]>;
  /** Live mode: is this one typed phone number on Vaanio? (null in demo mode) */
  lookupNumber: (raw: string) => Promise<NumberLookup | null>;
  /** Mute one chat until `until` (epoch ms), or null = Always (8 hours / 1 week / Always picker). */
  muteChat: (chatId: ChatId, until: number | null) => void;
  toggleBlock: (personId: UserId) => void;
  setOnline: (online: boolean) => void;
  setReadTick: (v: ReadTickColor) => void;
  setDisappearing: (v: DisappearingTimer) => void;
  /** this chat's disappearing-messages timer (seconds; 0 = off). Resolves false when it couldn't be changed. */
  setChatTimer: (chatId: ChatId, seconds: number) => Promise<boolean>;
  setSetting: (k: SettingKey, v: boolean) => void;
  setPrivacy: (k: PrivacyKey, v: PrivacyLevel) => void;
  setProfile: (name: string, about: string) => void;
  viewStatus: (id: string) => void;
  /** Like/react to someone's status (null removes it). A reaction is also delivered to their chat. */
  reactStatus: (statusId: string, emoji: string | null) => void;
  /** True when the reply is really on its way (sent, or queued offline); else the reason is toasted */
  replyStatus: (statusId: string, text: string) => Promise<boolean>;
  toggleMuteStatus: (personId: UserId) => void;
  /** live: post a text or photo status (resolves false if it failed — the reason is toasted) */
  postStatus: (input: StatusInput) => Promise<boolean>;
  /** who sees my statuses (live only; null = couldn't load / demo) */
  getStatusAudience: () => Promise<StatusAudience | null>;
  setStatusAudience: (next: { audience: StatusAudience['audience']; except?: UserId[]; only?: UserId[] }) => Promise<StatusAudience | null>;
  /** my close friends list (live only; null = couldn't load / demo) */
  getCloseFriends: () => Promise<UserId[] | null>;
  setCloseFriends: (userIds: UserId[]) => Promise<UserId[] | null>;
  /** True when it's deleted (or queued offline); else the reason is toasted and it's shown again */
  deleteStatus: (id: string) => Promise<boolean>;
  /** live: refresh the Updates feed / load who viewed one of my statuses */
  refreshStatuses: () => void;
  loadViewers: (statusId: string) => void;
  /** Mock "someone reacted to my status" event (server push in the real app). */
  simulateStatusReaction: (personId: UserId, emoji: string) => void;
  seenStatusReactions: () => void;
  setCall: (call: ActiveCall | null) => void;
  /** Google sign-in: whether the one-time "add your mobile number" step is still pending */
  setNeedsMobileSetup: (value: boolean) => void;
  /** DPDP consent: the current Terms / Privacy Policy still need accepting (Google sign-up, updated terms) */
  setNeedsConsent: (value: boolean) => void;
  /** "Message yourself" chat (created on first use) */
  openSelfChat: () => Promise<ChatId | null>;
  /** Forward messages to up to 5 chats (stored files are reused, never re-uploaded) */
  forwardMessages: (fromChatId: ChatId, ids: MessageId[], toChatIds: ChatId[]) => Promise<boolean>;
  setCallPrefs: (prefs: Partial<CallPrefs>) => void;
  /** in-call controls (consented recording, screen share, low data) */
  callControls: {
    /** changes each time the live connection is created (0: none yet): effects that use the ports below depend on it */
    ready: number;
    /** my user id, once signed in ('' before); from the stored session at start, so it works offline */
    myId: string;
    /** the stored session has been read (until then '' myId doesn't mean signed out) */
    sessionChecked: boolean;
    shareScreen: (active: boolean) => Promise<boolean>;
    startRecording: (mode: 'manual' | 'auto') => Promise<boolean>;
    stopRecording: () => void;
    declineRecording: () => void;
    setMediaState: (video: boolean, lowData: boolean) => void;
    iceServers: () => Promise<IceServer[]>;
    /** the server offers a TURN relay (null: couldn't ask, e.g. offline) */
    hasRelay: () => Promise<boolean | null>;
    signal: Pick<LiveSync, 'sendSignal' | 'onSignal'> | null;
    /** group calls, call links, scheduled calls (null offline / demo) */
    group: LiveSync['groupPort'] | null;
    /** Add participant: the 1-to-1 call becomes a group call and these people are rung; false if it couldn't (toasted) */
    addPeople: (userIds: UserId[]) => Promise<boolean>;
    /** the media host moves a call that became a group call into its room (null in demo) */
    onCallMoved: LiveSync['onCallMoved'] | null;
    /** call waiting: answer the waiting call (current one on hold, or ended); hold / resume; swap; end the held call */
    answerWaiting: (callId: string, how: 'hold' | 'end') => Promise<boolean>;
    hold: (held: boolean) => Promise<boolean>;
    swap: () => Promise<boolean>;
    endHeld: () => void;
    /** "Hold & accept" during a group call: the room keeps my place on hold while I answer */
    holdGroupAndAnswer: (callId: string) => Promise<boolean>;
    /** back to the held group call; my live 1-to-1 call goes on hold */
    returnToGroup: () => Promise<boolean>;
    /** merge: the waiting call (or my 1-to-1 call, group call on hold) joins my group call */
    mergeIntoGroup: (callId: string) => Promise<boolean>;
  };
  /** live calls (resolve false when the call couldn't start / be answered — the reason is toasted) */
  placeCall: (personId: UserId, media: 'voice' | 'video', group?: { chatId: ChatId }) => Promise<boolean>;
  acceptCall: (callId: string) => Promise<boolean>;
  declineCall: (callId: string) => void;
  endCall: () => void;
  clearCallLogs: () => void;
  refreshCalls: () => void;
  /** chat list + local previews again (after a chat backup was restored) */
  reloadChats: () => Promise<void>;
  showBanner: (b: Omit<Banner, 'id'>) => void;
  dismissBanner: () => void;
  /** Show a toast; with `action` it becomes a snackbar with a button (e.g. Undo) and stays a little longer. */
  toast: (text: string, action?: ToastAction) => void;
  runToastAction: () => void;
  /* chat-list management — every action takes a list of ids (multi-select) */
  archiveChats: (ids: ChatId[], archived: boolean) => void;
  /** Returns false (and explains) when pinning would exceed the pin limit. */
  pinChats: (ids: ChatId[], pinned: boolean) => boolean;
  muteChats: (ids: ChatId[], muted: boolean) => void;
  markChats: (ids: ChatId[], read: boolean) => void;
  favoriteChats: (ids: ChatId[], favorite: boolean) => void;
  deleteChats: (ids: ChatId[]) => void;
  clearChat: (chatId: ChatId, keepStarred: boolean) => void;
  /** Settings › Chats › Chat history › Clear all chats (one toast for all of them) */
  clearChats: (ids: ChatId[], keepStarred: boolean) => void;
  /** Chat history › Export chat: every message of the chat on this phone, oldest first */
  chatHistory: (chatId: ChatId) => Promise<Message[]>;
  exitGroup: (chatId: ChatId) => void;
  setKeepArchived: (v: boolean) => void;
  /** End-to-end encryption on this phone: security codes (null in demo mode) */
  security: LiveSync['security'];
}

export interface MediaInput {
  kind: 'image' | 'video' | 'voice' | 'document';
  /** documents: the original file name */
  fileName?: string;
  /** file:// (or content://) uri on this phone */
  uri: string;
  mimeType: string;
  width?: number;
  height?: number;
  durationSec?: number;
  caption?: string;
  /** photos: send close to the original quality (the "HD" toggle) */
  hd?: boolean;
  /** photos: Standard / HD / Original (wins over `hd`) */
  quality?: UploadQuality;
  /** photos / videos: the receiver can open it once */
  viewOnce?: boolean;
  /** video: tiny first-frame JPEG (data: URI) */
  thumb?: string;
  /** video sent as a GIF (no sound, loops) */
  gif?: boolean;
  /** a sticker (already 512 px WebP / GIF): sent as it is, shown without a bubble */
  sticker?: { pack?: string };
  /** sent from a broadcast list */
  broadcastId?: string;
}

/** Extras a text message can carry */
export interface TextExtras { linkPreview?: LinkPreview; broadcastId?: string }

/** Most photos one send can carry (the server allows 30 uploads a minute). */
export const MAX_BATCH_PHOTOS = 30;

export type StatusInput = StatusPost;

export interface ToastAction {
  label: string;
  onPress: () => void;
}


/** List flag → the /chats/actions verbs that set it on / off (used to sync an Undo to the server). */
const FLAG_ACTIONS = {
  archived: ['archive', 'unarchive'],
  pinned: ['pin', 'unpin'],
  muted: ['mute', 'unmute'],
  favorite: ['favorite', 'unfavorite'],
} as const satisfies Record<string, readonly [ChatActionName, ChatActionName]>;

const Ctx = createContext<Api | null>(null);
/** The little that ticks and message bodies need. Unlike useApp() it doesn't change on every event, so they don't
 *  all redraw when someone types or a message arrives elsewhere. */
type BubbleApp = Pick<AppState, 'readTick'> & Pick<Api, 'retrySend' | 'toast'>;
const BubbleCtx = createContext<BubbleApp | null>(null);

// 1 message / 250 ms and at most 12 per 10 s per chat — stops double taps & flooding.
const sendLimiter = createRateLimiter({ max: 12, windowMs: 10_000, minGapMs: 250 });

/** After sign-in: keep / restore this account's chats and guard against other accounts' backups (never restored;
 *  removed now or after 24 hours). Prompts are shown by <BackupPrompts/>. */
async function checkBackups(myId: string, reloadChats: () => Promise<void>, toast: (t: string) => void) {
  const mgr = getBackupManager();
  if (!mgr) return;
  try {
    const r = await mgr.onSignedIn(myId);
    if (r.foreign.length) backupPrompts.push({ kind: 'foreign', owner: myId, backups: r.foreign });
    if (r.own === 'restored') {
      log.event('backup_restored');
      await reloadChats().catch(() => {});
      if (r.restoredCount) toast(t('store.restoredBackup', { count: r.restoredCount }));
    } else if (r.own === 'needs_passphrase' && r.backupAt) {
      backupPrompts.push({ kind: 'restore', owner: myId, backupAt: r.backupAt });
    }
    if (r.own !== 'needs_passphrase') await mgr.autoBackupIfDue(myId);
  } catch (e) {
    log.warn('backup_check_failed', { err: e });
  }
}

export function AppProvider({ children, transport = mockTransport }: { children: React.ReactNode; transport?: MessageTransport }) {
  const [state, setState] = useState(() => initialState({ live: isApiConfigured }));
  const stateRef = useRef(state);
  /** E2EE: the phone's database is the source of truth for history. Every action also runs through the (pure)
   *  reducer on a shadow copy so exactly what changed is written to SQLite, in order. */
  const shadow = useRef(state);
  const persister = useMemo(
    () => (isApiConfigured && storageSupported ? createPersister(getMessageDb(), (e) => log.warn('local_db_write_failed', { err: e })) : null),
    [],
  );
  // React shows the shadow copy: a burst of sync actions is one redraw, not one per message
  const render = useMemo(() => createRenderBatcher<AppState>(setState), []);
  useEffect(() => () => render.cancel(), [render]);
  const dispatch = useCallback((a: Action) => {
    const prev = shadow.current;
    const next = reducer(prev, a);
    shadow.current = next;
    persister?.apply(a, prev, next);
    if (next !== prev) render.push(a.type, next);
  }, [persister, render]);
  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => noteRequestChats(state.chats, (id) => !!savedNameOf(id)), [state.chats]);
  /** Live mode (EXPO_PUBLIC_API_URL set): sync with the Vaanio API; null = offline demo */
  const liveRef = useRef<LiveSync | null>(null);
  const [liveReady, setLiveReady] = useState(0);
  const [myId, setMyId] = useState('');
  const [sessionChecked, setSessionChecked] = useState(false);
  const toastRef = useRef<(t: string) => void>(() => {});
  const bannerRef = useRef<(b: Omit<Banner, 'id'>) => void>(() => {});
  useEffect(() => {
    if (!state.live) return;
    const live = createLiveSync({
      api: apiClient, sockets, dispatch, getState: () => shadow.current, toast: (t) => toastRef.current(t),
      peersCanRead: () => peersCanRead(appUpdate.get().info ?? { minimum: appUpdate.lastMinimum() }),
      // in the background a missed call / status reaction becomes a phone notification instead of a banner
      notify: (b) => {
        const kind = b.href === '/calls' ? 'missed_call' : b.href === '/my-status' ? 'status_reaction' : null;
        if (kind && onBackgroundEvent(kind, b.title, b.body, b.href!.slice(1), b.tag ?? `${kind}:${b.personId}`, b.media === 'video' || (!b.media && /video/i.test(b.body)) ? 'video' : 'voice', b.callId)) return;
        bannerRef.current(b);
      },
      // a new message / reaction: conversation tone + banner in the open app, a notification in the background
      onIncoming: (e) => {
        const s = stateRef.current;
        const chat = s.chats.find((c) => c.id === e.chatId);
        if (!chat) return;
        const group = chat.type === 'group';
        const sender = getPerson(e.from).name;
        const title = group ? chat.title : sender;
        const text = e.kind === 'reaction'
          ? t('store.reactedToMessage', { emoji: e.emoji ?? '', text: messagePreview(e.message.kind, e.message.text, e.message.caption).slice(0, 40) })
          : messagePreview(e.message.kind, e.message.kind === 'poll' ? e.message.poll?.question : e.message.kind === 'contact' ? contactLabel(e.message.contact) : e.message.text, e.message.caption, e.message.viewOnce);
        // an admin's @everyone gets through a muted group, like a mention
        const banner = onIncoming({ chatId: e.chatId, kind: e.kind, group, title, sender, text, muted: isMutedNow(chat, nowMs()) && !e.mention, messageId: noticeId(e) });
        if (banner) bannerRef.current({ personId: e.from, chatId: e.chatId, title: group ? `${sender} · ${chat.title}` : sender, body: text, href: `/chat/${e.chatId}` });
      },
      media: getMediaStore(), log,
      // end-to-end encryption (the server refuses plaintext); not on web (no Keystore / private files)
      secure: storageSupported ? deviceSecureDeps(apiClient) : undefined,
      // contacts: cached copy at once, quiet refresh if allowed and old
      onLocalReady: warmContacts,
      onSignedIn: (myId) => {
        setMyId(myId);
        setSessionOwner(myId);
        void chatListStore.setOwner(myId);
        void bootContacts().catch(() => {});
        // push notifications (FCM): permission + this phone's token → server
        void registerPush((path, opts) => apiClient.request(path, opts as never));
        // About history (kept on the server) → this phone's copy, so the About screen is current at once
        void live.aboutHistory().then((items) => getCatalog().setPref(aboutCacheKey(getPerson('me').username), JSON.stringify(items))).catch(() => {});
        void checkBackups(myId, () => live.reloadChats(), (t) => toastRef.current(t));
      },
      onSignedOut: () => { setMyId(''); void chatListStore.setOwner(undefined); contactsStore.reset(); backupPrompts.clear(); unregisterPush(); void cancelMessageReminders(); },
      // Settings › Chats › Media visibility: new photos / videos into the gallery's Vaanio album
      onMediaReceived: (m, uri) => { void saveReceivedToGallery(m, uri); },
      // a phone that can't resize in time sends the original — with its location / camera details cut out
      prepareMedia: async (m) => {
        const media = m.media!;
        const pick = { uri: media.localUri!, width: media.width, height: media.height, mimeType: media.mimeType };
        const p = await withTimeout(prepareImage(pick, m.prepare ?? 'standard'), PREPARE_TIMEOUT_MS)
          .catch(() => fallbackImage({ ...pick, width: pick.width ?? 0, height: pick.height ?? 0 }));
        return { ...media, localUri: p.uri, width: p.width || media.width, height: p.height || media.height, mimeType: p.mimeType };
      },
      // changes made offline (chat flags, block, settings, profile, statuses) survive a restart
      pendingStore: storageSupported
        ? { load: (id) => getCatalog().getPref(`pendingOps:${id}`), save: (id, json) => getCatalog().setPref(`pendingOps:${id}`, json) }
        : undefined,
    });
    liveRef.current = live;
    // a headless run (Vaanio was closed) stops; background work uses this layer from now on
    const detachRuntime = bgRuntime.attachApp({ live, dispatch, getState: () => shadow.current, flush: () => persister?.flush() ?? Promise.resolve(), app: true });
    // children's effects run before this one: tell the call hosts the connection exists now
    setLiveReady((n) => n + 1); // eslint-disable-line react-hooks/set-state-in-effect
    setMediaAck(live.ackDownloaded);
    const unbind = live.bind();
    // already signed in at start (even offline / server asleep): hosts start now, lists belong to this account
    void apiClient.currentUserId().then((id) => {
      if (!id) return;
      setMyId((cur) => cur || id);
      setSessionOwner(id);
      return chatListStore.setOwner(id, true);
    }).catch(() => {}).finally(() => setSessionChecked(true));
    // back in front: reconnect and send what waited at once
    const front = RNAppState.addEventListener('change', (s) => { if (s === 'active') live.wake(); });
    return () => { front.remove(); unbind(); detachRuntime(); setMediaAck(() => {}); liveRef.current = null; };
  }, [state.live, dispatch, persister]);
  // 1-to-1 chats show the name I saved in my phonebook (like WhatsApp), as soon as contacts load
  useEffect(() => {
    const rename = () => {
      for (const c of stateRef.current.chats) {
        if (c.type !== 'direct' || c.isSelf) continue;
        const saved = savedNameOf(c.avatarId);
        if (saved && saved !== c.title) dispatch({ type: 'UPDATE_CHAT', chatId: c.id, patch: { title: saved } });
      }
    };
    let last = contactsStore.get().book;
    return contactsStore.subscribe(() => {
      const book = contactsStore.get().book;
      if (book !== last) { last = book; rename(); }
    });
  }, [dispatch]);
  // chat backups: another account's backup whose 24 hours are up is deleted on every launch, and a due
  // automatic backup runs when the app goes to the background
  useEffect(() => {
    const mgr = getBackupManager();
    if (!mgr || !isApiConfigured) return;
    void mgr.purgeExpired().catch((e) => log.warn('backup_purge_failed', { err: e }));
    const sub = RNAppState.addEventListener('change', (s) => {
      if (s !== 'background') return;
      // also here, so another account's backup doesn't outlive its 24 hours while the app stays alive
      void mgr.purgeExpired().catch((e) => log.warn('backup_purge_failed', { err: e }));
      void apiClient.currentUserId().then((id) => (id ? mgr.autoBackupIfDue(id) : false)).catch((e) => log.warn('backup_auto_failed', { err: e }));
    });
    return () => sub.remove();
  }, []);
  // Expired disappearing messages are deleted from this phone on launch, on return to the app, at the next expiry
  // and once a minute.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const sweep = async () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      const t = nowMs();
      dispatch({ type: 'EXPIRE', now: t });
      const l = liveRef.current;
      await l?.purgeExpired().catch((e) => { log.warn('disappearing_purge_failed', { err: e }); return 0; });
      if (stopped) return;
      const soonest = [nextExpiry(Object.values(stateRef.current.messages), nowMs()), await l?.nextExpiry().catch(() => undefined)]
        .filter((x): x is number => typeof x === 'number')
        .reduce<number | undefined>((a, b) => (a === undefined || b < a ? b : a), undefined);
      const wait = soonest === undefined ? 60_000 : Math.min(60_000, Math.max(1_000, soonest - nowMs() + 250));
      if (!stopped) timer = setTimeout(() => void sweep(), wait);
    };
    void sweep();
    const sub = RNAppState.addEventListener('change', (s) => { if (s === 'active') void sweep(); });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      sub.remove();
    };
  }, [dispatch, state.live]);
  // call settings are saved on this phone (SQLite prefs)
  useEffect(() => {
    void getCatalog().getPref('callPrefs').then((v) => {
      if (v) dispatch({ type: 'SET_CALL_PREFS', prefs: JSON.parse(v) as Partial<CallPrefs> });
    }).catch(() => {});
    // Privacy switches kept on this phone (Silence unknown callers, Hide typing indicator)
    void getCatalog().getPref('localSettings').then((v) => {
      const saved = v ? (JSON.parse(v) as Record<string, unknown>) : {};
      for (const key of LOCAL_SETTINGS) if (typeof saved[key] === 'boolean') dispatch({ type: 'SET_SETTING', key, value: saved[key] as boolean });
    }).catch(() => {});
    void getCatalog().getPref('readTick').then((v) => {
      if (v && Object.hasOwn(readTickColors, v)) dispatch({ type: 'SET_READ_TICK', value: v as ReadTickColor });
    }).catch(() => {});
    // again after signing in or out: that resets the state to its defaults
  }, [dispatch, myId]);
  /** in-flight deliveries → cancel function */
  const inFlight = useRef(new Map<string, () => void>());
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastActionFn = useRef<(() => void) | null>(null);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const deliver = useCallback(
    (m: Message) => {
      const key = flightKey(m.chatId, m.id);
      if (inFlight.current.has(key)) return;
      // "Message yourself": 🕓 → ✓ → ✓✓ → blue ✓✓ on its own (there's no other phone)
      if (stateRef.current.chats.find((c) => c.id === m.chatId)?.isSelf) {
        inFlight.current.set(key, runSelfTicks(dispatch, m.chatId, m.id));
        return;
      }
      const cancel = transport.send(m, (status: MessageStatus) => {
        dispatch({ type: 'SET_STATUS', chatId: m.chatId, id: m.id, status });
        if (status === 'read') inFlight.current.delete(key);
      });
      inFlight.current.set(key, cancel);
    },
    [transport, dispatch],
  );

  // a timed mute (8 hours / 1 week) ends on this phone by itself, even before the next sync
  useEffect(() => {
    const now = nowMs();
    if (state.chats.some((c) => c.muted && c.mutedUntil != null && c.mutedUntil <= now)) {
      dispatch({ type: 'EXPIRE_MUTES', now });
      return;
    }
    const next = nextMuteEnd(state.chats, now);
    if (next == null) return;
    const t = setTimeout(() => dispatch({ type: 'EXPIRE_MUTES', now: nowMs() }), Math.min(next - now + 50, 2_147_000_000));
    return () => clearTimeout(t);
  }, [state.chats, dispatch]);

  // offline-first: final network actions (calls, downloads, retries, lookups) check this
  useEffect(() => {
    setConnectivity({ live: state.live, online: state.online, toast: (m) => toastRef.current(m) });
  }, [state.live, state.online]);

  // Flush the offline queue whenever we come back online. State lives in the provider (not the
  // chat screen), so ticks keep progressing while you switch chats or leave and reopen a screen.
  useEffect(() => {
    if (!state.online || state.live) return; // live: the sync layer flushes its outbox on (re)connect
    for (const m of pendingMessages(stateRef.current)) deliver(m);
  }, [state.online, state.live, deliver]);

  // Cancel all timers on unmount.
  useEffect(() => {
    const flights = inFlight.current;
    return () => {
      flights.forEach((cancel) => cancel());
      flights.clear();
      if (toastTimer.current) clearTimeout(toastTimer.current);
      if (bannerTimer.current) clearTimeout(bannerTimer.current);
    };
  }, []);

  /** These load something for a screen and never change, so an effect that depends on one doesn't run on every update. */
  const loaders = useMemo<Pick<Api, 'loadOlder' | 'searchChat' | 'chatMedia' | 'loadUntil' | 'getStatusAudience' | 'getCloseFriends' | 'refreshStatuses' | 'loadViewers'>>(() => {
    const live = () => liveRef.current;
    return {
      loadOlder: (chatId) => { void live()?.loadOlder(chatId); },
      searchChat: async (chatId, query) => {
        const l = live();
        if (l) return visibleMessages(await l.searchChat(chatId, query), nowMs());
        const t = query.trim().toLowerCase();
        return t ? (stateRef.current.messages[chatId] ?? []).filter((m) => !m.deleted && m.kind !== 'system' && [m.text, m.caption, m.poll?.question].some((x) => x?.toLowerCase().includes(t))).reverse() : [];
      },
      chatMedia: async (chatId) => {
        const l = live();
        if (l) return visibleMessages(await l.chatMedia(chatId), nowMs());
        return (stateRef.current.messages[chatId] ?? []).filter((m) => !m.deleted && (m.media || linksIn(m.text).length || linksIn(m.caption).length)).reverse();
      },
      loadUntil: async (chatId, messageId) => {
        const l = live();
        if (!l) return !!stateRef.current.messages[chatId]?.some((m) => m.id === messageId);
        const r = await l.loadUntil(chatId, messageId);
        if (r !== 'too_far') return r;
        chatFocus.take(chatId); // the screen stops waiting for it
        toastRef.current(t('store.tooFarBack'));
        return false;
      },
      getStatusAudience: async () => (await live()?.getStatusAudience()) ?? null,
      getCloseFriends: async () => (await live()?.getCloseFriends()) ?? null,
      refreshStatuses: () => { void live()?.loadStatuses(); },
      loadViewers: (id) => { void live()?.loadViewers(id); },
    };
  }, []);

  const api = useMemo<Api>(() => {
    const toast = (text: string, action?: ToastAction) => {
      toastActionFn.current = action?.onPress ?? null;
      dispatch({ type: 'TOAST', text, action: action?.label });
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => {
        toastActionFn.current = null;
        dispatch({ type: 'TOAST', text: null });
      }, action ? 4500 : 1900);
    };
    const runToastAction = () => {
      const fn = toastActionFn.current;
      toastActionFn.current = null; // one tap only
      if (toastTimer.current) clearTimeout(toastTimer.current);
      dispatch({ type: 'TOAST', text: null });
      fn?.();
    };
    /** Toast with an Undo that restores the chats' list flags as they were. */
    const live = () => liveRef.current;
    /** an account change made offline: applied here now, sent by the sync layer's queue on reconnect */
    const syncNote = () => (live() && isOffline() ? t('store.syncLater') : '');
    const offlineSaved = () => { if (live() && isOffline()) toast(t('store.savedOffline')); };
    /** Live: send the list flags in `keys` back to how the snapshot had them. */
    const restoreRemote = (snapshot: ChatFlags[], keys: (keyof typeof FLAG_ACTIONS)[]) => {
      const l = live();
      if (!l) return;
      for (const key of keys) {
        const [on, off] = FLAG_ACTIONS[key];
        const onIds = snapshot.filter((f) => !!f[key]).map((f) => f.id);
        const offIds = snapshot.filter((f) => !f[key]).map((f) => f.id);
        if (key === 'muted') {
          // each mute back with its own end time
          for (const f of snapshot) if (f.muted) void l.chatAction([f.id], 'mute', muteSecondsLeft(f.mutedUntil, nowMs()), f.mutedUntil ?? null);
        } else if (onIds.length) void l.chatAction(onIds, on);
        if (offIds.length) void l.chatAction(offIds, off);
      }
    };
    const undoable = (text: string, ids: ChatId[], keys: (keyof typeof FLAG_ACTIONS)[]) => {
      const snapshot = chatFlagsSnapshot(stateRef.current, ids);
      toast(text, { label: t('store.undo'), onPress: () => { dispatch({ type: 'RESTORE_CHAT_FLAGS', snapshot }); restoreRemote(snapshot, keys); } });
    };
    const showBanner = (raw: Omit<Banner, 'id'>) => {
      // Chat lock: a locked chat's notification never shows who wrote or what ("Vaanio · 1 new message")
      const masked = notificationFor(raw, chatLock.isLocked);
      const b = { ...raw, ...masked, personId: masked.personId ?? raw.personId };
      dispatch({ type: 'BANNER', banner: { ...b, id: `b${Date.now()}` } });
      if (bannerTimer.current) clearTimeout(bannerTimer.current);
      bannerTimer.current = setTimeout(() => dispatch({ type: 'BANNER', banner: null }), 4500);
    };

    const chatPartner = (chatId: ChatId) => {
      const c = stateRef.current.chats.find((x) => x.id === chatId);
      return c?.type === 'direct' ? c.avatarId : undefined;
    };

    const openDirectChat = (personId: UserId): ChatId => {
      const s = stateRef.current;
      const existing = s.chats.find((c) => c.type === 'direct' && c.avatarId === personId);
      if (existing) return existing.id;
      const id = s.chats.some((c) => c.id === personId) ? `dm-${personId}` : personId;
      const p = getPerson(personId);
      const chat: Chat = { id, type: 'direct', avatarId: personId, title: p.name, memberIds: ['me', personId], unread: 0, preview: '', time: '' };
      dispatch({ type: 'ADD_CHAT', chat, messages: [] });
      // make it visible to synchronous callers in this tick
      stateRef.current = { ...s, chats: [chat, ...s.chats], messages: { ...s.messages, [id]: [] } };
      return id;
    };

    const sendMessage = (chatId: ChatId, raw: string, replyTo?: QuotedMessage, extras?: TextExtras): boolean => {
      const text = sanitizeMessage(raw);
      if (!text) return false;
      const partner = chatPartner(chatId);
      if (partner && stateRef.current.blocked.includes(partner)) {
        toast(t('store.unblockToSend', { name: firstName(partner) }));
        return false;
      }
      const group = stateRef.current.chats.find((c) => c.id === chatId && c.type === 'group');
      const admin = !!group?.adminIds?.includes('me');
      // group slow mode (the server enforces it too)
      if (group?.slowModeSeconds && !admin) {
        const wait = slowModeWait(group.slowModeSeconds, slowMode.lastSent(chatId), Date.now());
        if (wait) {
          toast(t('store.slowModeWait', { time: countdown(wait) }));
          return false;
        }
      }
      if (!sendLimiter.tryAcquire(chatId)) {
        toast(t('store.slowDown'));
        return false;
      }
      if (group?.slowModeSeconds && !admin) slowMode.sent(chatId);
      const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
      const m: Message = {
        id, clientId: id,
        chatId, senderId: 'me', kind: 'text', text,
        replyTo: replyTo ? { ...replyTo, text: sanitizeText(replyTo.text, 200) } : undefined,
        everyone: (admin && mentionsEveryone(text)) || undefined,
        linkPreview: extras?.linkPreview && text.includes(extras.linkPreview.url) ? extras.linkPreview : undefined,
        broadcastId: extras?.broadcastId,
        createdAt: Date.now(), status: 'pending', local: true,
      };
      dispatch({ type: 'ADD_MESSAGE', message: m });
      playOutgoingTone();
      const l = live();
      if (l) {
        l.send(m); // offline → stays 🕓 and goes out on reconnect (idempotent on clientId)
        return true;
      }
      // keep the clock visible briefly, and re-check connectivity at send time
      // (skip if the chat or message was deleted/cleared meanwhile — nothing reaches the server after that)
      setTimeout(() => {
        const s = stateRef.current;
        if (s.online && s.messages[chatId]?.some((x) => x.id === m.id)) deliver(m);
      }, 450);
      return true;
    };

    const sendPoll = (chatId: ChatId, question: string, options: string[], multi: boolean): boolean => {
      const partner = chatPartner(chatId);
      if (partner && stateRef.current.blocked.includes(partner)) {
        toast(t('store.unblockToSend', { name: firstName(partner) }));
        return false;
      }
      let n = 0;
      const built = buildPoll(question, options, multi, () => `o${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 6)}`);
      if ('error' in built) {
        toast(t(built.error === 'question' ? 'store.pollNeedsQuestion' : built.error === 'options' ? 'store.pollNeedsOptions' : 'store.pollOptionsDiffer'));
        return false;
      }
      if (!sendLimiter.tryAcquire(chatId)) {
        toast(t('store.slowDown'));
        return false;
      }
      const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
      const m: Message = { id, clientId: id, chatId, senderId: 'me', kind: 'poll', poll: built.poll, createdAt: Date.now(), status: 'pending', local: true };
      dispatch({ type: 'ADD_MESSAGE', message: m });
      playOutgoingTone();
      const l = live();
      if (l) {
        l.send(m); // end-to-end encrypted like text; offline → 🕓 and goes out on reconnect
        return true;
      }
      setTimeout(() => {
        const s = stateRef.current;
        if (s.online && s.messages[chatId]?.some((x) => x.id === m.id)) deliver(m);
      }, 450);
      return true;
    };

    // contact card / location pin: tiny encrypted messages, sent exactly like a poll
    const sendCard = (chatId: ChatId, card: Pick<Message, 'kind' | 'contact' | 'location'>): boolean => {
      const partner = chatPartner(chatId);
      if (partner && stateRef.current.blocked.includes(partner)) {
        toast(t('store.unblockToSend', { name: firstName(partner) }));
        return false;
      }
      if (!sendLimiter.tryAcquire(chatId)) {
        toast(t('store.slowDown'));
        return false;
      }
      const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
      const m: Message = { id, clientId: id, chatId, senderId: 'me', ...card, createdAt: Date.now(), status: 'pending', local: true };
      dispatch({ type: 'ADD_MESSAGE', message: m });
      playOutgoingTone();
      const l = live();
      if (l) {
        l.send(m);
        return true;
      }
      setTimeout(() => {
        const s = stateRef.current;
        if (s.online && s.messages[chatId]?.some((x) => x.id === m.id)) deliver(m);
      }, 450);
      return true;
    };
    const sendContact = (chatId: ChatId, contact: SharedContact) => sendCard(chatId, { kind: 'contact', contact });
    const sendLocation = (chatId: ChatId, location: SharedLocation) => sendCard(chatId, { kind: 'location', location });

    const sendMedia = (chatId: ChatId, input: MediaInput, opts: { batch?: boolean } = {}): boolean => {
      const partner = chatPartner(chatId);
      if (partner && stateRef.current.blocked.includes(partner)) {
        toast(t('store.unblockToSend', { name: firstName(partner) }));
        return false;
      }
      if (!opts.batch && !sendLimiter.tryAcquire(chatId)) {
        toast(t('store.slowDown'));
        return false;
      }
      const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
      const durationSec = input.durationSec ? Math.max(1, Math.round(input.durationSec)) : undefined;
      const m: Message = {
        id, clientId: id, chatId, senderId: 'me', kind: input.kind,
        caption: input.kind !== 'voice' ? sanitizeText(input.caption ?? '', LIMITS.caption.max, { multiline: true }) || undefined : undefined,
        durationSec,
        viewOnce: ((input.kind === 'image' || input.kind === 'video') && input.viewOnce) || undefined,
        media: { localUri: input.uri, mimeType: input.mimeType, width: input.width, height: input.height, durationSec: input.durationSec, fileName: input.fileName ? sanitizeText(input.fileName, 120) : undefined, thumb: input.kind === 'video' ? input.thumb : undefined, gif: (input.kind === 'video' && input.gif) || undefined },
        prepare: input.kind === 'image' && !input.sticker && live() ? input.quality ?? (input.hd ? 'hd' : 'standard') : undefined,
        sticker: input.kind === 'image' && input.sticker ? input.sticker : undefined,
        broadcastId: input.broadcastId,
        createdAt: Date.now(), status: 'pending', local: true,
      };
      // the bubble shows the picked photo right away; it is resized/compressed in the background,
      // then encrypted + uploaded
      dispatch({ type: 'ADD_MESSAGE', message: m });
      const go = (msg: Message) => {
        const l = live();
        if (l) l.send(msg);
        else setTimeout(() => { if (stateRef.current.online) deliver(msg); }, 450);
      };
      if (input.kind !== 'image' || m.prepare || m.sticker) {
        go(m);
        return true;
      }
      // the loader shows from the first moment (compressing counts as uploading)
      transfers.start(id);
      const original = { uri: input.uri, width: input.width ?? 0, height: input.height ?? 0, mimeType: input.mimeType };
      void withTimeout(prepareImage({ uri: input.uri, width: input.width, height: input.height, mimeType: input.mimeType }, input.quality ?? (input.hd ? 'hd' : 'standard')), PREPARE_TIMEOUT_MS)
        // a phone that can't resize in time sends the original — with its location / camera details cut out
        .catch(() => fallbackImage(original))
        .then((p) => {
        transfers.end(id);
        if (!stateRef.current.messages[chatId]?.some((x) => x.id === id)) return; // deleted meanwhile
        const media = { ...m.media!, localUri: p.uri, width: p.width || m.media!.width, height: p.height || m.media!.height, mimeType: p.mimeType };
        dispatch({ type: 'PATCH_MESSAGE', chatId, id, patch: { media } });
        go({ ...m, media });
      }, (e: unknown) => {
        // no copy without location could be made: it stays here, failed
        transfers.end(id);
        dispatch({ type: 'PATCH_MESSAGE', chatId, id, patch: { failed: true } });
        toast((e as Error).message);
      });
      return true;
    };

    const sendMediaBatch = (chatId: ChatId, inputs: MediaInput[]): boolean => {
      if (!inputs.length) return false;
      if (!sendLimiter.tryAcquire(chatId)) {
        toast(t('store.slowDown'));
        return false;
      }
      const list = inputs.slice(0, MAX_BATCH_PHOTOS);
      if (inputs.length > list.length) toast(t('store.maxBatchPhotos', { count: MAX_BATCH_PHOTOS }));
      let ok = false;
      for (const input of list) ok = sendMedia(chatId, input, { batch: true }) || ok;
      return ok;
    };

    const statusById = (id: string) => stateRef.current.statuses.find((s) => s.id === id);

    return {
      state,
      sendMessage,
      sendPoll,
      sendContact,
      sendLocation,
      sendMedia: (chatId, input) => sendMedia(chatId, input),
      acceptRequest: async (chatId) => (await live()?.acceptChat(chatId)) ?? true,
      sendMediaBatch,
      retrySend: (chatId, id) => {
        const m = stateRef.current.messages[chatId]?.find((x) => x.id === id);
        if (!m) return;
        // a failed upload / send retried by hand: say so now instead of failing again silently
        if (!requireOnline()) return;
        const l = live();
        if (l) l.retry(m);
        else {
          dispatch({ type: 'PATCH_MESSAGE', chatId, id, patch: { failed: undefined } });
          deliver(m);
        }
      },
      setGroupIcon: async (chatId, uri, size) => {
        const l = live();
        if (!l) {
          toast(t('store.groupIconsNeedServer'));
          return false;
        }
        try {
          const p = await prepareImage({ uri, ...size }, 'avatar');
          await l.setGroupIcon(chatId, p.uri);
          return true;
        } catch (e) {
          log.warn('group_icon_failed', { err: e });
          toast(e instanceof ApiError && e.status === 403 ? e.message : t('store.groupIconFailed'));
          return false;
        }
      },
      setAvatar: async (uri, size) => {
        const l = live();
        if (!l) {
          toast(t('store.avatarNeedsServer'));
          return false;
        }
        try {
          const p = await prepareImage({ uri, ...size }, 'avatar');
          await l.setAvatar(p.uri);
          return true;
        } catch (e) {
          log.warn('avatar_upload_failed', { err: e });
          toast(t('store.avatarFailed'));
          return false;
        }
      },
      removeAvatar: async () => (await live()?.removeAvatar()) ?? false,
      setAbout: async (raw) => {
        const about = sanitizeAbout(raw);
        const prev = stateRef.current.profile;
        dispatch({ type: 'SET_PROFILE', name: prev.name, about });
        const l = live();
        if (!l) return true;
        const ok = await l.saveAbout(about);
        if (!ok) dispatch({ type: 'SET_PROFILE', name: prev.name, about: prev.about });
        return ok;
      },
      aboutHistory: async () => (await live()?.aboutHistory()) ?? [],
      reloadChats: async () => { await live()?.reloadChats().catch(() => {}); },
      deleteAbout: async (id) => { await live()?.deleteAbout(id); },
      clearAbouts: async () => { await live()?.clearAbouts(); },
      react: (chatId, id, emoji) => {
        const l = live();
        if (!l) return dispatch({ type: 'REACT', chatId, id, emoji });
        const mine = stateRef.current.messages[chatId]?.find((m) => m.id === id)?.reactions?.find((r) => r.mine)?.emoji;
        dispatch({ type: 'REACTION_EVENT', chatId, id, userId: 'me', emoji: mine === emoji ? null : emoji });
        void l.react(chatId, id, emoji, mine);
      },
      setTranscript: (chatId, id, transcript) => dispatch({ type: 'PATCH_MESSAGE', chatId, id, patch: { transcript } }),
      toggleStar: (chatId, id) => {
        const m = stateRef.current.messages[chatId]?.find((x) => x.id === id);
        dispatch({ type: 'STAR', chatId, id });
        if (m?.server) void live()?.star(id, !m.starred);
        else if (!m) void live()?.starStored(chatId, id);
      },
      editMessage: (chatId, id, raw) => {
        const text = sanitizeMessage(raw);
        if (!text) return;
        // first: it remembers the message as it is now, for when the server refuses the edit
        void live()?.edit(chatId, id, text);
        dispatch({ type: 'EDIT', chatId, id, text, at: Date.now() });
      },
      keepMessage: async (chatId, id, keep) => {
        const l = live();
        return l ? l.keep(chatId, id, keep) : false;
      },

      markViewOnceOpened: (chatId, id) => {
        const m = stateRef.current.messages[chatId]?.find((x) => x.id === id);
        if (!m || !m.viewOnce || m.senderId === 'me' || m.opened) return;
        // the link and key go too: nothing can download it again
        dispatch({ type: 'PATCH_MESSAGE', chatId, id, patch: { opened: true, media: m.media && { mimeType: m.media.mimeType, width: m.media.width, height: m.media.height } } });
      },
      deleteMessage: (chatId, id, forEveryone) => {
        const m = stateRef.current.messages[chatId]?.find((x) => x.id === id);
        if (m) void live()?.deleteMessage(chatId, m, forEveryone);
        else if (!forEveryone) void live()?.deleteStored(chatId, id);
        // live: a message the server never confirmed just disappears (the sync layer tombstones it)
        if (m && live() && !m.server) forEveryone = false;
        const key = flightKey(chatId, id);
        if (!forEveryone) {
          // deleting a queued/in-flight message also cancels its delivery
          inFlight.current.get(key)?.();
          inFlight.current.delete(key);
        }
        dispatch({ type: 'DELETE', chatId, id, forEveryone });
        reminderHooks.gone(chatId, [id]);
      },
      vote: (chatId, id, optionId) => {
        void live()?.vote(chatId, id, optionId); // reads the vote before this one
        dispatch({ type: 'VOTE', chatId, id, optionId });
      },
      markRead: (chatId) => {
        nativeNotify.cancelChat(chatId);
        live()?.markRead(chatId);
        dispatch({ type: 'MARK_READ', chatId });
      },
      markAllRead: () => {
        const ids = stateRef.current.chats.filter((c) => c.unread || c.markedUnread).map((c) => c.id);
        dispatch({ type: 'MARK_ALL_READ' });
        if (ids.length) void live()?.chatAction(ids, 'read');
        for (const id of ids) { nativeNotify.cancelChat(id); live()?.markRead(id); }
      },
      groupAction: async (run, failMsg) => {
        const l = live();
        if (!l) {
          toast(t('store.groupsNeedServer'));
          return null;
        }
        try {
          return await run(l);
        } catch (e) {
          toast(e instanceof ApiError && !e.isNetwork ? e.message : e instanceof ApiError ? offlineMessage() : failMsg ?? t('store.somethingWrong'));
          return null;
        }
      },
      createGroup: async (rawTitle, rawDesc, memberIds, opts = {}) => {
        const id = `group-${Date.now().toString(36)}`;
        const title = sanitizeGroupName(rawTitle);
        const description = sanitizeText(rawDesc, LIMITS.groupDescription.max, { multiline: true });
        const members = Array.from(new Set(memberIds.filter((m) => m !== 'me'))).slice(0, 255);
        const l = live();
        if (l) {
          const made = await l.createGroup(title, description, members, { disappearingSeconds: opts.disappearingSeconds, permissions: opts.permissions });
          if (made && opts.iconUri) {
            try {
              const p = await prepareImage({ uri: opts.iconUri, ...opts.iconSize }, 'avatar');
              await l.setGroupIcon(made, p.uri);
            } catch {
              toast(t('store.groupIconNotUploaded'));
            }
          }
          return made;
        }
        const chat: Chat = {
          id, type: 'group', avatarId: 'core', title: title || members.map(firstName).join(' & ') || 'New group', description, named: !!title,
          memberIds: ['me', ...members], adminIds: ['me'], createdBy: 'me', createdOn: 'Today',
          inviteLink: groupInviteUrl(id.slice(-6)), unread: 0, preview: 'You created this group', time: 'Now', lastActivity: Date.now(),
        };
        const sys: Message = {
          id: `${id}-sys`, chatId: id, senderId: 'system', kind: 'system', dayLabel: 'Today',
          text: `You created group “${title}” with ${members.map(firstName).join(', ')}`, createdAt: Date.now(), local: true,
        };
        dispatch({ type: 'ADD_CHAT', chat, messages: [sys] });
        return id;
      },
      openDirectChat,
      openSelfChat: async () => {
        const existing = stateRef.current.chats.find((c) => c.isSelf);
        if (existing) return existing.id;
        const l = live();
        if (l) return l.openSelf();
        const chat: Chat = { id: 'self', type: 'direct', isSelf: true, avatarId: 'me', title: 'You', memberIds: ['me'], unread: 0, preview: '', time: '' };
        dispatch({ type: 'ADD_CHAT', chat, messages: [] });
        return chat.id;
      },
      forwardMessages: async (fromChatId, ids, toChatIds) => {
        const sources = (stateRef.current.messages[fromChatId] ?? []).filter((m) => ids.includes(m.id) && !m.deleted && m.kind !== 'system' && m.kind !== 'poll');
        if (!sources.length || !toChatIds.length) return false;
        const l = live();
        if (l) {
          if (sources.some((m) => !m.server)) {
            toast(t('store.forwardWaitSent'));
            return false;
          }
          return l.forward(sources, toChatIds.slice(0, 5));
        }
        for (const chatId of toChatIds.slice(0, 5)) {
          for (const s of sources) {
            const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
            const copy: Message = {
              id, clientId: id, chatId, senderId: 'me', kind: s.kind, text: s.text, caption: s.caption, durationSec: s.durationSec,
              media: s.media, contact: s.contact, location: s.location, forwarded: true, createdAt: Date.now(), status: 'pending', local: true,
            };
            dispatch({ type: 'ADD_MESSAGE', message: copy });
            setTimeout(() => { if (stateRef.current.online) deliver(copy); }, 450);
          }
        }
        return true;
      },
      setCallPrefs: (prefs) => {
        dispatch({ type: 'SET_CALL_PREFS', prefs });
        const next = { ...stateRef.current.callPrefs, ...prefs };
        void getCatalog().setPref('callPrefs', JSON.stringify(next)).catch(() => {});
      },
      callControls: {
        ready: liveReady,
        myId,
        sessionChecked: sessionChecked || !state.live,
        shareScreen: async (active) => {
          const l = live();
          if (l) return l.shareScreen(active);
          dispatch({ type: 'PATCH_CALL', callId: stateRef.current.activeCall?.callId ?? '', patch: { screenShare: active ? 'me' : undefined } });
          return true;
        },
        startRecording: async (mode) => {
          const l = live();
          if (l) return l.startRecording(mode);
          dispatch({ type: 'PATCH_CALL', callId: stateRef.current.activeCall?.callId ?? '', patch: { recording: { by: 'me', mode, startedAt: Date.now() }, recordingEnded: undefined } });
          return true;
        },
        stopRecording: () => {
          const l = live();
          if (l) void l.stopRecording();
          else dispatch({ type: 'PATCH_CALL', callId: stateRef.current.activeCall?.callId ?? '', patch: { recording: undefined, recordingEnded: 'stopped' } });
        },
        declineRecording: () => { void live()?.declineRecording(); },
        setMediaState: (video, lowData) => {
          const l = live();
          if (l) void l.setCallMediaState(video, lowData);
          else dispatch({ type: 'PATCH_CALL', callId: stateRef.current.activeCall?.callId ?? '', patch: { lowData } });
        },
        hasRelay: async () => (await live()?.hasRelay()) ?? null,
        iceServers: async () => {
          const fromServer = live() ? await live()!.iceServers() : [];
          return fromServer.length ? fromServer : envIce();
        },
        get signal() {
          const l = live();
          return l ? { sendSignal: l.sendSignal, onSignal: l.onSignal } : null;
        },
        get group() {
          return live()?.groupPort ?? null;
        },
        addPeople: async (userIds) => {
          const l = live();
          if (l) return l.addPeopleToCall(userIds);
          toast(offlineMessage());
          return false;
        },
        get onCallMoved() {
          const l = live();
          return l ? l.onCallMoved : null;
        },
        answerWaiting: async (callId, how) => {
          const l = live();
          if (l) return l.answerWaiting(callId, how);
          toast(offlineMessage());
          return false;
        },
        hold: async (held) => (await live()?.holdCall(held)) ?? false,
        swap: async () => (await live()?.swapCalls()) ?? false,
        endHeld: () => { void live()?.endHeldCall(); },
        holdGroupAndAnswer: async (callId) => {
          if (!live()) return false;
          groupCall.markAnswering(true);
          try {
            if (!(await groupCall.hold(true)).ok) return false;
            const ok = await live()!.acceptCall(callId);
            // not answered (the caller gave up): back to the room
            if (!ok && groupCall.held) {
              const r = await groupCall.hold(false);
              const c = stateRef.current.activeCall;
              if (r.ok && r.swapped && c?.callId === r.swapped) dispatch({ type: 'HOLD_CALL', callId: c.callId });
            }
            return ok;
          } finally {
            groupCall.markAnswering(false);
          }
        },
        mergeIntoGroup: async (callId) => {
          const l = live();
          if (l) return l.mergeCallIntoGroup(callId);
          toast(offlineMessage());
          return false;
        },
        returnToGroup: async () => {
          const r = await groupCall.hold(false);
          const c = stateRef.current.activeCall;
          if (r.ok && r.swapped && c?.callId === r.swapped) dispatch({ type: 'HOLD_CALL', callId: c.callId });
          return r.ok;
        },
      },
      openChatWith: async (personId) => {
        const l = live();
        if (!l) return openDirectChat(personId);
        const existing = stateRef.current.chats.find((c) => c.type === 'direct' && c.avatarId === personId);
        return existing ? existing.id : l.openDirect(personId);
      },
      openChat: (chatId) => {
        const l = live();
        dispatch({ type: 'EXPIRE', now: nowMs() }); // nothing past its timer is ever shown
        if (!l) return;
        // opening a chat purges what disappeared first, so its history loads without it
        void l.purgeExpired().catch(() => 0).then(() => l.loadMessages(chatId));
      },
      ...loaders,
      typing: (chatId) => live()?.typing(chatId),
      lookupNumber: async (raw) => (await live()?.lookupNumber(raw)) ?? null,
      searchUsers: async (q) => {
        const l = live();
        if (l) return l.searchUsers(q);
        const t = q.trim().toLowerCase();
        return contactIds.filter((id) => { const p = getPerson(id); return p.name.toLowerCase().includes(t) || p.username.includes(t); });
      },
      muteChat: (chatId, until) => {
        const c = stateRef.current.chats.find((x) => x.id === chatId);
        if (!c) return;
        dispatch({ type: 'MUTE_CHATS', ids: [chatId], muted: true, until });
        void live()?.chatAction([chatId], 'mute', muteSecondsLeft(until, nowMs()), until);
        toast(t('store.chatMuted', { name: c.title }) + syncNote());
      },
      toggleBlock: (personId) => {
        const was = stateRef.current.blocked.includes(personId);
        dispatch({ type: 'TOGGLE_BLOCK', personId });
        // offline: queued and sent on reconnect (a refusal puts the server's list back and says why)
        toast(t(was ? 'store.personUnblocked' : 'store.personBlocked', { name: getPerson(personId).name }) + syncNote());
        void live()?.setBlocked(personId, !was);
      },
      setOnline: (online) => {
        const l = live();
        if (!l) return dispatch({ type: 'SET_ONLINE', online });
        // live: really drop / re-open the socket; the socket events set the online flag
        if (online) l.reconnect();
        else l.disconnect();
      },
      setReadTick: (value) => {
        dispatch({ type: 'SET_READ_TICK', value });
        void getCatalog().setPref('readTick', value).catch(() => {});
      },
      setDisappearing: (value) => {
        dispatch({ type: 'SET_DISAPPEARING', value });
        // kept on my account: the server applies it to every new chat or group I start (queued offline;
        // a refusal restores the server's value)
        offlineSaved();
        void live()?.saveSettings({ defaultDisappearingSeconds: defaultToSeconds(value) });
      },
      setChatTimer: async (chatId, seconds) => {
        const chat = stateRef.current.chats.find((c) => c.id === chatId);
        if (!chat || (chat.disappearingSeconds ?? 0) === seconds) return true;
        const l = live();
        if (!l) {
          // demo mode: no server to post the notice, so it's made here
          const notice: Message = { id: `t${Date.now().toString(36)}`, chatId, senderId: 'system', kind: 'system', createdAt: nowMs(), text: timerNoticeText(seconds), actorId: 'me', notice: 'timer' };
          dispatch({ type: 'SET_CHAT_TIMER', chatId, seconds, notice });
          return true;
        }
        if (!requireOnline()) return false;
        try {
          await l.setChatTimer(chatId, seconds);
          toastRef.current(seconds ? t('store.timerSet', { timer: timerLabel(seconds) }) : t('store.timerOff'));
          return true;
        } catch (e) {
          toastRef.current(e instanceof ApiError ? e.message : t('store.timerFailed'));
          return false;
        }
      },
      setSetting: (key, value) => {
        dispatch({ type: 'SET_SETTING', key, value });
        if (key === 'readReceipts') {
          offlineSaved();
          void live()?.saveSettings({ readReceipts: value });
        }
        if ((LOCAL_SETTINGS as readonly string[]).includes(key)) {
          const next = { ...Object.fromEntries(LOCAL_SETTINGS.map((k) => [k, stateRef.current.settings[k]])), [key]: value };
          void getCatalog().setPref('localSettings', JSON.stringify(next)).catch(() => {});
        }
      },
      setPrivacy: (key, value) => dispatch({ type: 'SET_PRIVACY', key, value }),
      setProfile: (rawName, rawAbout) => {
        const name = sanitizeName(rawName) || PLACEHOLDER_NAME;
        const about = sanitizeAbout(rawAbout);
        dispatch({ type: 'SET_PROFILE', name, about });
        // offline: queued (survives a restart) and sent on reconnect; refused → the server's copy is shown again
        void live()?.saveProfile(name, about);
      },
      viewStatus: (id) => {
        const l = live();
        if (l && !stateRef.current.viewedStatus[id]) void l.viewStatus(id);
        dispatch({ type: 'VIEW_STATUS', id });
      },
      reactStatus: (statusId, emoji) => {
        const l = live();
        if (l) {
          // the server delivers it to the owner's chat (as a reply quoting the status) and notifies them
          dispatch({ type: 'REACT_STATUS', id: statusId, emoji });
          void l.reactStatus(statusId, emoji);
          return;
        }
        const st = statusById(statusId);
        if (!st) return;
        const prev = stateRef.current.statusReactions[statusId];
        dispatch({ type: 'REACT_STATUS', id: statusId, emoji });
        // WhatsApp-style: a reaction lands in the owner's chat as a reply quoting the status
        if (emoji && emoji !== prev) {
          const chatId = openDirectChat(st.personId);
          sendMessage(chatId, emoji, { id: `status-${st.id}`, senderId: st.personId, text: `Status · ${st.caption}`, kind: 'text' });
        }
      },
      replyStatus: async (statusId, text) => {
        const l = live();
        if (l) {
          const clean = sanitizeText(text, LIMITS.statusReply.max, { multiline: true });
          if (!clean) return false;
          return l.replyStatus(statusId, clean);
        }
        const st = statusById(statusId);
        if (!st) return false;
        const chatId = openDirectChat(st.personId);
        return sendMessage(chatId, sanitizeText(text, LIMITS.statusReply.max, { multiline: true }), {
          id: `status-${st.id}`, senderId: st.personId, text: `Status · ${st.caption}`, kind: 'text',
        });
      },
      toggleMuteStatus: (personId) => {
        const was = stateRef.current.mutedStatus.includes(personId);
        dispatch({ type: 'TOGGLE_MUTE_STATUS', personId });
        void live()?.setStatusMute(personId, !was);
        toast(t(was ? 'store.updatesUnmuted' : 'store.updatesMuted', { name: firstName(personId) }));
      },
      simulateStatusReaction: (personId, emoji) => {
        dispatch({ type: 'INCOMING_STATUS_REACTION', personId, emoji, time: 'Just now' });
        showBanner({ personId, title: getPerson(personId).name, body: t('store.reactedToStatus', { emoji }), href: '/my-status' });
      },
      seenStatusReactions: () => dispatch({ type: 'SEEN_STATUS_REACTIONS' }),
      postStatus: async (input) => {
        const l = live();
        if (!l) {
          toast(t('store.statusNeedsServer'));
          return false;
        }
        // a photo straight from the camera / gallery is resized + re-encoded like a chat photo (full-size
        // camera shots can be over the upload limit); edited photos are already flattened, this is cheap
        if (input.kind === 'image' && !/gif/i.test(input.mimeType)) {
          const size = await withTimeout(
            new Promise<{ width: number; height: number } | null>((res) => RNImage.getSize(input.uri, (width, height) => res({ width, height }), () => res(null))),
            5_000,
          ).catch(() => null);
          const p = await withTimeout(prepareImage({ uri: input.uri, mimeType: input.mimeType, ...(size ?? {}) }, 'hd'), PREPARE_TIMEOUT_MS)
            .catch(() => fallbackImage({ uri: input.uri, mimeType: input.mimeType, ...(size ?? {}) }));
          return l.postStatus({ ...input, uri: p.uri, mimeType: p.mimeType });
        }
        return l.postStatus(input);
      },
      setStatusAudience: async (next) => {
        const l = live();
        if (!l) {
          toast(t('store.statusPrivacyNeedsServer'));
          return null;
        }
        return l.setStatusAudience(next);
      },
      setCloseFriends: async (ids) => {
        const l = live();
        if (!l) {
          toast(t('store.closeFriendsNeedsServer'));
          return null;
        }
        return l.setCloseFriends(ids);
      },
      deleteStatus: async (id) => (await live()?.deleteStatus(id)) ?? false,
      setCall: (call) => dispatch({ type: 'SET_CALL', call }),
      setNeedsMobileSetup: (value) => dispatch({ type: 'SET_NEEDS_MOBILE', value }),
      setNeedsConsent: (value) => dispatch({ type: 'SET_NEEDS_CONSENT', value }),
      placeCall: async (personId, media, group) => (live() ? live()!.startCall(personId, media, group) : true),
      acceptCall: async (callId) => (live() ? live()!.acceptCall(callId) : true),
      declineCall: (callId) => { void live()?.declineCall(callId); },
      endCall: () => {
        const l = live();
        if (l) void l.endCall();
        else dispatch({ type: 'SET_CALL', call: null });
      },
      clearCallLogs: () => {
        noteCallsDeleted(stateRef.current.callLogs, stateRef.current.chats);
        const l = live();
        if (l) void l.clearCallLogs();
        else dispatch({ type: 'SET_CALL_LOGS', logs: [] });
      },
      refreshCalls: () => { void live()?.loadCalls(); },
      showBanner,
      dismissBanner: () => dispatch({ type: 'BANNER', banner: null }),
      toast,
      runToastAction,
      archiveChats: (ids, archived) => {
        if (!ids.length) return;
        undoable(t(archived ? 'store.chatsArchived' : 'store.chatsUnarchived', { count: ids.length }), ids, ['archived', 'pinned']);
        dispatch({ type: 'ARCHIVE_CHATS', ids, archived });
        void live()?.chatAction(ids, archived ? 'archive' : 'unarchive');
      },
      pinChats: (ids, pinned) => {
        if (!ids.length) return true;
        if (pinned && !canPin(stateRef.current.chats, ids)) {
          toast(t('store.maxPinned', { count: MAX_PINNED }));
          return false;
        }
        undoable(t(pinned ? 'store.chatsPinned' : 'store.chatsUnpinned', { count: ids.length }), ids, ['pinned']);
        dispatch({ type: 'PIN_CHATS', ids, pinned });
        void live()?.chatAction(ids.filter((id) => !stateRef.current.chats.find((c) => c.id === id)?.archived), pinned ? 'pin' : 'unpin');
        return true;
      },
      muteChats: (ids, muted) => {
        if (!ids.length) return;
        undoable(t(muted ? 'store.chatsMuted' : 'store.chatsUnmuted', { count: ids.length }), ids, ['muted']);
        dispatch({ type: 'MUTE_CHATS', ids, muted });
        void live()?.chatAction(ids, muted ? 'mute' : 'unmute');
      },
      markChats: (ids, read) => {
        if (!ids.length) return;
        dispatch({ type: 'MARK_CHATS', ids, read });
        void live()?.chatAction(ids, read ? 'read' : 'unread');
        // the blue ticks, and the notifications still in the tray
        if (read) for (const id of ids) { nativeNotify.cancelChat(id); live()?.markRead(id); }
      },
      favoriteChats: (ids, favorite) => {
        if (!ids.length) return;
        dispatch({ type: 'FAVORITE_CHATS', ids, favorite });
        void live()?.chatAction(ids, favorite ? 'favorite' : 'unfavorite');
        toast(t(favorite ? 'store.addedFavorites' : 'store.removedFavorites'));
      },
      deleteChats: (ids) => {
        if (!ids.length) return;
        // stop anything still queued/in flight for these chats before their messages disappear
        cancelChatDeliveries(inFlight.current, ids);
        for (const id of ids) live()?.emptyChat(id, false);
        dispatch({ type: 'DELETE_CHATS', ids });
        for (const id of ids) reminderHooks.gone(id);
        void live()?.deleteChats(ids);
        toast(t('store.chatsDeleted', { count: ids.length }));
      },
      clearChat: (chatId, keepStarred) => {
        const kept = new Set((stateRef.current.messages[chatId] ?? []).filter((m) => keepStarred && m.starred && !m.deleted).map((m) => m.id));
        cancelDeliveries(inFlight.current, (c, id) => c === chatId && !kept.has(id));
        // the whole chat's reminders (older, unloaded messages too), except the starred ones kept
        reminderHooks.gone(chatId, undefined, [...kept]);
        live()?.emptyChat(chatId, keepStarred);
        markChatsCleared(withLastCall(stateRef.current, [chatId]));
        dispatch({ type: 'CLEAR_CHAT', chatId, keepStarred });
        void live()?.clearChat(chatId, keepStarred);
        toast(t('store.chatCleared'));
      },
      clearChats: (ids, keepStarred) => {
        if (!ids.length) return;
        const want = new Set(ids);
        const kept = new Set(ids.flatMap((c) => (stateRef.current.messages[c] ?? []).filter((m) => keepStarred && m.starred && !m.deleted).map((m) => m.id)));
        cancelDeliveries(inFlight.current, (c, id) => want.has(c) && !kept.has(id));
        for (const chatId of ids) {
          reminderHooks.gone(chatId, undefined, (stateRef.current.messages[chatId] ?? []).filter((m) => kept.has(m.id)).map((m) => m.id));
          live()?.emptyChat(chatId, keepStarred);
          dispatch({ type: 'CLEAR_CHAT', chatId, keepStarred });
          void live()?.clearChat(chatId, keepStarred);
        }
        markChatsCleared(withLastCall(stateRef.current, ids));
        toast(t('store.chatsCleared', { count: ids.length }));
      },
      chatHistory: async (chatId) => {
        const l = live();
        const all = l ? await l.chatHistory(chatId) : stateRef.current.messages[chatId] ?? [];
        return visibleMessages(all, nowMs());
      },
      exitGroup: (chatId) => {
        const c = stateRef.current.chats.find((x) => x.id === chatId);
        if (!c || c.type !== 'group' || c.left) return;
        dispatch({ type: 'EXIT_GROUP', chatId, at: Date.now() });
        toast(t('store.youLeftGroup', { name: c.title }) + syncNote());
        void live()?.exitGroup(chatId);
      },
      setKeepArchived: (value) => {
        dispatch({ type: 'SET_KEEP_ARCHIVED', value });
        offlineSaved();
        void live()?.saveSettings({ keepArchived: value });
      },
      get security() { return live()?.security ?? null; },
    };
  }, [state, deliver, dispatch, liveReady, myId, sessionChecked, loaders]);

  useEffect(() => { toastRef.current = api.toast; bannerRef.current = api.showBanner; }, [api]);
  // App lock on → FLAG_SECURE: no screenshots / screen recording and a blank Recent-apps preview (the
  // native side remembers it, so it is back on before any JavaScript runs on the next start)
  useEffect(() => {
    let last: boolean | undefined;
    const apply = () => {
      const snap = appLockSession.get();
      if (!snap.ready || snap.enabled === last) return;
      last = snap.enabled;
      nativeNotify.setSecureScreen(snap.enabled);
    };
    apply();
    return appLockSession.subscribe(apply);
  }, []);
  // "Mark as read" on a notification: once the chat is on this phone, load its messages (so the read
  // receipts name them) and mark it read like opening it would
  const notifReads = useRef(new Set<string>());
  const apiRef = useRef(api);
  useEffect(() => { apiRef.current = api; }, [api]);
  const drainNotifReads = () => {
    for (const id of [...notifReads.current]) {
      if (!stateRef.current.chats.some((c) => c.id === id)) continue;
      notifReads.current.delete(id);
      const l = liveRef.current;
      const done = () => setTimeout(() => apiRef.current.markRead(id), 300);
      if (l) void l.loadMessages(id).then(done, done);
      else apiRef.current.markRead(id);
    }
  };
  useEffect(() => { if (notifReads.current.size) drainNotifReads(); }, [state.chats]);
  // notifications: badge clearing (after drainNotifReads, which it uses), reminders, call actions from a notification
  useEffect(() => {
    startNotifier(() => {
      const s = stateRef.current;
      const since = Date.now() - 6 * 3_600_000;
      return {
        unreadChats: s.chats.filter((c) => !c.muted && !c.archived && (c.unread > 0 || c.markedUnread)).length,
        missedCalls: s.callLogs.filter((l) => l.direction === 'missed' && (l.at ?? 0) > since).length,
      };
    }, () => {}, (ids) => {
      for (const id of ids) notifReads.current.add(id);
      drainNotifReads();
    });
  }, []);
  // an incoming call rings (in the open app) or shows the call notification (in the background)
  const incoming = state.incomingCall;
  const ringingCallId = useRef<string | undefined>(undefined);
  useEffect(() => {
    // stop only this 1:1 call's ring: a group call ringing at the same moment keeps ringing
    if (!incoming) {
      const id = ringingCallId.current;
      ringingCallId.current = undefined;
      return id ? onCallCleared(id) : undefined;
    }
    ringingCallId.current = incoming.callId;
    // call waiting (already on a call): the waiting sheet beeps softly instead of the ringtone
    const s = stateRef.current;
    const waiting = waitingChoice(incoming, s.activeCall, s.heldCall, !!groupCall.getState().room).waiting;
    onIncomingCall({ callId: incoming.callId, chatId: incoming.chatId ?? '', media: incoming.media, callerId: incoming.personId, name: getPerson(incoming.personId).name, token: incoming.dt, ...(waiting ? { waiting } : {}) });
  }, [incoming?.callId]); // eslint-disable-line react-hooks/exhaustive-deps

  const readTick = state.readTick;
  const bubbleApp = useMemo<BubbleApp>(() => ({
    readTick,
    retrySend: (...args) => apiRef.current.retrySend(...args),
    toast: (...args) => apiRef.current.toast(...args),
  }), [readTick]);

  return <Ctx.Provider value={api}><BubbleCtx.Provider value={bubbleApp}>{children}</BubbleCtx.Provider></Ctx.Provider>;
}

export function useBubbleApp(): BubbleApp {
  const v = useContext(BubbleCtx);
  if (!v) throw new Error('useBubbleApp must be used inside <AppProvider>');
  return v;
}

export function useApp(): Api {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp must be used inside <AppProvider>');
  return v;
}

/* ------------------------------------------------------------------ */
/* View helpers                                                         */
/* ------------------------------------------------------------------ */
/** Message time with am/pm, e.g. "10:42 pm". */
export const formatTime = (ts: number) => clockTime(ts);

export interface ChatPreview {
  text: string;
  kind: 'text' | 'photo' | 'video' | 'voice' | 'poll' | 'contact' | 'location' | 'call' | 'callsDeleted';
  fromMe: boolean;
  /** kind 'call': how it went */
  call?: { missed: boolean; video: boolean; outgoing: boolean };
  status?: MessageStatus;
  sender?: string;
  time: string;
}

const voiceLength = (sec = 0) => `${Math.floor(Math.round(sec) / 60)}:${String(Math.round(sec) % 60).padStart(2, '0')}`;

/** Preview line for the chat list — derived from the latest message, falling back to seed text. */
/** chats with their newest call counted as activity (what the Chats list sorts by) */
function withLastCall(s: AppState, ids: ChatId[]) {
  const calls = latestCallByChat(s.callLogs, s.chats);
  return s.chats.filter((c) => ids.includes(c.id)).map((c) => ({ id: c.id, lastActivity: Math.max(c.lastActivity ?? 0, calls.get(c.id)?.at ?? 0) }));
}

/** what a message says in one line (chat list, reaction previews) */
function messageLine(last: Message): string {
  return last.deleted
    ? t('store.deletedMessage')
    : last.kind === 'image' ? (last.viewOnce ? t('store.photoViewOnce') : last.caption || t('common.photo'))
      : last.kind === 'video' ? (last.viewOnce ? t('store.videoViewOnce') : last.media?.gif ? last.caption || 'GIF' : last.caption || t('common.video'))
      : last.kind === 'voice' ? voiceLength(last.durationSec)
        : last.kind === 'poll' ? last.poll?.question ?? t('common.poll')
          : last.kind === 'contact' ? contactLabel(last.contact)
          : last.kind === 'location' ? locationLabel()
          : last.kind === 'document' ? `📄 ${last.media?.fileName ?? t('common.document')}`
            : last.kind === 'viewOnce' ? t('store.photoViewOnce') : last.text ?? '';
}

export function chatPreview(chat: Chat, messages: Message[] | undefined, lastCall?: CallLog, callsDeletedAt = 0): ChatPreview {
  const last = lastShown(messages, nowMs());
  // its newest calls were deleted from the call log: "Call log deleted", until something newer
  if (callsDeletedAt > (last?.createdAt ?? 0) && callsDeletedAt > (lastCall?.at ?? 0)) {
    return { text: t('calls.logDeleted'), kind: 'callsDeleted', fromMe: false, time: formatStamp(callsDeletedAt, nowMs()) };
  }
  // a reaction newer than the last message and call: "You reacted 😂 to “hi”"
  const rx = chat.lastReaction;
  const rxOn = rx && rx.at > (last?.createdAt ?? 0) && rx.at > (lastCall?.at ?? 0) ? messages?.find((x) => x.id === rx.msgId && !x.deleted) : undefined;
  if (rx && rxOn) {
    const quoted = plainPreview(nameMentions(messageLine(rxOn))).replace(/\s+/g, ' ');
    const short = quoted.length > 40 ? `${quoted.slice(0, 40)}…` : quoted;
    const mine = rx.by === 'me';
    return {
      text: mine ? t('store.youReacted', { emoji: rx.emoji, text: short }) : t('store.theyReacted', { name: firstName(rx.by), emoji: rx.emoji, text: short }),
      kind: 'text', fromMe: false, time: formatStamp(rx.at, nowMs()),
    };
  }
  // a call newer than the last message: "Missed voice call", "Video call · 2:31"
  const call = callPreviewKind(lastCall, last?.createdAt ?? 0);
  if (call && lastCall?.at) {
    const label = call.missed ? t(call.video ? 'calls.missedVideo' : 'calls.missedVoice') : t(call.video ? 'calls.videoCall' : 'calls.voiceCall');
    const dur = !call.missed && lastCall.durationSec ? ` · ${voiceLength(lastCall.durationSec)}` : '';
    return { text: label + dur, kind: 'call', call, fromMe: false, time: formatStamp(lastCall.at, nowMs()) };
  }
  if (!last) return { text: chat.preview, kind: 'text', fromMe: false, time: chat.time };
  const fromMe = last.senderId === 'me';
  const kind = last.kind === 'image' ? 'photo' : last.kind === 'video' ? 'video' : last.kind === 'voice' ? 'voice' : last.kind === 'poll' ? 'poll' : last.kind === 'contact' ? 'contact' : last.kind === 'location' ? 'location' : 'text';
  const text = messageLine(last);
  return {
    // formatting markers stripped, spoilers hidden
    text: plainPreview(nameMentions(text)).replace(/\s+/g, ' '), kind, fromMe, status: fromMe ? last.status : undefined,
    sender: chat.type === 'group' && !fromMe ? firstName(last.senderId) : undefined,
    time: last.server ? formatStamp(last.createdAt, nowMs()) : last.local ? formatTime(last.createdAt) : chat.time,
  };
}
