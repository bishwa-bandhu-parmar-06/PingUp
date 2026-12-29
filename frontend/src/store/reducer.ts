/** Pure state + reducer for Vaanio (no React, no React Native imports). Kept separate from AppStore.tsx so it can
 *  be unit-tested with node:test (see tests/). */
import { callLogs as seedCallLogs } from '@/data/calls';
import { seedChats } from '@/data/chats';
import { fallbackThread, seedMessages } from '@/data/messages';
import { people } from '@/data/people';
import { myStatusViewCount, myStatusViewers, seedBlocked, seedMutedStatus, statusUpdates } from '@/data/statuses';
import type {
  ActiveCall, Banner, CallLog, Chat, ChatId, IncomingCall, Message, MessageId, MessageStatus, MyStatusItem, PrivacyKey, PrivacyLevel, StatusUpdate, StatusViewer, UserId,
} from '@/data/types';
import { labelDays } from '@/services/api/mappers';
import { nowMs } from '@/lib/time';
import { t } from '@/i18n/core';
import type { ReadTickColor } from '@/theme/colors';
import { stampExpiry, visibleMessages } from '@/lib/disappearing';
import { expireMutes } from '@/lib/muteUntil';
import { applyMyVote } from '@/lib/polls';
import { previewAfterEdit, withEdit } from '@/lib/messageExtras';

export type SettingKey =
  | 'readReceipts' | 'hideTyping' | 'silenceUnknown'
  | 'adminOnlyMessages' | 'adminOnlyEdit' | 'approveMembers';
// Settings › Chats (Enter is send, media visibility, font size, reactions…) live in lib/chatSettings
export type DisappearingTimer = '24h' | '7d' | '90d' | 'off';

/** Call settings. Recording mode: "manual" = a Record button during calls (default); "auto" = start recording when
 *  a call connects — the other person is always told and can decline. */
export interface CallPrefs { lowData: boolean; recordingMode: 'manual' | 'auto' }
export const DEFAULT_CALL_PREFS: CallPrefs = { lowData: false, recordingMode: 'manual' };

export interface AppState {
  /** true when talking to the Vaanio API (EXPO_PUBLIC_API_URL set); false = offline demo data */
  live: boolean;
  /** live presence by user id (drives re-renders; the people registry holds the same data) */
  presence: Record<UserId, { online: boolean; lastSeenAt?: number }>;
  /** live: per chat, is there older history on the server and is a page loading */
  history: Record<ChatId, { hasMore: boolean; loading: boolean }>;
  chats: Chat[];
  /** live: the chat list came in (this phone's copy or the server); until then "No chats" isn't shown */
  chatsReady?: boolean;
  messages: Record<ChatId, Message[]>;
  online: boolean;
  readTick: ReadTickColor;
  disappearing: DisappearingTimer;
  settings: Record<SettingKey, boolean>;
  privacy: Record<PrivacyKey, PrivacyLevel>;
  profile: { name: string; about: string; avatarUrl?: string | null };
  /** Other people's statuses */
  statuses: StatusUpdate[];
  /** live: my own 24 h updates */
  myStatuses: MyStatusItem[];
  viewedStatus: Record<string, boolean>;
  /** My reaction (emoji) on someone else's status, by status id */
  statusReactions: Record<string, string>;
  /** Owners whose status updates are muted */
  mutedStatus: UserId[];
  /** Who viewed / reacted to MY status */
  myViewers: StatusViewer[];
  /** live: the update `myViewers` belongs to */
  myViewersOf?: string;
  myViewCount: number;
  /** Unseen reactions on my status (dot on the Updates tab) */
  unseenReactions: number;
  blocked: UserId[];
  /** WhatsApp "Keep chats archived": new messages don't pull a chat out of Archived */
  keepArchived: boolean;
  activeCall: ActiveCall | null;
  /** call waiting: the 1-to-1 call I put on hold to take another (at most one) */
  heldCall: ActiveCall | null;
  /** live: a call ringing on this phone */
  incomingCall: IncomingCall | null;
  /** live: signed in with Google and no mobile number yet → "Complete your profile" */
  needsMobileSetup: boolean;
  /** the account hasn't accepted the current Terms / Privacy Policy + age confirmation (DPDP consent) */
  needsConsent: boolean;
  /** Settings → Calls (saved on this phone) */
  callPrefs: CallPrefs;
  callLogs: CallLog[];
  banner: Banner | null;
  toast: string | null;
  /** Label of the toast's action button (e.g. "Undo"); the callback lives in the provider */
  toastAction: string | null;
}

export function initialState(opts: { live?: boolean } = {}): AppState {
  const live = !!opts.live;
  const messages: Record<ChatId, Message[]> = {};
  if (!live) for (const c of seedChats) messages[c.id] = seedMessages[c.id] ?? fallbackThread(c);
  return {
    live,
    presence: {},
    history: {},
    chats: live ? [] : seedChats,
    messages,
    online: false, // demo: start offline so the queued (clock) message is visible — tap "Reconnect" in a chat
    readTick: 'cyan',
    disappearing: 'off', // Off by default; the account's saved choice replaces it at sign-in
    settings: {
      readReceipts: true, hideTyping: false, silenceUnknown: false,
      adminOnlyMessages: false, adminOnlyEdit: true, approveMembers: true,
    },
    privacy: { lastSeen: 'contacts', photo: 'everyone', about: 'contacts', status: 'contacts' },
    profile: { name: people.me.name, about: people.me.about },
    statuses: live ? [] : statusUpdates,
    myStatuses: [],
    viewedStatus: {},
    statusReactions: {},
    mutedStatus: live ? [] : seedMutedStatus,
    myViewers: live ? [] : myStatusViewers,
    myViewCount: live ? 0 : myStatusViewCount,
    unseenReactions: 0,
    blocked: live ? [] : seedBlocked,
    keepArchived: true,
    activeCall: null,
    heldCall: null,
    incomingCall: null,
    needsMobileSetup: false,
    needsConsent: false,
    callPrefs: DEFAULT_CALL_PREFS,
    callLogs: live ? [] : seedCallLogs,
    banner: null,
    toast: null,
    toastAction: null,
  };
}

export type Action =
  | { type: 'ADD_MESSAGE'; message: Message }
  /** disappearing messages: drop everything whose expiresAt has passed */
  | { type: 'EXPIRE'; now: number }
  /** this chat's timer changed (+ the notice, when it was made on this phone — demo / self chat) */
  | { type: 'SET_CHAT_TIMER'; chatId: ChatId; seconds: number; notice?: Message }
  | { type: 'SET_STATUS'; chatId: ChatId; id: MessageId; status: MessageStatus }
  | { type: 'REACT'; chatId: ChatId; id: MessageId; emoji: string }
  | { type: 'STAR'; chatId: ChatId; id: MessageId }
  | { type: 'EDIT'; chatId: ChatId; id: MessageId; text: string; at?: number }
  | { type: 'DELETE'; chatId: ChatId; id: MessageId; forEveryone: boolean }
  | { type: 'VOTE'; chatId: ChatId; id: MessageId; optionId: string }
  | { type: 'MARK_READ'; chatId: ChatId }
  | { type: 'MARK_ALL_READ' }
  | { type: 'ADD_CHAT'; chat: Chat; messages: Message[] }
  | { type: 'TOGGLE_BLOCK'; personId: UserId }
  | { type: 'SET_ONLINE'; online: boolean }
  | { type: 'SET_READ_TICK'; value: ReadTickColor }
  | { type: 'SET_DISAPPEARING'; value: DisappearingTimer }
  | { type: 'SET_SETTING'; key: SettingKey; value: boolean }
  | { type: 'SET_PRIVACY'; key: PrivacyKey; value: PrivacyLevel }
  | { type: 'SET_PROFILE'; name: string; about: string }
  | { type: 'SET_AVATAR'; url: string | null }
  | { type: 'VIEW_STATUS'; id: string }
  | { type: 'REACT_STATUS'; id: string; emoji: string | null }
  | { type: 'TOGGLE_MUTE_STATUS'; personId: UserId }
  | { type: 'INCOMING_STATUS_REACTION'; personId: UserId; emoji: string; time: string; statusId?: string }
  | { type: 'SEEN_STATUS_REACTIONS' }
  | { type: 'SET_CALL'; call: ActiveCall | null }
  /** update the active call only if it's still the same call (late events are ignored) */
  | { type: 'PATCH_CALL'; callId: string; patch: Partial<ActiveCall> }
  | { type: 'SET_INCOMING_CALL'; call: IncomingCall | null }
  /** clear the ringing screen only if it's still that call */
  | { type: 'CLEAR_INCOMING_CALL'; callId: string }
  /** end the active call only if it's still that call (a held call then becomes the active one, still on hold) */
  | { type: 'END_CALL'; callId: string }
  /** call waiting: the active call goes on hold / the held call and the active one change places */
  | { type: 'HOLD_CALL'; callId: string }
  /** the active call moved into a group room: a call on hold stays on hold */
  | { type: 'MOVE_CALL'; callId: string }
  | { type: 'SWAP_CALLS' }
  | { type: 'SET_CALL_LOGS'; logs: CallLog[] }
  | { type: 'SET_NEEDS_MOBILE'; value: boolean }
  | { type: 'SET_NEEDS_CONSENT'; value: boolean }
  | { type: 'SET_CALL_PREFS'; prefs: Partial<CallPrefs> }
  | { type: 'BANNER'; banner: Banner | null }
  | { type: 'TOAST'; text: string | null; action?: string }
  // chat-list management (all take a list of ids so multi-select is one atomic update)
  | { type: 'ARCHIVE_CHATS'; ids: ChatId[]; archived: boolean }
  | { type: 'PIN_CHATS'; ids: ChatId[]; pinned: boolean }
  /** `until`: when the mute ends (epoch ms), null / omitted = Always */
  | { type: 'MUTE_CHATS'; ids: ChatId[]; muted: boolean; until?: number | null }
  /** timed mutes that have run out end on this phone too */
  | { type: 'EXPIRE_MUTES'; now: number }
  | { type: 'MARK_CHATS'; ids: ChatId[]; read: boolean }
  | { type: 'FAVORITE_CHATS'; ids: ChatId[]; favorite: boolean }
  | { type: 'DELETE_CHATS'; ids: ChatId[] }
  | { type: 'CLEAR_CHAT'; chatId: ChatId; keepStarred: boolean }
  | { type: 'EXIT_GROUP'; chatId: ChatId; at: number }
  /** Undo: put chats' list flags back exactly as they were */
  | { type: 'RESTORE_CHAT_FLAGS'; snapshot: ChatFlags[] }
  | { type: 'SET_KEEP_ARCHIVED'; value: boolean }
  /* ---- live (Vaanio API / socket) ---- */
  | { type: 'RESET'; state: AppState }
  /** replace the chat list with the server's (messages already loaded for kept chats stay) */
  | { type: 'HYDRATE_CHATS'; chats: Chat[]; keepUnread?: boolean }
  /** insert/update some chats (server truth for flags), keeping locally known members & typing */
  | { type: 'MERGE_CHATS'; chats: Chat[]; keepUnread?: boolean }
  | { type: 'UPDATE_CHAT'; chatId: ChatId; patch: Partial<Chat> }
  /** a page of history from the server, merged with local unsent bubbles */
  | { type: 'SET_MESSAGES'; chatId: ChatId; messages: Message[]; now: number }
  /** an older page (scrolling up) */
  | { type: 'PREPEND_MESSAGES'; chatId: ChatId; messages: Message[]; now: number }
  | { type: 'SET_HISTORY'; chatId: ChatId; hasMore?: boolean; loading: boolean }
  /** message:new / message:updated / send ack — matched by id, then by clientId */
  | { type: 'UPSERT_MESSAGE'; message: Message; now: number }
  /** local change to one of my messages (e.g. its file finished uploading) */
  | { type: 'PATCH_MESSAGE'; chatId: ChatId; id: MessageId; patch: Partial<Message> }
  | { type: 'STATUS_BULK'; chatId: ChatId; ids: MessageId[]; status: MessageStatus }
  | { type: 'REMOTE_DELETE'; chatId: ChatId; id: MessageId }
  | { type: 'REMOTE_HIDE'; ids: MessageId[] }
  | { type: 'REACTION_EVENT'; chatId: ChatId; id: MessageId; userId: UserId; emoji: string | null }
  | { type: 'POLL_UPDATE'; chatId: ChatId; id: MessageId; poll: NonNullable<Message['poll']> }
  | { type: 'TYPING_EVENT'; chatId: ChatId; userId: UserId; isTyping: boolean }
  | { type: 'PRESENCE'; userId: UserId; online: boolean; lastSeenAt?: number }
  | { type: 'SET_BLOCKED'; ids: UserId[] }
  | { type: 'SET_STATUS_FEED'; statuses: StatusUpdate[]; mine: MyStatusItem[]; muted: UserId[]; reactions: Record<string, string> }
  | { type: 'SET_MY_VIEWERS'; viewers: StatusViewer[]; statusId?: string }
  | { type: 'REMOVE_MY_STATUS'; id: string };

/** The per-chat list flags that selection actions change (what an Undo needs to restore). */
export type ChatFlags = Pick<Chat, 'id' | 'archived' | 'pinned' | 'muted' | 'mutedUntil' | 'unread' | 'markedUnread' | 'favorite'>;
export const MAX_PINNED = 3;

const mapMsg = (s: AppState, chatId: ChatId, id: MessageId, fn: (m: Message) => Message | null): AppState => {
  const list = s.messages[chatId];
  if (!list || !list.some((m) => m.id === id)) return s; // unknown id (e.g. late transport callback) → no-op
  const next = list.map((m) => (m.id === id ? stampStatus(m, fn(m)) : m)).filter(Boolean) as Message[];
  return { ...s, messages: { ...s.messages, [chatId]: next } };
};

/** Status only ever moves forward (a late/duplicate ack can't turn "read" back into "sent"). */
const STATUS_RANK: Record<MessageStatus, number> = { pending: 0, sent: 1, delivered: 2, read: 3 };

/** Message info: when one of my messages moves to sent / delivered / read, remember when (a step that was skipped —
 *  e.g. straight to read — gets the same time). */
export function stampStatus<T extends Message | null>(prev: Message, next: T, at = nowMs()): T {
  if (!next || next.senderId !== 'me' || !next.status || next.status === prev.status || next.status === 'pending') return next;
  const t = { ...next.statusAt };
  for (const k of ['sent', 'delivered', 'read'] as const) if (STATUS_RANK[k] <= STATUS_RANK[next.status] && !t[k]) t[k] = at;
  return { ...next, statusAt: t };
}

const toggleIn = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** Apply `fn` to the chats whose id is in `ids`. */
/** after a reaction changed: the chat remembers the newest one (or forgets it when that one was taken back) */
function noteReaction(s: AppState, chatId: ChatId, msgId: MessageId, by: UserId): AppState {
  const m = s.messages[chatId]?.find((x) => x.id === msgId);
  const now = m?.reactions?.find((r) => (by === 'me' ? r.mine : r.userIds?.includes(by)))?.emoji ?? null;
  return mapChats(s, [chatId], (c) => now
    ? { ...c, lastReaction: { by, emoji: now, msgId, at: nowMs() } }
    : c.lastReaction?.by === by && c.lastReaction.msgId === msgId ? { ...c, lastReaction: undefined } : c);
}

const mapChats = (s: AppState, ids: ChatId[], fn: (c: Chat) => Chat): AppState => {
  const set = new Set(ids);
  if (!s.chats.some((c) => set.has(c.id))) return s;
  return { ...s, chats: s.chats.map((c) => (set.has(c.id) ? fn(c) : c)) };
};

/** "Deleted for everyone" — content gone, bubble stays as a tombstone. */
export const tombstoned = (m: Message): Message =>
  ({ ...m, deleted: true, text: undefined, caption: undefined, poll: undefined, reactions: [], kind: 'text', replyTo: undefined, starred: false, media: undefined });

/** One person's reaction changed (null = removed); rebuilt from per-user lists so counts stay exact. */
export function withReaction(m: Message, userId: UserId, emoji: string | null): Message {
  if (m.deleted) return m;
  // my own reaction is marked by `mine` (REACT doesn't list me): it must survive someone else's
  const who = (r: NonNullable<Message['reactions']>[number]) => [...(r.userIds ?? []).filter((u) => u !== 'me'), ...(r.mine ? ['me'] : [])];
  const rs = (m.reactions ?? []).map((r) => ({ ...r, userIds: who(r).filter((u) => u !== userId) }));
  if (emoji) {
    const r = rs.find((x) => x.emoji === emoji);
    if (r) r.userIds = [...r.userIds, userId];
    else rs.push({ emoji, count: 0, userIds: [userId] });
  }
  const reactions = rs.map((r) => ({ emoji: r.emoji, userIds: r.userIds, count: r.userIds.length, mine: r.userIds.includes('me') })).filter((r) => r.count > 0);
  return { ...m, reactions };
}

export function reducer(s: AppState, a: Action): AppState {
  switch (a.type) {
    case 'ADD_MESSAGE': {
      const { chatId } = a.message;
      const list = s.messages[chatId] ?? [];
      if (list.some((m) => m.id === a.message.id)) return s; // idempotent
      // sent while the chat's disappearing timer is on → it carries its expiry (text, media, voice, docs…)
      const timer = s.chats.find((c) => c.id === chatId)?.disappearingSeconds;
      const message = a.message.senderId === 'me' ? stampExpiry(a.message, timer) : a.message;
      return {
        ...s,
        messages: { ...s.messages, [chatId]: [...list, message] },
        chats: s.chats.map((c) =>
          c.id === chatId
            ? { ...c, lastActivity: a.message.createdAt, archived: s.keepArchived ? c.archived : false, markedUnread: a.message.senderId === 'me' ? false : c.markedUnread }
            : c,
        ),
      };
    }
    case 'SET_STATUS':
      return mapMsg(s, a.chatId, a.id, (m) =>
        m.status && STATUS_RANK[a.status] <= STATUS_RANK[m.status] ? m : { ...m, status: a.status },
      );
    case 'REACT':
      return noteReaction(mapMsg(s, a.chatId, a.id, (m) => {
        if (m.deleted) return m;
        const rs = [...(m.reactions ?? [])];
        const mine = rs.findIndex((r) => r.mine);
        if (mine >= 0) {
          const r = rs[mine];
          rs[mine] = { ...r, count: r.count - 1, mine: false };
          if (r.emoji === a.emoji) return { ...m, reactions: rs.filter((x) => x.count > 0) };
        }
        const i = rs.findIndex((r) => r.emoji === a.emoji);
        if (i >= 0) rs[i] = { ...rs[i], count: rs[i].count + 1, mine: true };
        else rs.push({ emoji: a.emoji, count: 1, mine: true });
        return { ...m, reactions: rs.filter((x) => x.count > 0) };
      }), a.chatId, a.id, 'me');
    case 'STAR':
      return mapMsg(s, a.chatId, a.id, (m) => (m.deleted ? m : { ...m, starred: !m.starred }));
    case 'EDIT':
      // a sent message keeps the version before (Message info › Edit history)
      return mapMsg(s, a.chatId, a.id, (m) => (m.senderId !== 'me' || m.deleted || !a.text ? m : m.server ? withEdit(m, a.text, a.at ?? Date.now()) : { ...m, text: a.text, edited: true, linkPreview: previewAfterEdit(m, a.text) }));
    case 'DELETE':
      return mapMsg(s, a.chatId, a.id, (m) =>
        a.forEveryone && m.senderId === 'me'
          ? tombstoned(m)
          : null,
      );
    case 'VOTE':
      return mapMsg(s, a.chatId, a.id, (m) => (m.poll ? { ...m, poll: applyMyVote(m.poll, a.optionId) } : m));
    case 'MARK_READ':
      return { ...s, chats: s.chats.map((c) => (c.id === a.chatId && (c.unread || c.markedUnread) ? { ...c, unread: 0, markedUnread: false } : c)) };
    case 'MARK_ALL_READ':
      return { ...s, chats: s.chats.map((c) => (c.unread || c.markedUnread ? { ...c, unread: 0, markedUnread: false } : c)) };
    case 'ADD_CHAT':
      if (s.chats.some((c) => c.id === a.chat.id)) return s;
      return { ...s, chats: [a.chat, ...s.chats], messages: { ...s.messages, [a.chat.id]: a.messages } };
    case 'TOGGLE_BLOCK':
      return { ...s, blocked: toggleIn(s.blocked, a.personId) };
    case 'SET_ONLINE':
      return s.online === a.online ? s : { ...s, online: a.online };
    case 'SET_READ_TICK':
      return { ...s, readTick: a.value };
    case 'SET_DISAPPEARING':
      return { ...s, disappearing: a.value };
    case 'SET_SETTING':
      return { ...s, settings: { ...s.settings, [a.key]: a.value } };
    case 'SET_PRIVACY':
      return { ...s, privacy: { ...s.privacy, [a.key]: a.value } };
    case 'SET_PROFILE':
      return { ...s, profile: { ...s.profile, name: a.name, about: a.about } };
    case 'SET_AVATAR':
      return { ...s, profile: { ...s.profile, avatarUrl: a.url } };
    case 'VIEW_STATUS':
      return s.viewedStatus[a.id] ? s : { ...s, viewedStatus: { ...s.viewedStatus, [a.id]: true } };
    case 'REACT_STATUS': {
      const next = { ...s.statusReactions };
      if (a.emoji) next[a.id] = a.emoji;
      else delete next[a.id];
      return { ...s, statusReactions: next };
    }
    case 'TOGGLE_MUTE_STATUS':
      return { ...s, mutedStatus: toggleIn(s.mutedStatus, a.personId) };
    case 'INCOMING_STATUS_REACTION': {
      // live: the list shown may be another update's; counts come with the reloaded feed
      if (a.statusId && a.statusId !== s.myViewersOf) return { ...s, unseenReactions: s.unseenReactions + 1 };
      const existing = s.myViewers.find((v) => v.personId === a.personId);
      const viewer: StatusViewer = { personId: a.personId, time: a.time, reaction: a.emoji };
      return {
        ...s,
        myViewers: [viewer, ...s.myViewers.filter((v) => v.personId !== a.personId)],
        myViewCount: existing ? s.myViewCount : s.myViewCount + 1,
        unseenReactions: s.unseenReactions + 1,
      };
    }
    case 'SEEN_STATUS_REACTIONS':
      return s.unseenReactions ? { ...s, unseenReactions: 0 } : s;
    case 'SET_CALL':
      return { ...s, activeCall: a.call };
    case 'PATCH_CALL':
      if (s.activeCall?.callId === a.callId) return { ...s, activeCall: { ...s.activeCall, ...a.patch } };
      return s.heldCall?.callId === a.callId ? { ...s, heldCall: { ...s.heldCall, ...a.patch } } : s;
    case 'END_CALL':
      if (s.activeCall?.callId === a.callId) return { ...s, activeCall: s.heldCall, heldCall: null };
      return s.heldCall?.callId === a.callId ? { ...s, heldCall: null } : s;
    case 'HOLD_CALL':
      return s.activeCall?.callId === a.callId && !s.heldCall ? { ...s, heldCall: { ...s.activeCall, heldByMe: true }, activeCall: null } : s;
    case 'MOVE_CALL':
      return s.activeCall?.callId === a.callId ? { ...s, activeCall: null } : s;
    case 'SWAP_CALLS':
      return s.heldCall ? { ...s, activeCall: { ...s.heldCall, heldByMe: false }, heldCall: s.activeCall ? { ...s.activeCall, heldByMe: true } : null } : s;
    case 'SET_INCOMING_CALL':
      return { ...s, incomingCall: a.call };
    case 'CLEAR_INCOMING_CALL':
      return s.incomingCall?.callId === a.callId ? { ...s, incomingCall: null } : s;
    case 'SET_CALL_LOGS':
      return { ...s, callLogs: a.logs };
    case 'SET_NEEDS_MOBILE':
      return { ...s, needsMobileSetup: a.value };
    case 'SET_NEEDS_CONSENT':
      return { ...s, needsConsent: a.value };
    case 'SET_CALL_PREFS':
      return { ...s, callPrefs: { ...s.callPrefs, ...a.prefs } };
    case 'BANNER':
      return { ...s, banner: a.banner };
    case 'TOAST':
      return { ...s, toast: a.text, toastAction: a.text ? a.action ?? null : null };
    case 'ARCHIVE_CHATS':
      // like WhatsApp, archiving unpins (archived chats can't be pinned in the main list)
      return mapChats(s, a.ids, (c) => (a.archived ? { ...c, archived: true, pinned: false } : { ...c, archived: false }));
    case 'PIN_CHATS':
      if (a.pinned && !canPin(s.chats, a.ids)) return s; // over the pin limit — the UI explains
      return mapChats(s, a.ids, (c) => (c.archived ? c : { ...c, pinned: a.pinned }));
    case 'MUTE_CHATS':
      return mapChats(s, a.ids, (c) => ({ ...c, muted: a.muted, mutedUntil: a.muted ? a.until ?? null : undefined }));
    case 'EXPIRE_MUTES': {
      const chats = expireMutes(s.chats, a.now);
      return chats === s.chats ? s : { ...s, chats };
    }
    case 'MARK_CHATS':
      return mapChats(s, a.ids, (c) => (a.read ? { ...c, unread: 0, markedUnread: false } : c.unread ? c : { ...c, markedUnread: true }));
    case 'FAVORITE_CHATS':
      return mapChats(s, a.ids, (c) => ({ ...c, favorite: a.favorite }));
    case 'DELETE_CHATS': {
      const set = new Set(a.ids);
      if (!s.chats.some((c) => set.has(c.id))) return s;
      const messages = { ...s.messages };
      for (const id of a.ids) delete messages[id];
      return { ...s, chats: s.chats.filter((c) => !set.has(c.id)), messages };
    }
    case 'CLEAR_CHAT': {
      if (!s.messages[a.chatId]) return s;
      const kept = a.keepStarred ? s.messages[a.chatId].filter((m) => m.starred && !m.deleted) : [];
      return {
        ...s,
        messages: { ...s.messages, [a.chatId]: kept },
        chats: s.chats.map((c) =>
          c.id === a.chatId
            ? { ...c, preview: '', previewKind: undefined, previewFromMe: false, previewStatus: undefined, previewSender: undefined, time: '', unread: 0, markedUnread: false }
            : c,
        ),
      };
    }
    case 'EXIT_GROUP': {
      const chat = s.chats.find((c) => c.id === a.chatId);
      if (!chat || chat.type !== 'group' || chat.left) return s;
      const sys: Message = { id: `${chat.id}-left-${a.at}`, chatId: chat.id, senderId: 'system', kind: 'system', text: t('store.youLeft'), createdAt: a.at, local: true };
      return {
        ...s,
        chats: s.chats.map((c) =>
          c.id === chat.id ? { ...c, left: true, pinned: false, memberIds: c.memberIds.filter((m) => m !== 'me'), adminIds: c.adminIds?.filter((m) => m !== 'me') } : c,
        ),
        messages: { ...s.messages, [chat.id]: [...(s.messages[chat.id] ?? []), sys] },
      };
    }
    case 'RESTORE_CHAT_FLAGS': {
      const byId = new Map(a.snapshot.map((f) => [f.id, f]));
      return mapChats(s, [...byId.keys()], (c) => ({ ...c, ...byId.get(c.id)! }));
    }
    case 'SET_KEEP_ARCHIVED':
      return { ...s, keepArchived: a.value };

    /* ---------------- live ---------------- */
    case 'RESET':
      return a.state;
    case 'HYDRATE_CHATS': {
      const old = new Map(s.chats.map((c) => [c.id, c]));
      const chats = a.chats.map((c) => mergeChat(old.get(c.id), c, a.keepUnread));
      // a chat created a moment ago can be missing from a list fetched just before it existed: keep any
      // chat that still has messages waiting to go out, so they aren't stranded
      const incoming = new Set(chats.map((c) => c.id));
      for (const c of s.chats) {
        if (!incoming.has(c.id) && (s.messages[c.id] ?? []).some((m) => m.senderId === 'me' && m.status === 'pending')) chats.push(c);
      }
      const keep = new Set(chats.map((c) => c.id));
      const messages: Record<ChatId, Message[]> = {};
      for (const [id, list] of Object.entries(s.messages)) if (keep.has(id)) messages[id] = list;
      return { ...s, chats, messages, chatsReady: true };
    }
    case 'MERGE_CHATS': {
      if (!a.chats.length) return s;
      const incoming = new Map(a.chats.map((c) => [c.id, c]));
      const chats = s.chats.map((c) => (incoming.has(c.id) ? mergeChat(c, incoming.get(c.id)!, a.keepUnread) : c));
      for (const c of a.chats) if (!s.chats.some((x) => x.id === c.id)) chats.unshift(c);
      return { ...s, chats };
    }
    case 'UPDATE_CHAT':
      return mapChats(s, [a.chatId], (c) => ({ ...c, ...a.patch }));
    case 'SET_MESSAGES': {
      const prev = s.messages[a.chatId] ?? [];
      const serverIds = new Set(a.messages.map((m) => m.id));
      const serverClientIds = new Set(a.messages.map((m) => m.clientId).filter(Boolean));
      // keep my unsent/optimistic bubbles that the server doesn't know yet, and older loaded history
      const oldest = a.messages[0]?.createdAt ?? Infinity;
      const keepOlder = prev.filter((m) => m.server && m.createdAt < oldest && !serverIds.has(m.id));
      const keepLocal = prev.filter((m) => !m.server && !serverIds.has(m.id) && !serverClientIds.has(m.clientId ?? m.id));
      const merged = [...keepOlder, ...a.messages.map((m) => keepHigherStatus(prev.find((p) => p.id === m.id), m)), ...keepLocal].sort(byTime);
      return { ...s, messages: { ...s.messages, [a.chatId]: labelDays(merged, a.now) } };
    }
    case 'PREPEND_MESSAGES': {
      const prev = s.messages[a.chatId] ?? [];
      const have = new Set(prev.map((m) => m.id));
      const older = a.messages.filter((m) => !have.has(m.id));
      if (!older.length) return s;
      return { ...s, messages: { ...s.messages, [a.chatId]: labelDays([...older, ...prev].sort(byTime), a.now) } };
    }
    case 'SET_HISTORY': {
      const prev = s.history[a.chatId] ?? { hasMore: false, loading: false };
      const next = { hasMore: a.hasMore ?? prev.hasMore, loading: a.loading };
      return prev.hasMore === next.hasMore && prev.loading === next.loading ? s : { ...s, history: { ...s.history, [a.chatId]: next } };
    }
    case 'UPSERT_MESSAGE': {
      const m = a.message;
      const list = s.messages[m.chatId] ?? [];
      let idx = list.findIndex((x) => x.id === m.id);
      if (idx < 0 && m.clientId) idx = list.findIndex((x) => x.senderId === 'me' && (x.clientId === m.clientId || x.id === m.clientId));
      const isNew = idx < 0;
      const next = isNew
        ? [...list, m].sort(byTime)
        : list.map((x, i) => (i === idx
          ? keepHigherStatus(x, { ...x, ...m, dayLabel: x.dayLabel, media: m.media && x.media?.localUri ? { ...m.media, localUri: x.media.localUri } : m.media ?? x.media })
          : x));
      const incoming = isNew && m.senderId !== 'me' && m.kind !== 'system';
      return {
        ...s,
        messages: { ...s.messages, [m.chatId]: labelDays(next, a.now) },
        chats: s.chats.map((c) =>
          c.id !== m.chatId || !isNew
            ? c
            : {
                ...c,
                lastActivity: Math.max(c.lastActivity ?? 0, m.createdAt),
                unread: incoming ? c.unread + 1 : c.unread,
                archived: incoming && !s.keepArchived ? false : c.archived,
                markedUnread: m.senderId === 'me' ? false : c.markedUnread,
                typing: incoming && c.typingUserId === m.senderId ? false : c.typing,
                // a new message brings a deleted chat back; my own message clears "deleted"
              },
        ),
      };
    }
    case 'PATCH_MESSAGE':
      return mapMsg(s, a.chatId, a.id, (m) => ({ ...m, ...a.patch }));
    case 'STATUS_BULK': {
      const ids = new Set(a.ids);
      const list = s.messages[a.chatId];
      if (!list || !list.some((m) => ids.has(m.id))) return s;
      return {
        ...s,
        messages: {
          ...s.messages,
          [a.chatId]: list.map((m) => (ids.has(m.id) && m.status && STATUS_RANK[a.status] > STATUS_RANK[m.status] ? stampStatus(m, { ...m, status: a.status }) : m)),
        },
      };
    }
    case 'REMOTE_DELETE':
      return mapMsg(s, a.chatId, a.id, tombstoned);
    case 'EXPIRE': {
      let changed = false;
      const messages: Record<ChatId, Message[]> = {};
      for (const [chatId, list] of Object.entries(s.messages)) {
        const kept = visibleMessages(list, a.now);
        if (kept !== list) changed = true;
        messages[chatId] = kept;
      }
      return changed ? { ...s, messages } : s;
    }
    case 'SET_CHAT_TIMER': {
      const next = mapChats(s, [a.chatId], (c) => ({ ...c, disappearingSeconds: a.seconds }));
      if (!a.notice) return next;
      const list = next.messages[a.chatId] ?? [];
      if (list.some((m) => m.id === a.notice!.id)) return next;
      return { ...next, messages: { ...next.messages, [a.chatId]: [...list, a.notice] } };
    }
    case 'REMOTE_HIDE': {
      const ids = new Set(a.ids);
      let changed = false;
      const messages: Record<ChatId, Message[]> = {};
      for (const [chatId, list] of Object.entries(s.messages)) {
        const kept = list.filter((m) => !ids.has(m.id));
        if (kept.length !== list.length) changed = true;
        messages[chatId] = kept;
      }
      return changed ? { ...s, messages } : s;
    }
    case 'REACTION_EVENT':
      return noteReaction(mapMsg(s, a.chatId, a.id, (m) => withReaction(m, a.userId, a.emoji)), a.chatId, a.id, a.userId);
    case 'POLL_UPDATE':
      return mapMsg(s, a.chatId, a.id, (m) => (m.deleted ? m : { ...m, poll: a.poll }));
    case 'TYPING_EVENT':
      return mapChats(s, [a.chatId], (c) =>
        a.isTyping ? { ...c, typing: true, typingUserId: a.userId } : c.typingUserId === a.userId ? { ...c, typing: false, typingUserId: undefined } : c,
      );
    case 'PRESENCE': {
      const prev = s.presence[a.userId];
      if (prev && prev.online === a.online && prev.lastSeenAt === a.lastSeenAt) return s;
      return { ...s, presence: { ...s.presence, [a.userId]: { online: a.online, lastSeenAt: a.lastSeenAt } } };
    }
    case 'SET_BLOCKED':
      return { ...s, blocked: a.ids };
    case 'SET_STATUS_FEED':
      return {
        ...s,
        statuses: a.statuses,
        myStatuses: a.mine,
        mutedStatus: a.muted,
        statusReactions: a.reactions,
        myViewCount: a.mine.reduce((n, x) => n + x.viewCount, 0),
      };
    case 'SET_MY_VIEWERS':
      return { ...s, myViewers: a.viewers, myViewersOf: a.statusId };
    case 'REMOVE_MY_STATUS': {
      const myStatuses = s.myStatuses.filter((x) => x.id !== a.id);
      return { ...s, myStatuses, myViewCount: myStatuses.reduce((n, x) => n + x.viewCount, 0) };
    }
    default:
      return s;
  }
}

const byTime = (x: Message, y: Message) => x.createdAt - y.createdAt;

/** Ticks never go backwards when a stale copy of a message arrives. */
function keepHigherStatus(prev: Message | undefined, next: Message): Message {
  if (!prev?.status || !next.status) return next;
  const statusAt = prev.statusAt || next.statusAt ? { ...next.statusAt, ...prev.statusAt } : undefined;
  return STATUS_RANK[prev.status] > STATUS_RANK[next.status] ? { ...next, status: prev.status, statusAt } : stampStatus(prev, { ...next, statusAt });
}

/** Server flags win; members/admins/info fetched separately and the live typing flag are kept. */
function mergeChat(old: Chat | undefined, next: Chat, keepUnread = false): Chat {
  if (!old) return next;
  return {
    ...old,
    ...next,
    // an unnamed group is titled by its members as this phone knows them, not by the server's text
    title: old.named === false && next.type === 'group' ? old.title : next.title,
    memberIds: old.memberIds.length > next.memberIds.length ? old.memberIds : next.memberIds,
    adminIds: next.adminIds && old.adminIds && old.adminIds.length > next.adminIds.length ? old.adminIds : next.adminIds ?? old.adminIds,
    moderatorIds: next.moderatorIds && old.moderatorIds && old.moderatorIds.length > next.moderatorIds.length ? old.moderatorIds : next.moderatorIds ?? old.moderatorIds,
    inviteLink: next.inviteLink ?? old.inviteLink,
    createdBy: next.createdBy ?? old.createdBy,
    createdOn: next.createdOn ?? old.createdOn,
    // end-to-end encrypted: only this phone knows how many are unread
    unread: keepUnread ? old.unread : next.unread,
    typing: old.typing,
    typingUserId: old.typingUserId,
    lastActivity: Math.max(old.lastActivity ?? 0, next.lastActivity ?? 0) || undefined,
  };
}

/* ------------------------------------------------------------------ */
/* Selectors                                                           */
/* ------------------------------------------------------------------ */
export const pendingMessages = (s: AppState): Message[] =>
  Object.values(s.messages).flatMap((list) => list.filter((m) => m.senderId === 'me' && m.status === 'pending'));

export const starredMessages = (s: AppState): { chat: Chat; message: Message }[] =>
  s.chats.flatMap((chat) => (s.messages[chat.id] ?? []).filter((m) => m.starred && !m.deleted).map((message) => ({ chat, message })));

/** Snapshot of the list flags for these chats — dispatch RESTORE_CHAT_FLAGS with it to undo. */
export const chatFlagsSnapshot = (s: AppState, ids: ChatId[]): ChatFlags[] =>
  s.chats
    .filter((c) => ids.includes(c.id))
    .map(({ id, archived, pinned, muted, mutedUntil, unread, markedUnread, favorite }) => ({ id, archived, pinned, muted, mutedUntil, unread, markedUnread, favorite }));

/** Would pinning these chats stay within the pin limit? (already-pinned ones don't count twice) */
export function canPin(chats: Chat[], ids: ChatId[]): boolean {
  const pinned = new Set(chats.filter((c) => c.pinned && !c.archived).map((c) => c.id));
  for (const id of ids) pinned.add(id);
  return pinned.size <= MAX_PINNED;
}

export const isUnread = (c: Chat) => c.unread > 0 || !!c.markedUnread;

export type ChatFilter = 'all' | 'unread' | 'favorites' | 'groups';
/** Filter-pill + search logic for the chat lists (pure). */
export function filterChats(
  chats: Chat[],
  opts: { filter?: ChatFilter; archived?: boolean; term?: string; messages?: Record<ChatId, Message[]> } = {},
): Chat[] {
  const { filter = 'all', archived = false, messages } = opts;
  const term = (opts.term ?? '').trim().toLowerCase();
  return sortChats(chats.filter((c) => !!c.archived === archived)).filter((c) => {
    if (filter === 'unread' && !isUnread(c)) return false;
    if (filter === 'favorites' && !c.favorite) return false;
    if (filter === 'groups' && c.type !== 'group') return false;
    if (!term) return true;
    return (
      c.title.toLowerCase().includes(term) ||
      c.preview.toLowerCase().includes(term) ||
      (messages?.[c.id] ?? []).some((m) => !m.deleted && !!m.text?.toLowerCase().includes(term))
    );
  });
}

/** Archived row summary: chats with unread messages, and total archived. */
export function archivedSummary(chats: Chat[]) {
  const archived = chats.filter((c) => c.archived);
  return { total: archived.length, unread: archived.filter(isUnread).length };
}

/** Which way each toggle in the contextual action bar points for the current selection. */
export function selectionState(chats: Chat[], ids: ChatId[]) {
  const sel = chats.filter((c) => ids.includes(c.id));
  const all = (p: (c: Chat) => boolean) => sel.length > 0 && sel.every(p);
  return {
    count: sel.length,
    /** every selected chat is pinned → the button unpins */
    allPinned: all((c) => !!c.pinned),
    allMuted: all((c) => !!c.muted),
    allFavorite: all((c) => !!c.favorite),
    /** any selected chat is unread → "Mark as read", otherwise "Mark as unread" */
    anyUnread: sel.some(isUnread),
    single: sel.length === 1 ? sel[0] : undefined,
    activeGroups: sel.filter((c) => c.type === 'group' && !c.left),
  };
}

/** Pinned first (seed order), then by most recent local activity, then seed order. */
export function sortChats(chats: Chat[]): Chat[] {
  return chats
    .map((c, i) => ({ c, i }))
    .sort((x, y) => Number(!!y.c.pinned) - Number(!!x.c.pinned) || (y.c.lastActivity ?? 0) - (x.c.lastActivity ?? 0) || x.i - y.i)
    .map(({ c }) => c);
}
