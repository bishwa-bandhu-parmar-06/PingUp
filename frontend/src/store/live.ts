/** Live mode: keeps the store in sync with the Vaanio API. */
import { contactText, locationText } from '@/lib/shareCards';
import type { Dispatch } from 'react';
import type { Socket } from 'socket.io-client';
import { offlineMessage } from '@/lib/connectivity';
import { t } from '@/i18n/core';
import { ApiError, type ApiClient } from '@/services/api/client';
import { clearLivePeople, getPerson, registerPeople, savedNameOf, setPresence } from '@/data/people';
import { isMessageRequest } from '@/lib/messageRequests';
import { reloadLocalStores } from '@/lib/localExtras';
import { scheduleHooks } from '@/lib/scheduleHooks';
import { reminderHooks } from '@/lib/reminderHooks';
import type { CallLog, Chat, ChatId, Message, MessageId, UserId } from '@/data/types';
import {
  asMe, eventPeople, fromGroupInfo, statusTime, toChat as toChatBase, toGroupAvatar, toMessage, toPerson, toPoll, toStatusFeed, toViewers, freshFeed,
  type ChatDTO, type GroupInfoDTO, type MessageDTO, type PublicUserDTO, type StatusDTO, type StatusFeedDTO, type StatusViewerDTO,
} from '@/services/api/mappers';
import type { SocketManager } from '@/services/socket/manager';
import { createBackoff } from '@/lib/backoff';
import { initialState, type Action, type AppState } from './reducer';
import type { Logger } from '@/lib/logger';
import { linksIn } from '@/lib/chatMedia';
import { transfers } from '@/lib/transfers';
import { muteSecondsLeft, parseMutedUntil } from '@/lib/muteUntil';
import { nextVote } from '@/lib/polls';
import { addOp, blockedOverlay, chatOverlay, deletedStatuses, meOverlay, mutedOverlay, parseOps, type ChatActionName, type PendingOp, type SettingsPatch } from './pendingOps';
import type { MediaStore } from '@/lib/storage/mediaStore';
import { createSecureMessaging, SIGNED_OUT, signedOut, type SecureCtxIncoming, type SecureDeps } from './secure';
import { secondsToDefault } from '@/lib/disappearing';
import { autoDownloadAllowed, recordUsage } from '@/lib/dataSettingsCore';
import { silenceIncoming, wasSilenced } from '@/lib/callSilenceCore';
import { noteRingUntil } from '@/lib/ringRulesCore';
import { pushCallReaction } from '@/lib/callReactions';
import { cacheIce, fallbackIce, freshIce, hasTurn, type IceCache } from '@/lib/rtc/ice';
import { callErrorText } from '@/lib/rtc/callErrors';
import { addErrorText, lostCallRoom, MAX_ROOM_PEOPLE, notRungText } from '@/lib/rtc/groupCallCore';
import { statusHooks, type ArchiveSource } from '@/lib/statusHooks';
import { sendAt } from '@/lib/statusSchedule';
import type { StatusTextStyle } from '@/lib/statusStyle';

/** A chat-list row, plus when its mute ends (the server sends `mutedUntil`; "Always" = null). */
function toChat(c: ChatDTO, myId: string, now: number): Chat {
  const chat = toChatBase(c, myId, now);
  const until = parseMutedUntil((c as ChatDTO & { mutedUntil?: string | null }).mutedUntil, !!c.muted);
  // false = a message request; older servers don't send it (= accepted)
  return { ...chat, mutedUntil: until, accepted: (c as ChatDTO & { accepted?: boolean }).accepted !== false };
}

/** A song picked for a status (a file on this phone) and the part of it that plays. */
export interface StatusMusicPick { uri: string; mimeType: string; title: string; artist?: string; startSec: number; durationSec: number }

/** My status privacy (account setting): which audience, and both people lists. */
export interface StatusAudience { audience: 'contacts' | 'except' | 'only'; except: UserId[]; only: UserId[] }

/** A status to post: text or photo, plus who sees it and who's mentioned (@). */
export type StatusPost = (
  | { kind: 'text'; text: string; background: string; font?: string; style?: StatusTextStyle; music?: StatusMusicPick }
  | { kind: 'image'; uri: string; mimeType: string; caption?: string; music?: StatusMusicPick }
  | { kind: 'video'; uri: string; mimeType: string; caption?: string; durationSec?: number; music?: StatusMusicPick; /** stickers / text / drawing: a see-through PNG */ overlayUri?: string }
  | { kind: 'voice'; uri: string; mimeType: string; background: string; durationSec: number }
) & {
  audience?: 'contacts' | 'close_friends';
  mentions?: UserId[];
  /** viewers may share it (forward it, or add it to their own status) */
  allowShare?: boolean;
  /** made once per status: posting it again after a lost answer doesn't make a second one */
  clientId?: string;
  /** post later (epoch ms): the server keeps it and posts it then */
  scheduleAt?: number;
};

/** POST /users/lookup-number → which Vaanio user (if any) has this number. */
export interface NumberLookup { number: string; self: boolean; userId: UserId | null }

/** WebRTC ICE server (STUN / TURN) as the server sends it */
/** WhatsApp "Group permissions" (true = only admins) */
export interface GroupPermissions { adminOnlyAdd?: boolean; adminOnlyInvite?: boolean; approvalRequired?: boolean; adminOnlyMessages?: boolean; adminOnlyEdit?: boolean; slowModeSeconds?: number }
export interface NewGroupOptions { disappearingSeconds?: number; permissions?: GroupPermissions }
export type GroupPatch = { title?: string; description?: string; avatarUrl?: string | null } & GroupPermissions;
export interface GroupInvitePreview { chatId: string | null; title: string; description: string | null; avatarUrl: string | null; memberCount: number; approvalRequired: boolean; alreadyMember: boolean; requested: boolean }

export interface IceServer { urls: string | string[]; username?: string; credential?: string }
/** "Add participant": a live 1-to-1 call became a group call room (same id); I send offers to `peers` */
export interface CallMove {
  callId: string;
  room: { roomId: string; media: 'voice' | 'video'; hostId: string; chatId: string | null; linkCode: string | null; joined: string[]; ringing: string[]; knocking: string[]; peers: string[] };
}

/** The other side always ends a call that isn't answered; this is for when that message got lost. */
const RING_LIMIT_MS = 75_000;
const newId = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
/** "Status · …" above a reply to a status */
const statusQuote = (s: { kind?: string; text?: string | null; caption?: string | null }) =>
  `Status · ${s.kind === 'text' ? (s.text ?? '').slice(0, 80) : s.caption || (s.kind === 'video' ? 'Video' : s.kind === 'voice' ? 'Voice' : 'Photo')}`;

const getPersonName = (id: string) => getPerson(id).name;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type { ChatActionName } from './pendingOps';

interface MeDTO {
  id: string;
  name: string;
  username: string;
  about: string;
  avatarUrl?: string | null;
  needsMobileSetup?: boolean;
  /** absent on servers older than consent capture */
  consent?: { needsConsent: boolean };
  settings: { readReceipts: boolean; keepArchived: boolean; defaultDisappearingSeconds?: number };
}

export interface LiveDeps {
  /** injected so the whole sync layer runs in Node tests against a real backend */
  api: ApiClient;
  sockets: Pick<SocketManager, 'connect' | 'get' | 'emitWithAck' | 'onLifecycle'> & Partial<Pick<SocketManager, 'wake' | 'emitReconnecting'>>;
  dispatch: Dispatch<Action>;
  getState: () => AppState;
  /** Read a picked / recorded file. Default: fetch(file://…).blob() (React Native). Tests inject Node Blobs. */
  readFile?: (uri: string) => Promise<Blob>;
  toast: (text: string) => void;
  /** in-app banner (someone reacted to my status, missed call, …) */
  notify?: (b: { personId: string; title: string; body: string; href?: string; media?: 'voice' | 'video'; callId?: string; /** phone notification it replaces */ tag?: string }) => void;
  /** the phone's PingUp/ folder: keep a copy of what I send, download what I receive */
  media?: Pick<MediaStore, 'saveSent' | 'linkSent' | 'ensureReceived' | 'removeForMessage' | 'localUri'> & Partial<Pick<MediaStore, 'removeForMessages' | 'removeForChat'>>;
  /** diagnostics log (never message text, tokens or numbers) */
  log?: Pick<Logger, 'warn' | 'error' | 'event'>;
  /** End-to-end encryption (the app always passes this): messages are encrypted on the phone, the server only
   *  relays ciphertext, history lives in the phone's database. */
  secure?: SecureDeps;
  /** signed in and the profile is loaded (the app loads contacts, checks backups then) / signed out */
  onSignedIn?: (myId: string) => void;
  /** this phone's own database is open (before the server answers): load what it keeps, like saved contact names */
  onLocalReady?: () => Promise<void>;
  /** a new received photo / video is on this phone (gallery copy, per Settings › Chats) */
  onMediaReceived?: (m: Message, fileUri: string) => void;
  onSignedOut?: () => void;
  /** a new message / a reaction to my message (end-to-end path) */
  onIncoming?: SecureCtxIncoming;
  /** resize a photo (this also cuts out its location) before it's sent: the message's new media */
  prepareMedia?: (m: Message) => Promise<NonNullable<Message['media']>>;
  /** everyone's app is new enough for contact and location messages (absent: they go out as text) */
  peersCanRead?: () => boolean;
  /** pause between tries of what didn't get through (tests make it short) */
  retryPause?: { first: number; max: number };
  /** where the offline action queue is kept, per account (the app: SQLite prefs). Default: memory only. */
  pendingStore?: { load: (userId: string) => Promise<string | null | undefined>; save: (userId: string, json: string) => Promise<void> };
  /** headless run while Vaanio is closed (src/lib/bg): no per-group member fetches */
  background?: boolean;
}

/** people in call-event replies (host + guests), so avatars and names resolve */
function extractPeople(r: unknown): PublicUserDTO[] {
  const evs = (Array.isArray((r as { events?: unknown[] })?.events) ? (r as { events: unknown[] }).events : [r]) as { host?: PublicUserDTO | null; guests?: { user: PublicUserDTO | null }[] }[];
  return evs.flatMap((e) => [e?.host, ...(e?.guests ?? []).map((g) => g.user)]).filter((p): p is PublicUserDTO => !!p?.id);
}

export function createLiveSync({ api: client, sockets, dispatch, getState, toast, readFile, notify, media: store, log, secure, onSignedIn, onLocalReady, onSignedOut, onMediaReceived, onIncoming, pendingStore, prepareMedia, retryPause, peersCanRead, background }: LiveDeps) {
  const getSocket = sockets.get;
  /** goes up on sign-out: whatever still runs for the previous account stops at its next answer */
  let account = 0;
  const check = (a: number) => { if (a !== account) throw signedOut(); };
  /** `run`, for the account signed in now: its answer (or error) is dropped once that one has signed out */
  async function forNow<T>(run: () => Promise<T>): Promise<T> {
    const a = account;
    try {
      return await run();
    } finally {
      check(a);
    }
  }
  const api: ApiClient = { ...client, request: ((path, init) => forNow(() => client.request(path, init))) as ApiClient['request'], currentUserId: () => forNow(() => client.currentUserId()) };
  const emitWithAck = (<T,>(event: string, payload?: unknown, timeoutMs?: number) => forNow(() => sockets.emitWithAck<T>(event, payload, timeoutMs))) as SocketManager['emitWithAck'];
  /** starting a call: reconnects and tries again instead of failing on a connection that died unnoticed */
  const emitCall = <T,>(event: string, payload: unknown, stop?: () => boolean) =>
    forNow(() => (sockets.emitReconnecting ? sockets.emitReconnecting<T>(event, payload, { stop }) : sockets.emitWithAck<T>(event, payload)));
  /** the call being started, until the server has it (End during that time cancels it) */
  let placing: object | null = null;
  const uploads = new Set<AbortController>();
  let myId: string | undefined;
  let booted = false;
  let lastSync: string | undefined;
  const attached = new Set<Socket>();
  const sending = new Set<string>();
  const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastReadAck = new Map<ChatId, MessageId>();
  const typingSent = new Map<ChatId, number>();
  /** per chat: typing in chat B must not cancel chat A's "stopped typing" */
  const typingStop = new Map<ChatId, ReturnType<typeof setTimeout>>();
  let chatsReload: ReturnType<typeof setTimeout> | undefined;
  /** clientIds the user deleted before the server confirmed them */
  const cancelled = new Set<string>();
  /** cancels not yet acknowledged by the server */
  const cancelQueue = new Set<string>();
  const isCancelled = (dto: Pick<MessageDTO, 'clientMessageId'>) => !!dto.clientMessageId && cancelled.has(dto.clientMessageId);

  const now = () => Date.now();
  const me = () => myId ?? '';
  const mapMsg = (m: MessageDTO) => toMessage(m, me());
  const isSignedOut = (e: unknown) => e instanceof ApiError && e.code === SIGNED_OUT;
  const fail = (e: unknown, fallback = t('store.somethingWrong')) => {
    if (isSignedOut(e)) return;
    log?.warn('api_failure', e instanceof ApiError ? { status: e.status, errorCode: e.code } : { err: e });
    if (e instanceof ApiError && e.isNetwork) toast(offlineMessage());
    else toast(e instanceof ApiError ? e.message : fallback);
  };
  /** background refresh when a screen opens: offline is normal (cached data shows), so stay quiet */
  const quiet = (e: unknown, fallback: string) => {
    if (isSignedOut(e)) return;
    if (e instanceof ApiError && e.isNetwork) return log?.event('refresh_offline', {});
    fail(e, fallback);
  };
  const chatOf = (id: ChatId) => getState().chats.find((c) => c.id === id);

  /* ------------------------------ trying again ------------------------------ */
  /** connect steps that failed */
  const undone = new Map<string, () => Promise<unknown>>();
  /** While connected, whatever didn't get through is tried again by itself. */
  const again = createBackoff(() => {
    if (!connected()) return; // the next connect does all of it
    for (const [name, run] of [...undone]) void step(name, run);
    void flushOps();
    flushOutbox();
    if (sec?.e2ee) void sec.resume().catch(() => {});
  }, retryPause);
  async function step(name: string, run: () => Promise<unknown>): Promise<boolean> {
    undone.delete(name);
    const a = account;
    try {
      await run();
      return true;
    } catch (e) {
      if (a !== account) return false;
      log?.warn('connect_step_failed', { kind: name, errorCode: e instanceof ApiError ? e.code : (e as Error).message });
      undone.set(name, run);
      again.later();
      return false;
    }
  }

  /* ------------------------------ offline action queue ------------------------------ */
  /** what I did while the server couldn't be reached (see pendingOps.ts), oldest first */
  let ops: PendingOp[] = [];
  let opsOwner: string | undefined;
  let opsLoaded: Promise<void> = Promise.resolve();
  /** the op being sent right now (never folded away under the sender) */
  let opBusy: PendingOp | undefined;
  let opsFlushing: Promise<void> | undefined;
  /** my deletes whose "chat:deleted" echo is still to come: this phone already did it, and newer messages stay */
  const ownDeletes = new Set<ChatId>();
  /** deleted on the server since the last look for messages it held back from before the delete (see reviveDeleted) */
  const justDeleted = new Set<ChatId>();
  const connected = () => !!getSocket()?.connected;
  /** worth trying again later (no network, server busy / down) — anything else the server refused for good */
  const retryable = (e: unknown) => e instanceof ApiError && !isSignedOut(e) && (e.isNetwork || e.status >= 500 || e.status === 429 || e.status === 408);

  /** Load this account's saved queue once (before anything is overlaid, queued or replayed). */
  function opsReady(): Promise<void> {
    const id = myId;
    if (!id || opsOwner === id) return opsLoaded;
    opsOwner = id;
    const before = ops; // queued before the account was known (rare)
    opsLoaded = (pendingStore ? pendingStore.load(id) : Promise.resolve(null))
      .then((json) => {
        if (opsOwner !== id) return;
        ops = parseOps(json);
        for (const o of before) ops = addOp(ops, o);
        if (before.length) saveOps();
      })
      .catch((e) => log?.warn('pending_load_failed', { errorCode: (e as Error).message }));
    return opsLoaded;
  }
  function saveOps() {
    const id = opsOwner;
    if (id && pendingStore) void pendingStore.save(id, JSON.stringify(ops)).catch((e) => log?.warn('pending_save_failed', { errorCode: (e as Error).message }));
  }

  async function runOp(op: PendingOp): Promise<void> {
    switch (op.kind) {
      case 'chat': {
        // a timed mute: the time left now (it may have waited offline); one that already ran out is an unmute
        let action = op.action;
        let muteSeconds = op.muteSeconds;
        if (action === 'mute' && op.until !== undefined) {
          const left = muteSecondsLeft(op.until, now());
          if (left !== undefined && left < 60) action = 'unmute';
          muteSeconds = action === 'mute' ? left : undefined;
        }
        const r = await api.request<{ chats: ChatDTO[] }>('/chats/actions', { body: { chatIds: op.ids, action, muteSeconds } });
        await mergeChats(r.chats);
        return;
      }
      case 'deleteChat': {
        // how long ago, not when: the phone's clock may be off
        const ago = op.at === undefined ? 0 : Math.max(0, now() - op.at);
        ownDeletes.add(op.chatId);
        try {
          await api.request(`/chats/${op.chatId}`, { method: 'DELETE', ...(ago >= 1000 ? { query: { ago: Math.round(ago) } } : {}) });
          justDeleted.add(op.chatId);
        } catch (e) {
          ownDeletes.delete(op.chatId);
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        }
        return;
      }
      case 'exitGroup': {
        await mergeChats([await api.request<ChatDTO>(`/groups/${op.chatId}/exit`, { body: {} })]);
        return;
      }
      case 'block':
        await api.request(`/users/${op.userId}/block`, { method: op.block ? 'PUT' : 'DELETE' });
        return;
      case 'settings':
        await api.request('/users/me/settings', { method: 'PATCH', body: op.patch });
        return;
      case 'profile':
        await api.request('/users/me', { method: 'PATCH', body: { name: op.name, about: op.about } });
        return;
      case 'statusMute':
        await api.request(`/statuses/mutes/${op.userId}`, { method: op.muted ? 'PUT' : 'DELETE' });
        return;
      case 'deleteStatus':
        await api.request(`/statuses/${op.id}`, { method: 'DELETE' }).catch((e) => { if (!(e instanceof ApiError && e.status === 404)) throw e; });
        return;
      case 'viewStatus':
        // gone or no longer shown to me: nothing to report
        await api.request(`/statuses/${op.id}/view`, { body: {} }).catch((e) => { if (retryable(e) || isSignedOut(e)) throw e; });
        return;
      case 'acceptChat':
        await api.request(`/chats/${op.chatId}/accept`, { method: 'POST', body: {} });
        return;
      case 'postStatus':
        await doPostStatus(op.input as StatusPost);
        return;
    }
  }

  /** The server refused a change for good: say why and show its real state again (rollback). */
  function undoFailed(op: PendingOp, e: unknown) {
    fail(e, op.kind === 'postStatus' ? t('store.postStatusFailed') : undefined);
    if (op.kind === 'chat' || op.kind === 'deleteChat' || op.kind === 'exitGroup' || op.kind === 'acceptChat') reloadChatsSoon();
    else if (op.kind === 'block') void reloadBlocked();
    else if (op.kind === 'settings' || op.kind === 'profile') void reloadMe();
    else if (op.kind === 'statusMute' || op.kind === 'deleteStatus') reloadStatusesSoon();
  }

  /** Replay the queue in order while connected; a network failure stops it for a while. */
  function flushOps(): Promise<void> {
    if (opsFlushing) return opsFlushing;
    const a = account;
    const run = (async () => {
      await opsReady();
      while (a === account && ops.length && connected()) {
        const op = ops[0];
        opBusy = op;
        try {
          await runOp(op);
          check(a);
        } catch (e) {
          if (a !== account) return;
          if (retryable(e)) {
            again.later();
            break;
          }
          log?.warn('pending_op_dropped', { kind: op.kind, ...(e instanceof ApiError ? { status: e.status, errorCode: e.code } : {}) });
          undoFailed(op, e);
        } finally {
          if (a === account) opBusy = undefined;
        }
        ops = ops.filter((o) => o !== op);
        saveOps();
      }
    })().finally(() => { if (a === account) opsFlushing = undefined; });
    opsFlushing = run;
    return run;
  }

  /** Send a change now, or — offline, or while older changes are still waiting (order matters) — queue it for the
   *  next connect. Throws only when the server refused it for good. */
  async function perform(op: PendingOp): Promise<'done' | 'queued'> {
    const a = account;
    await opsReady();
    check(a);
    if (ops.length || opsFlushing || !connected()) {
      ops = addOp(ops, op, opBusy);
      saveOps();
      void flushOps();
      return 'queued';
    }
    try {
      await runOp(op);
      return 'done';
    } catch (e) {
      check(a);
      if (!retryable(e)) throw e;
      ops = addOp(ops, op, opBusy);
      saveOps();
      again.later();
      return 'queued';
    }
  }

  async function reloadBlocked() {
    const r = await api.request<{ users: PublicUserDTO[] }>('/users/me/blocked').catch(() => null);
    if (!r) return;
    registerPeople(r.users.map(toPerson));
    dispatch({ type: 'SET_BLOCKED', ids: blockedOverlay(r.users.map((u) => u.id), ops) });
  }
  async function reloadMe() {
    const meDto = await api.request<MeDTO>('/users/me').catch(() => null);
    if (meDto && meDto.id === myId) applyMe(meDto);
  }

  /* ------------------------------ loading ------------------------------ */
  /** E2EE: the server can't count unread messages. A chat keeps the count shown here; a new one gets this phone's. */
  async function withUnread(list: ChatDTO[], show: (chats: Chat[]) => void) {
    const chats = (counts?: Record<ChatId, number>) => list.map((c) => ({ ...toChat(c, me(), now()), ...(counts ? { unread: counts[c.id] ?? 0 } : {}) }));
    if (sec) await sec.withUnreadCounts((counts) => show(chats(counts)));
    else show(chats());
  }
  async function mergeChats(list: ChatDTO[]) {
    await withUnread(list, (chats) => dispatch({ type: 'MERGE_CHATS', chats, keepUnread: !!sec }));
  }

  const loadGroupInfo = async (chatId: ChatId): Promise<UserId[]> => (await fetchGroup(chatId)).memberIds;
  async function fetchGroup(chatId: ChatId): Promise<{ memberIds: UserId[]; adminIds: UserId[]; moderatorIds: UserId[]; adminOnlyMessages: boolean }> {
    const g = await api.request<GroupInfoDTO>(`/groups/${chatId}`);
    if (g.left && !g.members.length) {
      // a group I left: the server no longer tells who is in it, so keep what this phone knows
      const c = chatOf(chatId);
      if (c && !c.left) dispatch({ type: 'UPDATE_CHAT', chatId, patch: { left: true } });
      return { memberIds: c?.memberIds ?? [], adminIds: c?.adminIds ?? [], moderatorIds: c?.moderatorIds ?? [], adminOnlyMessages: !!g.adminOnlyMessages };
    }
    const info = fromGroupInfo(g, me());
    registerPeople([...info.people, ...info.requestPeople]);
    dispatch({
      type: 'UPDATE_CHAT', chatId,
      patch: {
        memberIds: info.memberIds, memberJoinedAt: info.memberJoinedAt, adminIds: info.adminIds, moderatorIds: info.moderatorIds, createdBy: info.createdBy, inviteLink: info.inviteLink, createdOn: info.createdOn,
        description: g.description ?? undefined, adminOnlyMessages: !!g.adminOnlyMessages,
        adminOnlyEdit: !!g.adminOnlyEdit, adminOnlyAdd: !!g.adminOnlyAdd, adminOnlyInvite: g.adminOnlyInvite !== false, approvalRequired: !!g.approvalRequired,
        slowModeSeconds: g.slowModeSeconds ?? 0,
        named: g.named !== false, disappearingSeconds: g.disappearingSeconds ?? 0, memberTags: info.memberTags, joinRequests: info.joinRequests,
        createdAtMs: info.createdAtMs, ...(info.autoTitle ? { title: info.autoTitle } : { title: g.title }),
        communityId: g.community?.id, communityName: g.community?.name, announcement: g.community?.announcement || undefined,
      },
    });
    // ticks are worked out from the member list: it may have been missing, or changed
    void sec?.recheckTicks(chatId).catch((e) => log?.warn('ticks_recheck_failed', { errorCode: (e as Error).message }));
    // someone left / was removed → my next group message uses a fresh sender key they never get
    if (sec?.e2ee) await sec.e2ee.membersChanged(chatId, info.memberIds.filter((m) => m !== 'me')).catch(() => {});
    return { memberIds: info.memberIds, adminIds: info.adminIds ?? [], moderatorIds: info.moderatorIds ?? [], adminOnlyMessages: !!g.adminOnlyMessages };
  }

  function registerChats(list: ChatDTO[]) {
    registerPeople(list.flatMap((c) => (c.type === 'direct' && c.peer ? [toPerson(c.peer)] : [toGroupAvatar(c)])));
    for (const c of list) {
      if (c.peer) {
        dispatch({ type: 'PRESENCE', userId: c.peer.id, online: !!c.peer.online, lastSeenAt: c.peer.lastSeenAt ? Date.parse(c.peer.lastSeenAt) : undefined });
      }
    }
  }

  /** which home lists came from the server this session (a cached copy never overwrites them) */
  const fresh = { chats: false, calls: false, statuses: false, me: false };
  const snapshot = (kind: 'me' | 'chats' | 'calls' | 'statuses' | 'call', value: unknown) => {
    if (sec) void sec.saveSnapshot(kind, value).catch((e) => log?.warn('snapshot_save_failed', { kind, errorCode: (e as Error).message }));
  };

  /** `restored`: a backup came back, so the saved unread counts are the right ones */
  async function loadChats(restored = false) {
    const { chats } = await api.request<{ chats: ChatDTO[] }>('/chats');
    fresh.chats = true;
    snapshot('chats', chats);
    await applyChats(chats, restored);
  }
  async function applyChats(chats: ChatDTO[], restored = false) {
    const a = account;
    registerChats(chats);
    await withUnread(chats, (list) => dispatch({ type: 'HYDRATE_CHATS', chats: list, keepUnread: !!sec && !restored }));
    // E2EE: previews and lock labels come from this phone's database
    if (sec) await sec.overlayChats().catch((e) => log?.warn('e2ee_overlay_failed', { errorCode: (e as Error).message }));
    check(a);
    // what I changed offline and the server hasn't got yet (pins, mutes, deletes, left groups …) stays
    const hasNew = (id: ChatId) => (getState().messages[id] ?? []).some((m) => m.senderId !== 'system');
    for (const change of chatOverlay(ops, hasNew)) dispatch(change as Action);
    // group members (names for "~ Priya" in bubbles, group info screen) — in the background
    if (!background) for (const c of chats) if (c.type === 'group') loadGroupInfo(c.id).catch(() => {});
  }
  /** Someone wrote before I deleted the chat offline, and their message only arrived now: the server hides that chat,
   *  so it's opened again rather than losing the message. */
  async function reviveDeleted() {
    if (!justDeleted.size || !sec?.db) return;
    const a = account;
    const ids = [...justDeleted];
    const latest = await sec.db.latestPerChat();
    check(a);
    for (const id of ids) {
      const m = latest.find((x) => x.chatId === id);
      if (m && m.senderId !== 'me' && !chatOf(id)) {
        const c = await api.request<ChatDTO>('/chats/direct', { body: { userId: m.senderId } }).catch((e) => {
          if (retryable(e) || !(e instanceof ApiError)) throw e;
          return null; // refused for good (blocked, account gone)
        });
        check(a);
        if (!c) { justDeleted.delete(id); continue; }
        registerChats([c]);
        await mergeChats([c]);
        await sec.overlayChats();
        check(a);
      }
      justDeleted.delete(id);
    }
  }
  const reloadChatsSoon = () => {
    if (chatsReload) clearTimeout(chatsReload);
    chatsReload = setTimeout(() => void loadChats().catch(() => {}), 300);
  };

  const PAGE = 100;
  async function loadMessages(chatId: ChatId) {
    if (sec) return sec.loadMessages(chatId);
    if (!UUID.test(chatId)) return;
    const r = await api.request<{ messages: MessageDTO[]; hasMore: boolean }>(`/chats/${chatId}/messages`, { query: { limit: PAGE } });
    dispatch({ type: 'SET_MESSAGES', chatId, messages: r.messages.filter((m) => !isCancelled(m)).map(mapMsg), now: now() });
    if (!getState().history[chatId]) dispatch({ type: 'SET_HISTORY', chatId, hasMore: r.hasMore, loading: false });
    const theirs = r.messages.filter((m) => m.senderId && m.senderId !== me() && m.kind !== 'system').map((m) => m.id);
    if (theirs.length) getSocket()?.emit('message:delivered', { messageIds: theirs.slice(-500) });
  }

  /** Scrolled to the top: fetch the page before the oldest message we have. */
  async function loadOlder(chatId: ChatId) {
    if (sec) return sec.loadOlder(chatId).catch((e) => quiet(e, t('store.loadOlderFailed')));
    const h = getState().history[chatId];
    if (!h?.hasMore || h.loading) return;
    const oldest = (getState().messages[chatId] ?? []).find((m) => m.server);
    if (!oldest) return;
    dispatch({ type: 'SET_HISTORY', chatId, loading: true });
    try {
      const r = await api.request<{ messages: MessageDTO[]; hasMore: boolean }>(`/chats/${chatId}/messages`, { query: { limit: PAGE, before: oldest.id } });
      dispatch({ type: 'PREPEND_MESSAGES', chatId, messages: r.messages.filter((m) => !isCancelled(m)).map(mapMsg), now: now() });
      dispatch({ type: 'SET_HISTORY', chatId, hasMore: r.hasMore, loading: false });
    } catch (e) {
      dispatch({ type: 'SET_HISTORY', chatId, loading: false });
      fail(e, t('store.loadOlderFailed'));
    }
  }

  /** Offline catch-up after a reconnect. */
  async function catchUp() {
    if (sec) return catchUpNotices(); // the relay queue brings the messages
    if (!lastSync) return;
    const r = await api.request<{ messages: MessageDTO[]; serverTime: string }>('/sync', { query: { since: lastSync } });
    for (const m of r.messages) if (!isCancelled(m)) dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(m), now: now() });
    lastSync = r.serverTime;
    const theirs = r.messages.filter((m) => m.senderId && m.senderId !== me() && !m.deleted).map((m) => m.id);
    if (theirs.length) getSocket()?.emit('message:delivered', { messageIds: theirs.slice(-500) });
  }

  /** the notices missed while offline are all here (in this connection): only then may a new one move the marker */
  let noticesDone = false;
  /** E2EE: group notices ("added Priya") aren't in the relay queue: fetch the ones I missed. */
  async function catchUpNotices() {
    const connection = connections;
    let all = false;
    const saved = (await sec!.loadSnapshot<{ since: string }>('sync'))?.since;
    let since = saved ?? new Date().toISOString();
    for (let i = 0; i < 10; i++) {
      const r = await api.request<{ messages: MessageDTO[]; serverTime: string; hasMore?: boolean }>('/sync', { query: { since } });
      const notices = r.messages.filter((m) => m.kind === 'system').map(mapMsg);
      if (saved && notices.length) await sec!.saveNotices(notices);
      const last = r.messages.at(-1)?.createdAt;
      const more = !!r.hasMore && !!last && last > since;
      since = more ? last! : r.serverTime;
      all = !more;
      if (all) break;
    }
    await sec!.saveSnapshot('sync', { since });
    if (all && connection === connections) noticesDone = true;
  }

  /* ------------------------------ calls ------------------------------ */
  /** The app was restarted during a call: the other person would stay in it alone. Only a call this very phone was in
   *  is ended (it may be running on another device). */
  async function endLostCall() {
    const was = sec ? (await sec.loadSnapshot<{ callId: string }>('call'))?.callId : undefined;
    if (!was || getState().activeCall) return;
    const r = await api.request<{ direct: { callId: string; state: string } | null }>('/calls/current').catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null; // an older server
      throw e;
    });
    if (getState().activeCall) return;
    if (r?.direct?.callId === was && r.direct.state === 'ongoing') await emitWithAck('call:end', { callId: was });
    snapshot('call', null);
  }
  /** this phone is in this call (see endLostCall) */
  const rememberCall = (callId: string) => snapshot('call', { callId });
  /** Back online: a call that ended meanwhile leaves the screen, one that was answered shows as connected. */
  async function checkCall() {
    const mine = getState().activeCall?.callId;
    const held = getState().heldCall?.callId;
    const ringing = getState().incomingCall?.callId;
    if (!mine && !ringing && !held) return endLostCall();
    type View = {
      callId: string; state: 'ringing' | 'ongoing';
      heldByMe?: boolean; heldByPeer?: boolean; recording?: { by: 'me' | 'peer'; mode: 'manual' | 'auto' }; peerVideo?: boolean;
    };
    let calls: View[];
    let group: { roomId?: string; state?: string; callId?: string } | null | undefined;
    try {
      const r = await api.request<{ direct: View | null; calls?: View[]; group?: typeof group }>('/calls/current');
      // call waiting: every call I'm in (an active one, one on hold, one ringing)
      calls = r.calls ?? (r.direct ? [r.direct] : []);
      group = r.group;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return; // an older server
      throw e;
    }
    const find = (id: string) => calls.find((c) => c.callId === id);
    if (held && !find(held)) dispatch({ type: 'END_CALL', callId: held });
    const direct = mine ? find(mine) : undefined;
    // missed "call:to-group": the call lives on as a group call room, so go there instead of ending it
    const moved = mine && !direct ? lostCallRoom(mine, group) : null;
    if (mine && moved && (moved.state === 'moving' || (await enterMovedRoom(mine, moved.roomId)))) {
      // moving: the server sends "call:to-group" again
    } else if (mine && !direct) {
      if (getState().activeCall?.callId === mine) toast(t('store.callEnded'));
      dispatch({ type: 'END_CALL', callId: mine });
      reloadCallsSoon();
    } else if (mine && direct?.state === 'ongoing' && isRinging(mine)) dispatch({ type: 'PATCH_CALL', callId: mine, patch: { phase: 'connected', startedAt: now() } });
    if (ringing && find(ringing)?.state !== 'ringing') {
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId: ringing });
      reloadCallsSoon();
    }
    // a Resume, recording or camera change missed while offline (older servers don't send these)
    for (const id of [mine, held]) {
      const v = id ? find(id) : undefined;
      if (v?.state === 'ongoing') applyCallView(v, id === mine);
    }
  }
  /** the server's view of a live call wins over what this phone last heard */
  function applyCallView(v: { callId: string; heldByMe?: boolean; heldByPeer?: boolean; recording?: { by: 'me' | 'peer'; mode: 'manual' | 'auto' }; peerVideo?: boolean; sharing?: 'me' | 'peer' | null }, active: boolean) {
    const c = active ? getState().activeCall : getState().heldCall;
    if (c?.callId !== v.callId) return;
    const patch: Partial<NonNullable<typeof c>> = {};
    if (typeof v.heldByPeer === 'boolean' && !!c.heldByPeer !== v.heldByPeer) patch.heldByPeer = v.heldByPeer;
    // the call on hold stays held by me here; only the active one follows the server
    if (active && typeof v.heldByMe === 'boolean' && !!c.heldByMe !== v.heldByMe) patch.heldByMe = v.heldByMe;
    // a share that started or stopped while a phone was offline
    if (v.sharing === 'peer' && c.screenShare !== 'peer') patch.screenShare = 'peer';
    else if (v.sharing !== undefined && v.sharing !== 'peer' && c.screenShare === 'peer') patch.screenShare = undefined;
    if (v.sharing === 'me' && c.screenShare !== 'me') void emitWithAck('call:screen-share-stop', { callId: v.callId }).catch(() => undefined);
    if (typeof v.peerVideo === 'boolean' && !!c.peerVideoPaused === v.peerVideo) patch.peerVideoPaused = !v.peerVideo;
    if (v.recording?.by === 'peer' && c.recording?.by !== 'peer') patch.recording = { by: 'peer', mode: v.recording.mode, startedAt: now() };
    else if (typeof v.heldByPeer === 'boolean' && !v.recording && c.recording?.by === 'peer') { patch.recording = undefined; patch.recordingEnded = 'stopped'; }
    if (Object.keys(patch).length) dispatch({ type: 'PATCH_CALL', callId: v.callId, patch });
  }
  /** my outgoing call that nobody has answered yet */
  function isRinging(callId: string) {
    const c = getState().activeCall;
    return c?.callId === callId && (c.phase === 'calling' || c.phase === 'ringing');
  }
  const limitRing = (fn: () => void) => {
    const t = setTimeout(fn, RING_LIMIT_MS) as unknown as { unref?: () => void };
    t.unref?.(); // Node (tests): don't keep the process running for it
  };

  interface CallDTO {
    id: string; chatId: string | null; media: 'voice' | 'video'; isGroup: boolean; direction: 'incoming' | 'outgoing';
    state: string; missed: boolean; peer: PublicUserDTO | null; participants?: PublicUserDTO[]; startedAt: string; durationSec: number;
  }
  type Signal = 'call:offer' | 'call:answer' | 'call:ice-candidate';
  /** group calls (mesh) + scheduled call events: raw socket events for the group call store */
  const groupListeners = new Set<(event: string, data: Record<string, unknown>) => void>();
  const signalListeners = new Set<(event: Signal, data: { callId: string; from: string; sdp?: unknown; candidate?: unknown }) => void>();
  const moveListeners = new Set<(m: CallMove) => void>();
  let callsReload: ReturnType<typeof setTimeout> | undefined;
  /** the server's ICE servers: refreshed at half their lifetime, never used once expired (per-user TURN passwords) */
  let iceCache: IceCache | undefined;
  const fmtDur = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

  async function loadCalls() {
    const { calls } = await api.request<{ calls: CallDTO[] }>('/calls');
    fresh.calls = true;
    snapshot('calls', calls);
    applyCalls(calls);
  }
  function applyCalls(calls: CallDTO[]) {
    registerPeople(calls.flatMap((c) => [...(c.peer ? [toPerson(c.peer)] : []), ...(c.participants ?? []).map(toPerson)]));
    const t = now();
    const logs: CallLog[] = calls
      .filter((c) => c.peer || (c.isGroup && (c.chatId || c.participants?.length)))
      .map((c) => ({
        id: c.id,
        personId: c.isGroup ? (c.chatId ?? c.participants![0].id) : c.peer!.id,
        participants: c.isGroup ? (c.participants ?? []).map((p) => p.id) : undefined,
        chatId: c.chatId ?? undefined,
        direction: c.missed ? 'missed' : c.direction,
        media: c.media,
        when: statusTime(Date.parse(c.startedAt), t) + (c.durationSec ? ` · ${fmtDur(c.durationSec)}` : ''),
        at: Date.parse(c.startedAt) || undefined,
        durationSec: c.durationSec,
        outgoing: c.direction === 'outgoing',
        state: c.state,
        isGroup: c.isGroup,
        silenced: !c.isGroup && c.direction === 'incoming' && wasSilenced(c.id) ? true : undefined,
      }));
    dispatch({ type: 'SET_CALL_LOGS', logs });
  }
  const reloadCallsSoon = () => {
    if (callsReload) clearTimeout(callsReload);
    callsReload = setTimeout(() => void loadCalls().catch(() => {}), 500);
  };
  /** the call became a group call room: move the media into it first, then the 1-to-1 call ends here.
   *  A call on hold stays on hold (Swap on the group screen). */
  const moveToRoom = (callId: string, room: CallMove['room']) => {
    // a "call:to-group" sent again (reconnect) moves nothing twice
    if (movedCalls.has(callId)) return;
    if (movedCalls.size > 50) movedCalls.clear();
    movedCalls.add(callId);
    for (const l of moveListeners) l({ callId, room });
    dispatch({ type: 'MOVE_CALL', callId });
    reloadCallsSoon();
  };
  const movedCalls = new Set<string>();
  /** a group call ring that came before the group call store listened */
  let earlyRing: { p: Record<string, unknown>; at: number } | undefined;
  /** the room my lost 1-to-1 call became: take my place there (true), or it's gone too (false) */
  async function enterMovedRoom(callId: string, roomId: string) {
    const r = await emitWithAck<CallMove['room']>('gcall:rejoin', { roomId }).catch(() => null);
    if (!r?.ok) return false;
    if (getState().activeCall?.callId === callId) moveToRoom(callId, r.data);
    return true;
  }
  const callErr = (ack: { ok: false; error: { code: string; message: string } }) => {
    toast(ack.error.message);
  };

  /* ------------------------------ statuses ------------------------------ */
  let statusReload: ReturnType<typeof setTimeout> | undefined;
  async function loadStatuses() {
    const dto = await api.request<StatusFeedDTO>('/statuses');
    fresh.statuses = true;
    snapshot('statuses', dto);
    applyStatuses(dto);
    void sendOwedMentions(dto.mine).catch(() => undefined);
  }
  function applyStatuses(dto: StatusFeedDTO) {
    const f = toStatusFeed(dto, now());
    registerPeople(f.people);
    dispatch({ type: 'SET_STATUS_FEED', statuses: f.updates, mine: f.mine, muted: mutedOverlay(f.muted, ops), reactions: f.reactions });
    for (const id of deletedStatuses(ops)) dispatch({ type: 'REMOVE_MY_STATUS', id });
  }
  const reloadStatusesSoon = () => {
    if (statusReload) clearTimeout(statusReload);
    statusReload = setTimeout(() => void loadStatuses().catch(() => {}), 400);
  };

  /* ------------------------------ media ------------------------------ */
  interface UploadTicket {
    provider: 'local' | 'cloudinary';
    method: 'PUT' | 'POST';
    uploadUrl: string;
    headers: Record<string, string>;
    fields?: Record<string, string>;
    key: string;
    publicUrl: string;
  }
  const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4', 'application/octet-stream': 'enc' };
  /** Upload a file straight to storage with a one-time ticket from the API (R2 / Cloudinary / the dev server's
   *  local store). Returns the public URL to put in the message or status. */
  async function uploadFile(
    localUri: string,
    mimeType: string,
    purpose: 'message' | 'status' | 'avatar',
    opts: { onProgress?: (p: number) => void; signal?: AbortSignal } = {},
  ): Promise<{ url: string; key: string; size: number }> {
    const a = account;
    const blob = readFile ? await readFile(localUri) : await (await fetch(localUri)).blob();
    check(a);
    if (opts.signal?.aborted) throw new ApiError(0, 'cancelled', t('store.uploadCancelled'));
    const ticket = await api.request<UploadTicket>('/media/upload-url', { body: { purpose, mimeType, size: blob.size } });
    // a stalled upload (Wi-Fi ↔ mobile data switch) must fail, not hang: then the message shows Retry.
    // Allow ≥25 KB/s plus a minute, at most 30 minutes.
    const ctrl = new AbortController();
    uploads.add(ctrl);
    const timer = setTimeout(() => ctrl.abort(), Math.min(60_000 + (blob.size / 25_000) * 1000, 30 * 60_000));
    const onCancel = () => ctrl.abort();
    opts.signal?.addEventListener('abort', onCancel);
    let ok: boolean;
    let status: number;
    let answer = '';
    try {
      let method: 'PUT' | 'POST';
      let headers: Record<string, string> = {};
      let body: Blob | FormData;
      if (ticket.method === 'PUT') {
        // the runtime sets Content-Length from the body (it's part of an R2 signature, so it must match)
        method = 'PUT';
        headers = Object.fromEntries(Object.entries(ticket.headers).filter(([k]) => k.toLowerCase() !== 'content-length'));
        body = blob;
      } else {
        method = 'POST';
        const form = new FormData();
        for (const [k, v] of Object.entries(ticket.fields ?? {})) form.append(k, v);
        const name = `upload.${EXT[mimeType] ?? 'bin'}`;
        // React Native uploads a file part from its uri; Node (tests) from the Blob
        form.append('file', readFile ? blob : ({ uri: localUri, name, type: mimeType } as unknown as Blob), name);
        body = form;
      }
      // on the phone XMLHttpRequest reports upload progress (the ring on the bubble); tests use fetch
      if (!readFile && typeof XMLHttpRequest !== 'undefined') {
        ({ ok, status, answer } = await xhrUpload(method, ticket.uploadUrl, headers, body, ctrl.signal, opts.onProgress));
      } else {
        const res = await fetch(ticket.uploadUrl, { method, headers, body, signal: ctrl.signal });
        ({ ok, status } = res);
        if (!ok) answer = await res.text().catch(() => '');
        opts.onProgress?.(1);
      }
    } catch {
      check(a);
      if (opts.signal?.aborted) throw new ApiError(0, 'cancelled', t('store.uploadCancelled'));
      throw new ApiError(0, 'network', t('store.uploadInterrupted'));
    } finally {
      uploads.delete(ctrl);
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onCancel);
    }
    check(a);
    if (!ok) log?.warn('upload_refused', { status, purpose });
    // the storage's own limit can be lower than the app's
    if (status === 413 || (status === 400 && /too large/i.test(answer))) throw new ApiError(status, 'file_too_large', t('store.fileTooLarge'));
    if (!ok) throw new ApiError(status, 'upload_failed', t('store.uploadFailed'));
    recordUsage(purpose === 'status' ? 'status' : 'media', blob.size, 0);
    return { url: ticket.publicUrl, key: ticket.key, size: blob.size };
  }

  /** XMLHttpRequest upload with progress + abort (fetch can't report upload progress). */
  function xhrUpload(method: string, url: string, headers: Record<string, string>, body: Blob | FormData, signal: AbortSignal, onProgress?: (p: number) => void) {
    return new Promise<{ ok: boolean; status: number; answer: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, url);
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total); };
      xhr.onload = () => resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, answer: xhr.responseText ?? '' });
      xhr.onerror = () => reject(new Error('network'));
      xhr.onabort = () => reject(new Error('aborted'));
      xhr.ontimeout = () => reject(new Error('timeout'));
      if (signal.aborted) return reject(new Error('aborted'));
      signal.addEventListener('abort', () => xhr.abort());
      xhr.send(body);
    });
  }

  /* ------------------- media download ACKs ("saved on my phone") ------------------- */
  const ackQueue = new Set<string>();
  let ackTimer: ReturnType<typeof setTimeout> | undefined;
  async function flushAcks() {
    ackTimer = undefined;
    const s = getSocket();
    if (!ackQueue.size || !s?.connected) return;
    const ids = [...ackQueue].slice(0, 200);
    const r = await emitWithAck('media:downloaded', { messageIds: ids }).catch(() => null);
    if (r?.ok) for (const id of ids) ackQueue.delete(id);
    if (ackQueue.size && r?.ok) ackTimer = setTimeout(() => void flushAcks(), 50);
  }
  function ackDownloaded(messageId: string) {
    if (!UUID.test(messageId)) return;
    ackQueue.add(messageId);
    ackTimer ??= setTimeout(() => void flushAcks(), 300);
  }
  /** Received a file: save it in PingUp/Media/Received (then it's ACKed). */
  function fetchMedia(dto: MessageDTO) {
    if (!store || !dto.media || dto.deleted || !dto.senderId || dto.senderId === me()) return;
    // Settings › Storage and data › Media auto-download (otherwise the bubble shows ↓)
    if (!autoDownloadAllowed(dto.media.mimeType)) return;
    void store.ensureReceived({ messageId: dto.id, chatId: dto.chatId, url: dto.media.url, mimeType: dto.media.mimeType, fileName: dto.media.fileName, expired: dto.media.expired });
  }
  const KIND_OUT: Partial<Record<Message['kind'], MessageDTO['kind']>> = { image: 'image', video: 'video', voice: 'audio', document: 'document', poll: 'poll' };

  /* ------------------------------ end-to-end encryption ------------------------------ */
  const sec = secure
    ? createSecureMessaging(secure, {
        api, dispatch, getState, me, getSocket, emitWithAck: (e, p) => emitWithAck(e, p), toast, log, store,
        uploadFile: (uri, mime, purpose, opts) => uploadFile(uri, mime, purpose, opts), reloadChatsSoon, loadGroupInfo, loadGroupAdmins: fetchGroup, onMediaReceived, onIncoming,
        retryLater: () => again.later(), worked: () => again.reset(), peersCanRead,
      })
    : undefined;
  if (sec) {
    scheduleHooks.bind({
      encrypt: (m, at) => sec.schedule(m, at), sent: (m, at) => sec.scheduledSent(m, at), chat: (id) => chatOf(id),
      deliver: (m) => { dispatch({ type: 'ADD_MESSAGE', message: m }); void sendOne(m); },
    });
  }

  /* ------------------------------ outbox ------------------------------ */
  /** photos that are resized (or being resized) for sending, by client id */
  const prepared = new Map<string, NonNullable<Message['media']> | 'busy'>();
  /** Resize a photo first: the original (with its location) must never go out, even if the network is back sooner. */
  async function prepareFirst(m: Message) {
    const clientId = m.clientId ?? m.id;
    const a = account;
    let media = prepared.get(clientId);
    if (media === 'busy') return;
    if (!media) {
      prepared.set(clientId, 'busy');
      transfers.start(m.id); // compressing counts as uploading: the loader shows from the first moment
      try {
        media = await prepareMedia!(m);
        if (a !== account) return;
        prepared.set(clientId, media);
      } catch (e) {
        if (a !== account) return;
        prepared.delete(clientId);
        log?.warn('photo_prepare_failed', { err: e });
        return dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { failed: true } });
      } finally {
        transfers.end(m.id);
      }
      dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { media, prepare: undefined } });
    }
    await sendOne({ ...m, media, prepare: undefined });
  }
  async function sendOne(m: Message): Promise<void> {
    if (m.prepare && prepareMedia) return prepareFirst(m);
    if (sec) return sec.send(m);
    const clientId = m.clientId ?? m.id;
    if (cancelled.has(clientId) || sending.has(clientId) || !getSocket()?.connected) return;
    sending.add(clientId);
    const a = account;
    try {
      let media = m.media;
      if (media && !media.url && media.localUri) {
        // keep my own copy in PingUp/Media/Sent first (the picker's cache file can vanish), then upload
        let source = media.localUri;
        if (store) {
          source = await store.saveSent({ clientId, chatId: m.chatId, localUri: media.localUri, mimeType: media.mimeType, fileName: media.fileName }).catch((e) => {
            log?.warn('media_save_failed', { err: e });
            return media!.localUri!;
          });
          check(a);
        }
        // photo / voice note / document: upload first (once — the URL is kept on the queued message for retries)
        const up = await uploadFile(source, media.mimeType, 'message');
        media = { ...media, url: up.url, key: up.key, size: up.size };
        if (cancelled.has(clientId)) return;
        dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { media } });
      }
      const ack = await emitWithAck<{ message: MessageDTO; duplicate: boolean }>('message:send', {
        chatId: m.chatId,
        clientMessageId: clientId,
        kind: KIND_OUT[m.kind] ?? 'text',
        // cards go out as their text form when the server isn't end-to-end encrypted
        text: m.kind === 'image' || m.kind === 'video' || m.kind === 'document' ? m.caption || undefined : m.kind === 'voice' ? undefined
          : m.kind === 'contact' && m.contact ? contactText(m.contact) : m.kind === 'location' && m.location ? locationText(m.location) : m.text,
        media: media?.url
          ? { url: media.url, key: media.key, mimeType: media.mimeType, size: media.size, width: media.width, height: media.height, durationSec: media.durationSec, fileName: media.fileName }
          : undefined,
        forwarded: m.forwarded || undefined,
        replyToId: m.replyTo && UUID.test(m.replyTo.id) ? m.replyTo.id : undefined,
        poll: m.kind === 'poll' && m.poll ? { question: m.poll.question, options: m.poll.options.map((o) => o.text), allowMultiple: !!m.poll.multi } : undefined,
      });
      if (cancelled.has(clientId) || (!ack.ok && ack.error.code === 'send_cancelled')) {
        // deleted while it was on the wire: never show it (the cancel takes back the server's copy)
        if (ack.ok) void flushCancels();
      } else if (ack.ok) {
        dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(ack.data.message), now: now() });
        if (media?.localUri && store) void store.linkSent(clientId, ack.data.message.id, ack.data.message.media?.url).catch(() => {});
      }
      else if (ack.error.code === 'rate_limited' || ack.error.code === 'internal') again.later();
      else {
        // the server refused it for good (blocked, not a member, admins only …): drop the bubble, say why
        dispatch({ type: 'DELETE', chatId: m.chatId, id: m.id, forEveryone: false });
        toast(ack.error.message);
      }
    } catch (e) {
      if (a !== account) return;
      // offline or timed out: stays queued (🕓) and goes out on the next reconnect.
      // An upload the server refused for good (type / size): drop it and say why.
      if (e instanceof ApiError && !e.isNetwork && e.status >= 400 && e.status < 500 && e.status !== 429) {
        dispatch({ type: 'DELETE', chatId: m.chatId, id: m.id, forEveryone: false });
        toast(e.message);
      } else again.later();
    } finally {
      sending.delete(clientId);
    }
  }
  async function flushCancels() {
    if (!cancelQueue.size) return;
    const ids = [...cancelQueue].slice(0, 100);
    try {
      await api.request('/messages/cancel', { body: { clientMessageIds: ids } });
      for (const id of ids) cancelQueue.delete(id);
    } catch {
      /* offline: retried on the next connect */
    }
  }
  /** The user deleted a message the server hasn't confirmed: make sure it never arrives anywhere. */
  function cancelSend(m: Message) {
    if (sec) return sec.cancel(m);
    const clientId = m.clientId ?? m.id;
    cancelled.add(clientId);
    cancelQueue.add(clientId);
    void flushCancels();
  }

  function flushOutbox() {
    const s = getState();
    for (const list of Object.values(s.messages)) for (const m of list) if (m.senderId === 'me' && m.status === 'pending' && !m.failed) void sendOne(m);
  }

  /** Everything a (re)connect brings up to date. One failed request doesn't hold up the others. */
  async function refreshAll(): Promise<void> {
    const a = account;
    void step('call', checkCall);
    // queued messages need only the keys on this phone: fetched alongside the profile and chat list, not after
    let relay: Promise<boolean> | undefined;
    const startRelay = () => { if (sec?.e2ee && !relay && a === account) relay = step('messages', sec.onConnect); };
    if (sec) void warmStart().then(startRelay);
    await step('profile', async () => {
      await boot();
      if (!booted) throw new Error('profile_not_loaded');
    });
    if (a !== account) return;
    // no profile answer: this phone's own copy is enough to open the keys and the message database
    if (sec && !sec.e2ee) await warmStart();
    if (a !== account) return;
    if (sec && !sec.e2ee) {
      undone.set('all', refreshAll);
      return again.later();
    }
    startRelay();
    // the account's own database is open: before that, the scheduled list could be another account's (or empty)
    void scheduleHooks.sync();
    // changes made offline reach the server before anything is reloaded over them
    await flushOps().catch(() => {});
    if (a !== account) return;
    await step('chats', () => loadChats());
    if (a !== account) return;
    await step('sync', catchUp);
    if (a !== account) return;
    if (relay) await relay;
    if (a !== account) return;
    await step('deleted_chats', reviveDeleted);
    if (a !== account) return;
    void step('statuses', loadStatuses);
    statusHooks.get().refreshScheduled?.();
    void step('calls', loadCalls);
    if (!lastSync) lastSync = new Date().toISOString();
    await flushCancels(); // before resending anything
    if (a !== account) return;
    flushOutbox();
    void flushAcks();
  }

  /* ------------------------------ socket ------------------------------ */
  /** goes up on every connect */
  let connections = 0;
  const listeners: [Socket, string, (...args: unknown[]) => void][] = [];
  function attach(socket: Socket) {
    if (attached.has(socket)) return;
    attached.add(socket);
    /** every handler is tracked so unbind() removes them (no duplicate handlers after a remount) */
    const listen = (event: string, fn: (...args: never[]) => void) => {
      socket.on(event, fn as (...args: unknown[]) => void);
      listeners.push([socket, event, fn as (...args: unknown[]) => void]);
    };

    if (sec) sec.attach(listen);
    const onConnect = () => {
      connections++;
      noticesDone = false;
      ownDeletes.clear();
      dispatch({ type: 'SET_ONLINE', online: true });
      again.reset();
      void refreshAll();
    };
    listen('connect', onConnect);
    listen('scheduled:sent', (p: { id: string; at: string }) => void scheduleHooks.sent(p.id, Date.parse(p.at) || now()));
    listen('scheduled:failed', (p: { id: string; error?: string }) => void scheduleHooks.failed(p.id, p.error));
    if (socket.connected) onConnect();
    listen('disconnect', (reason: string) => {
      log?.event('socket_disconnect', { reason });
      noticesDone = false;
      dispatch({ type: 'SET_ONLINE', online: false });
    });

    listen('message:new', (dto: MessageDTO) => {
      if (isCancelled(dto)) return; // my own echo of a send I deleted
      const m = mapMsg(dto);
      if (!chatOf(dto.chatId)) reloadChatsSoon(); // a new chat (someone messaged me first)
      dispatch({ type: 'UPSERT_MESSAGE', message: m, now: now() });
      if (dto.senderId && dto.senderId !== me() && dto.kind !== 'system') socket.emit('message:delivered', { messageIds: [dto.id] });
      fetchMedia(dto);
      if (dto.kind === 'system') reloadChatsSoon(); // membership / settings changed
      lastSync = new Date().toISOString();
      // had this notice: don't fetch it again on the next connect (the chat may be cleared by then)
      if (sec && noticesDone && dto.kind === 'system') void sec.saveSnapshot('sync', { since: new Date(Date.parse(dto.createdAt) + 1).toISOString() }).catch(() => {});
    });
    listen('message:updated', (dto: MessageDTO) => dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(dto), now: now() }));
    listen('message:status', (p: { chatId: string; status: 'delivered' | 'read'; messageIds: string[] }) =>
      dispatch({ type: 'STATUS_BULK', chatId: p.chatId, ids: p.messageIds, status: p.status }));
    listen('message:deleted', (p: { chatId: string; messageId: string }) => {
      dispatch({ type: 'REMOTE_DELETE', chatId: p.chatId, id: p.messageId });
      // "Delete for everyone": the saved copy on this phone goes too
      void store?.removeForMessage(p.messageId).catch(() => {});
    });
    listen('message:hidden', (p: { messageIds: string[] }) => dispatch({ type: 'REMOTE_HIDE', ids: p.messageIds }));
    listen('message:reaction', (p: { chatId: string; messageId: string; userId: string; emoji: string | null }) =>
      dispatch({ type: 'REACTION_EVENT', chatId: p.chatId, id: p.messageId, userId: asMe(p.userId, me()), emoji: p.emoji }));
    listen('message:starred', (p: { chatId: string; messageId: string; starred: boolean }) => {
      const m = getState().messages[p.chatId]?.find((x) => x.id === p.messageId);
      if (m && !!m.starred !== p.starred) dispatch({ type: 'STAR', chatId: p.chatId, id: p.messageId });
    });
    listen('poll:updated', (p: { chatId: string; messageId: string; poll: NonNullable<MessageDTO['poll']> }) =>
      dispatch({ type: 'POLL_UPDATE', chatId: p.chatId, id: p.messageId, poll: toPoll(p.poll, me()) }));

    listen('typing', (p: { chatId: string; userId: string; isTyping: boolean }) => {
      // a message request shows no typing until it's accepted
      if (isMessageRequest(getState().chats.find((c) => c.id === p.chatId), (u) => !!savedNameOf(u))) return;
      const key = `${p.chatId}:${p.userId}`;
      const t = typingTimers.get(key);
      if (t) clearTimeout(t);
      dispatch({ type: 'TYPING_EVENT', chatId: p.chatId, userId: p.userId, isTyping: p.isTyping });
      // a lost "stopped typing" must not leave the indicator stuck
      if (p.isTyping) typingTimers.set(key, setTimeout(() => dispatch({ type: 'TYPING_EVENT', chatId: p.chatId, userId: p.userId, isTyping: false }), 6000));
    });
    listen('presence', (p: { userId: string; online: boolean; lastSeenAt: string | null }) => {
      const lastSeenAt = p.lastSeenAt ? Date.parse(p.lastSeenAt) : undefined;
      setPresence(p.userId, p.online, lastSeenAt);
      dispatch({ type: 'PRESENCE', userId: p.userId, online: p.online, lastSeenAt });
    });

    // a contact changed their name / photo / About: fetch what I'm allowed to see (privacy-checked)
    listen('user:updated', (p: { userId: string }) => {
      if (!p?.userId || p.userId === me()) return;
      void refreshPerson(p.userId);
    });
    listen('chat:read', (p: { chatId: string }) => dispatch({ type: 'MARK_READ', chatId: p.chatId }));
    listen('chats:updated', (p: { chats: ChatDTO[] }) => {
      registerChats(p.chats);
      void mergeChats(p.chats);
    });
    listen('chat:deleted', (p: { chatId: string }) => {
      if (ownDeletes.delete(p.chatId)) return;
      dispatch({ type: 'DELETE_CHATS', ids: [p.chatId] });
      reminderHooks.gone(p.chatId);
    });
    listen('chat:cleared', (p: { chatId: string }) => {
      // starred messages stay, and so do their reminders
      reminderHooks.gone(p.chatId, undefined, (getState().messages[p.chatId] ?? []).filter((m) => m.starred && !m.deleted).map((m) => m.id));
      dispatch({ type: 'CLEAR_CHAT', chatId: p.chatId, keepStarred: true });
      void loadMessages(p.chatId).catch(() => {});
    });
    for (const ev of ['chat:added', 'chat:removed', 'chat:left']) listen(ev, reloadChatsSoon);
    // membership changed (added / removed / left / admin): refresh members → E2EE group key rotation
    listen('chat:member', (p: { chatId: string; change?: string }) => {
      // removed / left → rotate my group key now (even if they rejoin before my next message)
      if (sec && (p.change === 'removed' || p.change === 'left')) void sec.e2ee?.rotateGroupKey(p.chatId).catch(() => {});
      void loadGroupInfo(p.chatId).catch(() => {});
    });
    listen('chat:settings', (p: { chatId?: string; disappearingSeconds?: number }) => {
      if (!p?.chatId) return;
      // disappearing-messages timer changed (by me on another screen, or the other side): update at once
      if (typeof p.disappearingSeconds === 'number') dispatch({ type: 'UPDATE_CHAT', chatId: p.chatId, patch: { disappearingSeconds: p.disappearingSeconds } });
      if (chatOf(p.chatId)?.type === 'group') void loadGroupInfo(p.chatId).catch(() => {});
      else reloadChatsSoon();
    });

    /* calls */
    listen('call:incoming', (p: { callId: string; chatId: string; media: 'voice' | 'video'; from: PublicUserDTO; dt?: string; waiting?: boolean; ringUntil?: number | string; sentAt?: number }) => {
      registerPeople([toPerson(p.from)]);
      if (getState().blocked.includes(p.from.id)) return void emitWithAck('call:decline', { callId: p.callId }).catch(() => {});
      // Settings › Privacy › Calls › Silence unknown callers: no ring, no call screen — a quiet notice, and
      // Calls shows it as a silenced call once it's missed (the caller never sees "Ringing")
      if (silenceIncoming(getState().settings.silenceUnknown, p.callId, p.from.id)) {
        notify?.({ personId: p.from.id, title: getPersonName(p.from.id), body: t(p.media === 'video' ? 'store.silencedVideoCall' : 'store.silencedVoiceCall'), href: '/calls', media: p.media, callId: p.callId });
        return;
      }
      // tell the caller it's ringing here (their screen switches from "Calling…" to "Ringing…")
      void emitWithAck('call:ringing', { callId: p.callId }).catch(() => {});
      // the server's ring deadline: the ring here ends with it
      noteRingUntil(p.callId, p.ringUntil, p.sentAt);
      dispatch({ type: 'SET_INCOMING_CALL', call: { callId: p.callId, personId: p.from.id, chatId: p.chatId, media: p.media, dt: p.dt, ...(p.waiting ? { waiting: true } : {}) } });
      limitRing(() => dispatch({ type: 'CLEAR_INCOMING_CALL', callId: p.callId }));
    });
    listen('call:ringing', (p: { callId: string }) => dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { phase: 'ringing' } }));
    listen('call:accepted', (p: { callId: string; elsewhere?: boolean }) => {
      if (p.elsewhere) {
        // answered on my other phone: stop ringing here
        if (getState().activeCall?.callId !== p.callId) dispatch({ type: 'CLEAR_INCOMING_CALL', callId: p.callId });
        return;
      }
      dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { phase: 'connected', startedAt: now() } });
    });
    listen('call:declined', (p: { callId: string }) => {
      const c = getState().activeCall;
      if (c?.callId === p.callId) toast(t('store.declinedCall', { name: getPersonName(c.personId) }));
      else if (getState().heldCall?.callId === p.callId) toast(t('callExtras.heldCallEnded'));
      dispatch({ type: 'END_CALL', callId: p.callId });
      reloadCallsSoon();
    });
    listen('call:ended', (p: { callId: string; reason: string; durationSec: number }) => {
      const c = getState().activeCall;
      if (p.reason !== 'hangup' && p.reason !== 'cancelled') log?.event('call_ended', { reason: p.reason });
      if (p.reason === 'merged') {
        // merged into my group call: that already said who joined
      } else if (c?.callId === p.callId) {
        toast(p.reason === 'no_answer' ? t('store.noAnswer') : p.reason === 'connection_lost' ? t('store.callDropped') : p.durationSec ? t('store.callEndedAfter', { time: fmtDur(p.durationSec) }) : t('store.callEnded'));
      } else if (getState().heldCall?.callId === p.callId) {
        toast(t('callExtras.heldCallEndedBy', { name: getPersonName(getState().heldCall!.personId) }));
      }
      dispatch({ type: 'END_CALL', callId: p.callId });
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId: p.callId });
      reloadCallsSoon();
    });
    /* screen share + consented recording: both sides always see the state */
    listen('call:screen-share-start', (p: { callId: string }) => dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { screenShare: 'peer' } }));
    listen('call:screen-share-stop', (p: { callId: string }) => {
      const c = [getState().activeCall, getState().heldCall].find((x) => x?.callId === p.callId);
      if (c?.screenShare === 'peer') dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { screenShare: undefined } });
    });
    listen('call:recording-started', (p: { callId: string; mode: 'manual' | 'auto' }) => {
      // sent again after a reconnect: a recording already shown keeps its start time
      const c = getState().activeCall?.callId === p.callId ? getState().activeCall : getState().heldCall;
      if (c?.callId === p.callId && c.recording?.by === 'peer') return;
      dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { recording: { by: 'peer', mode: p.mode, startedAt: now() }, recordingEnded: undefined } });
    });
    listen('call:recording-stopped', (p: { callId: string; reason: 'stopped' | 'declined' }) => {
      const c = [getState().activeCall, getState().heldCall].find((x) => x?.callId === p.callId);
      if (!c) return;
      if (c.recording?.by === 'me' && p.reason === 'declined') toast(t('store.recordingDeclined'));
      dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { recording: undefined, recordingEnded: p.reason } });
    });
    listen('call:react', (p: { callId: string; from: string; emoji: string }) => {
      if (getState().activeCall?.callId === p.callId) pushCallReaction(p.callId, p.from, p.emoji);
    });
    listen('call:media-state', (p: { callId: string; video: boolean }) => dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { peerVideoPaused: !p.video } }));
    // call waiting: the other person put this call on hold (or took it off)
    listen('call:hold', (p: { callId: string; from: string; held: boolean }) => {
      if (p.from === me()) return;
      dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { heldByPeer: p.held } });
    });
    // the other person added people: this call is a group call now — move into its room (no ring)
    listen('call:to-group', (p: { callId: string; from: string; room: CallMove['room']; people?: PublicUserDTO[] }) => {
      if (p.people?.length) registerPeople(p.people.map(toPerson));
      // sent again while the move is pending: already in that room
      if (getState().activeCall?.callId !== p.callId || movedCalls.has(p.callId)) return;
      // a different room id: they merged my call into their group call (not "added people")
      toast(t(p.room.roomId !== p.callId ? 'store.addedToGroupCall' : 'store.nowGroupCall', { name: getPersonName(p.from) }));
      moveToRoom(p.callId, p.room);
    });
    listen('call:missed', (p: { callId: string; from: string; media: 'voice' | 'video'; reason?: string }) => {
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId: p.callId });
      // a silenced call already showed its quiet notice
      if (!wasSilenced(p.callId)) notify?.({ personId: p.from, title: getPersonName(p.from), body: t(p.media === 'video' ? 'store.missedVideoCall' : 'store.missedVoiceCall'), href: '/calls', media: p.media, callId: p.callId });
      reloadCallsSoon();
    });
    for (const ev of ['gcall:incoming', 'gcall:state', 'gcall:joined', 'gcall:left', 'gcall:declined', 'gcall:ended', 'gcall:signal', 'gcall:media', 'gcall:hand', 'gcall:muted-by', 'gcall:chat-live', 'gcall:hold', 'gcall:react', 'gcall:knock', 'gcall:admitted', 'call-event:changed']) {
      listen(ev, (p: Record<string, unknown>) => {
        // only whole people: a signal's `from` is a bare id, and a throw here would drop the event
        const people = eventPeople(p);
        if (people.length) registerPeople(people.map(toPerson));
        if (ev === 'gcall:incoming' && getState().blocked.includes((p.from as PublicUserDTO | undefined)?.id ?? '')) {
          void emitWithAck('gcall:decline', { roomId: p.roomId }).catch(() => {});
          return;
        }
        // Silence unknown callers: someone not in my contacts adding me to a call (not a group chat's call)
        const caller = (p.from as PublicUserDTO | undefined)?.id;
        if (ev === 'gcall:incoming' && !p.chatId && caller && silenceIncoming(getState().settings.silenceUnknown, p.roomId as string, caller)) {
          notify?.({ personId: caller, title: getPersonName(caller), body: t(p.media === 'video' ? 'store.silencedGroupVideoCall' : 'store.silencedGroupVoiceCall'), href: '/calls', media: p.media === 'video' ? 'video' : 'voice', callId: p.roomId as string });
          return;
        }
        if (ev === 'gcall:ended' || ev === 'gcall:declined' || ev === 'gcall:left') reloadCallsSoon();
        // nobody listens yet (the call host attaches after the connection): keep the ring for it
        if (!groupListeners.size && ev === 'gcall:incoming') earlyRing = { p, at: Date.now() };
        for (const l of groupListeners) l(ev, p);
      });
    }
    for (const ev of ['call:offer', 'call:answer', 'call:ice-candidate'] as const) {
      listen(ev, (p: { callId: string; from: string; sdp?: unknown; candidate?: unknown }) => {
        for (const l of signalListeners) l(ev, p);
      });
    }

    /* statuses */
    listen('status:new', reloadStatusesSoon);
    listen('status:published', (p: { scheduledId: string }) => {
      statusHooks.get().published?.(p.scheduledId);
      reloadStatusesSoon();
    });
    listen('status:schedule_failed', (p: { scheduledId: string }) => {
      statusHooks.get().failed?.(p.scheduledId);
      toast(t('store.scheduledStatusFailed'));
    });
    listen('status:viewed', reloadStatusesSoon);
    listen('status:reaction', (p: { statusId: string; userId: string; name?: string; emoji: string | null; at: string }) => {
      if (p.emoji) {
        dispatch({ type: 'INCOMING_STATUS_REACTION', statusId: p.statusId, personId: p.userId, emoji: p.emoji, time: statusTime(Date.parse(p.at), now()) });
        notify?.({ personId: p.userId, title: p.name ?? 'Vaanio', body: t('store.reactedToStatus', { emoji: p.emoji }), href: '/my-status', tag: `status:${p.statusId}:status_reaction` });
      }
      reloadStatusesSoon();
    });
  }

  /* ------------------------------ lifecycle ------------------------------ */
  /** Profile, settings and blocked list — once per session (retried on the next connect if it failed). */
  let bootFailed = false;
  async function boot() {
    if (booted) return;
    const a = account;
    const id = myId ?? (await api.currentUserId());
    myId ??= id;
    // asked together with the profile (one round trip less)
    const blockedReq = api.request<{ users: PublicUserDTO[] }>('/users/me/blocked');
    blockedReq.catch(() => {});
    try {
      const meDto = await api.request<MeDTO>('/users/me');
      myId = meDto.id;
      await opsReady();
      check(a);
      // E2EE: open this account's keys + message database (and bring back the offline queue)
      if (sec) await sec.start(meDto.id);
      check(a);
      fresh.me = true;
      snapshot('me', meDto);
      applyMe(meDto);
      const blocked = await blockedReq;
      registerPeople(blocked.users.map(toPerson));
      dispatch({ type: 'SET_BLOCKED', ids: blockedOverlay(blocked.users.map((u) => u.id), ops) });
      booted = true;
      bootFailed = false;
      onSignedIn?.(meDto.id);
    } catch (e) {
      if (a !== account) return;
      // it's tried again by itself: say it once
      if (!bootFailed && !(e instanceof ApiError && (e.status === 401 || e.isNetwork))) fail(e, t('store.loadProfileFailed'));
      bootFailed = true;
    }
  }

  function applyMe(server: MeDTO) {
    // name / About / settings changed offline win over the server's copy until they're sent
    const meDto = meOverlay(server, ops);
    registerPeople([{ id: 'me', name: meDto.name, username: meDto.username, about: meDto.about, avatarUrl: meDto.avatarUrl ?? null }]);
    dispatch({ type: 'SET_PROFILE', name: meDto.name, about: meDto.about });
    dispatch({ type: 'SET_AVATAR', url: meDto.avatarUrl ?? null });
    dispatch({ type: 'SET_NEEDS_MOBILE', value: !!meDto.needsMobileSetup });
    dispatch({ type: 'SET_NEEDS_CONSENT', value: !!meDto.consent?.needsConsent });
    dispatch({ type: 'SET_KEEP_ARCHIVED', value: meDto.settings.keepArchived });
    dispatch({ type: 'SET_SETTING', key: 'readReceipts', value: meDto.settings.readReceipts });
    // Privacy › Default message timer is kept on my account (the server applies it to chats I start)
    if (meDto.settings.defaultDisappearingSeconds !== undefined) dispatch({ type: 'SET_DISAPPEARING', value: secondsToDefault(meDto.settings.defaultDisappearingSeconds) });
  }

  /** Offline-first cold start: show this account's saved chats, calls, statuses and profile before the server
   *  answers. */
  let warming: Promise<void> | undefined;
  function warmStart(): Promise<void> {
    const a = account;
    warming ??= (async () => {
      if (!sec) return;
      const t0 = now();
      const id = await api.currentUserId().catch(() => undefined);
      if (a !== account) return;
      if (!id || booted) return;
      myId ??= id;
      await opsReady(); // what I changed offline is laid over the cached lists below
      check(a);
      await sec.start(id); // keys + message db + queued messages (🕓) — all on this phone
      // saved contact names, alongside the cached lists, so chat titles don't flash profile names
      const names = onLocalReady?.().catch(() => {});
      const [meDto, chats, calls, feed] = await Promise.all([
        sec.loadSnapshot<MeDTO>('me'),
        sec.loadSnapshot<ChatDTO[]>('chats'),
        sec.loadSnapshot<CallDTO[]>('calls'),
        sec.loadSnapshot<StatusFeedDTO>('statuses'),
      ]);
      await names;
      check(a);
      if (meDto && !fresh.me && meDto.id === id) applyMe(meDto);
      if (chats && !fresh.chats) await applyChats(chats);
      if (calls && !fresh.calls) applyCalls(calls);
      if (feed && !fresh.statuses) applyStatuses(freshFeed(feed, now()));
      log?.event('warm_start', { count: chats?.length ?? 0, ms: now() - t0 });
    })().catch((e) => {
      if (a !== account) return;
      warming = undefined;
      log?.warn('warm_start_failed', { errorCode: (e as Error).message });
    });
    return warming;
  }

  async function refreshPerson(userId: string) {
    try {
      const u = await api.request<PublicUserDTO>(`/users/${userId}`);
      registerPeople([toPerson(u)]);
      // the chat list and header show the chat's own title
      const c = getState().chats.find((x) => x.type === 'direct' && !x.isSelf && x.avatarId === userId);
      if (c && c.title !== getPersonName(userId)) dispatch({ type: 'UPDATE_CHAT', chatId: c.id, patch: { title: getPersonName(userId) } });
      dispatch({ type: 'PRESENCE', userId, online: !!u.online, lastSeenAt: u.lastSeenAt ? Date.parse(u.lastSeenAt) : undefined });
    } catch {
      /* next chat list load brings it */
    }
  }

  /** Logged out / session ended: forget everything from this account. */
  function stop() {
    account++;
    for (const c of uploads) c.abort();
    uploads.clear();
    noticesDone = false;
    ackQueue.clear();
    if (ackTimer) clearTimeout(ackTimer);
    ackTimer = undefined;
    iceCache = undefined;
    typingStop.forEach((t) => clearTimeout(t));
    typingStop.clear();
    typingSent.clear();
    sec?.stop();
    again.stop();
    undone.clear();
    prepared.clear();
    bootFailed = false;
    warming = undefined;
    ops = [];
    ownDeletes.clear();
    justDeleted.clear();
    opsOwner = undefined;
    opsLoaded = Promise.resolve();
    opBusy = undefined;
    opsFlushing = undefined;
    fresh.chats = fresh.calls = fresh.statuses = fresh.me = false;
    statusHooks.get().reset?.();
    booted = false;
    myId = undefined;
    lastSync = undefined;
    sending.clear();
    cancelled.clear();
    cancelQueue.clear();
    lastReadAck.clear();
    typingTimers.forEach(clearTimeout);
    typingTimers.clear();
    if (chatsReload) clearTimeout(chatsReload);
    if (statusReload) clearTimeout(statusReload);
    clearLivePeople();
    onSignedOut?.();
    if (callsReload) clearTimeout(callsReload);
    dispatch({ type: 'RESET', state: initialState({ live: true }) });
  }

  /** E2EE status reply / reaction: a message in the owner's chat quoting the status. */
  async function statusMessage(statusId: string, text: string): Promise<boolean> {
    const st = getState().statuses.find((s) => s.items?.some((i) => i.id === statusId));
    const item = st?.items?.find((i) => i.id === statusId);
    if (!st || !item) return false;
    let chatId = getState().chats.find((c) => c.type === 'direct' && !c.isSelf && c.avatarId === st.personId)?.id;
    if (!chatId) {
      const c = await api.request<ChatDTO>('/chats/direct', { body: { userId: st.personId } });
      registerChats([c]);
      await mergeChats([c]);
      chatId = c.id;
    }
    const id = newId('m');
    const m: Message = {
      id, clientId: id, chatId, senderId: 'me', kind: 'text', text, createdAt: now(), status: 'pending', local: true,
      replyTo: { id: `status-${statusId}`, senderId: st.personId, text: statusQuote(item), kind: 'text' },
    };
    dispatch({ type: 'ADD_MESSAGE', message: m });
    void sendOne(m);
    return true;
  }

  /** "Mentioned you in my status": a message in our 1:1 chat quoting the status. */
  async function mentionMessage(st: StatusDTO, userId: UserId) {
    let chatId = getState().chats.find((c) => c.type === 'direct' && !c.isSelf && c.avatarId === userId)?.id;
    if (!chatId) {
      const c = await api.request<ChatDTO>('/chats/direct', { body: { userId } });
      registerChats([c]);
      await mergeChats([c]);
      chatId = c.id;
    }
    const id = newId('m');
    const m: Message = {
      id, clientId: id, chatId, senderId: 'me', kind: 'text', text: t('store.mentionedInStatus'), createdAt: now(), status: 'pending', local: true,
      replyTo: { id: `status-${st.id}`, senderId: 'me', text: statusQuote(st), kind: 'text' },
    };
    dispatch({ type: 'ADD_MESSAGE', message: m });
    void sendOne(m);
  }

  /** The post's own fields and local files, for the archive on this phone. */
  const archiveSource = (i: StatusPost): ArchiveSource => ({
    clientId: i.clientId!, kind: i.kind,
    text: i.kind === 'text' ? i.text : undefined,
    caption: i.kind === 'image' || i.kind === 'video' ? i.caption : undefined,
    background: i.kind === 'text' || i.kind === 'voice' ? i.background : undefined,
    font: i.kind === 'text' ? i.font : undefined,
    style: i.kind === 'text' ? i.style : undefined,
    durationSec: i.kind === 'video' || i.kind === 'voice' ? i.durationSec : undefined,
    uri: i.kind === 'text' ? undefined : i.uri,
    mimeType: i.kind === 'text' ? undefined : i.mimeType,
    overlayUri: i.kind === 'video' ? i.overlayUri : undefined,
    music: i.kind === 'voice' ? undefined : i.music,
  });
  /** Mentions in a scheduled status that has gone up: told in our chat now. */
  async function sendOwedMentions(mine: StatusDTO[]) {
    const a = account;
    const owed = await statusHooks.get().owedMentions?.(mine.map((s) => s.clientId ?? undefined));
    for (const st of mine.filter((s) => s.clientId && owed?.includes(s.clientId))) {
      for (const userId of st.mentions ?? []) {
        check(a);
        await mentionMessage(st, userId).catch(() => undefined);
      }
    }
  }

  /** an older server can't schedule: say so (nothing was posted) */
  const noSchedule = (e: unknown) => (e instanceof ApiError && e.code === 'route_not_found' ? new ApiError(e.status, e.code, t('store.scheduleUnavailable')) : e);
  /** Upload + post a status (throws; the queue retries it on a network failure). */
  async function doPostStatus(input: StatusPost) {
    const a = account;
    // an offline-queued scheduled post whose time is (nearly) here just goes up now
    const at = sendAt(input.scheduleAt, now());
    const share = { clientId: input.clientId, audience: input.audience, mentions: input.mentions?.length ? input.mentions : undefined, allowShare: input.allowShare || undefined, publishAt: at ? new Date(at).toISOString() : undefined };
    const path = at ? '/statuses/scheduled' : '/statuses';
    let posted: StatusDTO;
    const pick = input.kind !== 'voice' ? input.music : undefined;
    let music: object | undefined;
    if (pick) {
      const song = await uploadFile(pick.uri, pick.mimeType, 'status');
      music = { url: song.url, key: song.key, mimeType: pick.mimeType, size: song.size, title: pick.title, artist: pick.artist || undefined, startSec: Math.round(pick.startSec * 10) / 10, durationSec: Math.round(pick.durationSec * 10) / 10 };
    }
    if (input.kind === 'text') {
      const body = { kind: 'text', text: input.text, background: input.background, font: input.font, style: input.style, music, ...share };
      posted = await api.request<StatusDTO>(path, { body }).catch((e) => {
        // an older server doesn't have this font: the status goes up in the usual one
        if (input.font === 'script' && e instanceof ApiError && e.code === 'validation_failed') return api.request<StatusDTO>(path, { body: { ...body, font: undefined } });
        throw noSchedule(e);
      });
    } else {
      const up = await uploadFile(input.uri, input.mimeType, 'status');
      const durationSec = input.kind === 'image' ? undefined : input.durationSec ? Math.round(input.durationSec * 10) / 10 : undefined;
      const media = { url: up.url, key: up.key, mimeType: input.mimeType, size: up.size, durationSec };
      let overlay: object | undefined;
      if (input.kind === 'video' && input.overlayUri) {
        const layer = await uploadFile(input.overlayUri, 'image/png', 'status');
        overlay = { url: layer.url, key: layer.key, mimeType: 'image/png', size: layer.size };
      }
      posted = await api.request<StatusDTO>(path, {
        body: input.kind === 'voice'
          ? { kind: 'voice', background: input.background, media, ...share }
          : { kind: input.kind, caption: input.caption || undefined, media, music, overlay, ...share },
      }).catch((e) => { throw noSchedule(e); });
    }
    statusHooks.get().posted?.(archiveSource(input), at ?? now(), at ? posted : undefined);
    // scheduled: mentions are told once it's up (see owedMentions)
    if (at) return;
    // tell each mentioned person in our chat (sent — and end-to-end encrypted — by this phone)
    for (const userId of input.mentions ?? []) {
      check(a);
      await mentionMessage(posted, userId).catch(() => undefined);
    }
    // it's posted: a failed refresh must not make the queue post it twice
    await loadStatuses().catch(() => reloadStatusesSoon());
  }

  /** without encryption the history is on the server: only what's loaded here */
  const loaded = (chatId: ChatId, fits: (m: Message) => boolean) => (getState().messages[chatId] ?? []).filter((m) => !m.deleted && m.kind !== 'system' && fits(m)).reverse();
  function searchLoaded(chatId: ChatId, query: string) {
    const t = query.trim().toLowerCase();
    return t ? loaded(chatId, (m) => [m.text, m.caption, m.poll?.question, m.media?.fileName].some((x) => x?.toLowerCase().includes(t))).slice(0, 200) : [];
  }
  const mediaLoaded = (chatId: ChatId) => loaded(chatId, (m) => !!m.media || linksIn(m.text).length > 0 || linksIn(m.caption).length > 0);

  async function acceptIncoming(callId: string): Promise<boolean> {
    const inc = getState().incomingCall;
    try {
      const ack = await emitWithAck('call:accept', { callId });
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId });
      if (!ack.ok) {
        callErr(ack);
        return false;
      }
      if (inc?.callId === callId) dispatch({ type: 'SET_CALL', call: { personId: inc.personId, media: inc.media, startedAt: now(), callId, phase: 'connected' } });
      rememberCall(callId);
      return true;
    } catch {
      // stop ringing here; if the call still rings when we're back online, the server rings this phone again
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId });
      toast(t('store.answerFailed'));
      return false;
    }
  }
  /** call waiting: the call on hold becomes the active one; the active one goes on hold */
  async function swapHeld(): Promise<boolean> {
    const h = getState().heldCall;
    if (!h?.callId) return false;
    const ack = await emitWithAck('call:hold', { callId: h.callId, held: false }).catch(() => null);
    if (!ack?.ok) {
      toast(ack && !ack.ok ? callErrorText(ack.error.code) : offlineMessage());
      return false;
    }
    dispatch({ type: 'SWAP_CALLS' });
    return true;
  }

  /* ------------------------------ commands ------------------------------ */
  return {
    /** Follow the socket: attach to each new one, reset the store when it's closed (logout). Returns unsubscribe. */
    bind: () => {
      // show this phone's data at once, whether or not the network is there
      void warmStart();
      const off = sockets.onLifecycle(attach, stop);
      return () => {
        off();
        for (const [sock, event, fn] of listeners.splice(0)) sock.off(event, fn);
        attached.clear();
      };
    },
    flushOutbox,
    /** chat list + this phone's previews again (after a backup restore) */
    reloadChats: () => {
      reloadLocalStores(); // broadcast lists / sticker packs from the backup
      return loadChats(true);
    },
    /** The app is in front again: reconnect, or send what waited, without the rest of the pause. */
    wake() {
      // reconnects at once when the connection is gone, or only looks open after the phone slept
      sockets.wake?.();
      if (!connected()) return;
      again.stop();
      flushOutbox();
      void flushOps();
      for (const [name, run] of [...undone]) void step(name, run);
      if (sec?.e2ee) void sec.resume().catch(() => {});
    },
    /** Vaanio closed (headless): this phone's lists, then, with `drain`, what waits on the relay (HTTP only).
     *  False when not signed in or the keys couldn't open. */
    async syncInBackground(drain = true): Promise<boolean> {
      await warmStart();
      if (!sec?.e2ee) return false;
      if (drain) await sec.onConnect();
      // a new chat's first message: its notice waits for the chat list
      if (drain) await sec.announced(8_000);
      return true;
    },
    /** Ends this layer's work without resetting shared state (a headless run handing the keys to the app). */
    halt() {
      account++;
      sec?.stop();
      again.stop();
      if (chatsReload) clearTimeout(chatsReload);
    },
    searchChat: async (chatId: ChatId, query: string): Promise<Message[]> => (sec ? sec.searchChat(chatId, query) : searchLoaded(chatId, query)),
    chatMedia: async (chatId: ChatId): Promise<Message[]> => (sec ? sec.chatMedia(chatId) : mediaLoaded(chatId)),
    loadUntil: async (chatId: ChatId, id: MessageId): Promise<boolean | 'too_far'> => (sec ? sec.loadUntil(chatId, id) : !!getState().messages[chatId]?.some((m) => m.id === id)),
    /** Delete for me / star a message that isn't loaded (Manage storage lists those too) */
    deleteStored: async (chatId: ChatId, id: MessageId) => { await sec?.deleteStored(chatId, id).catch((e) => fail(e)); },
    starStored: async (chatId: ChatId, id: MessageId) => { await sec?.starStored(chatId, id).catch((e) => fail(e)); },
    /** Before a chat is cleared or deleted: stop what's still going out, and remove its files from this phone. */
    emptyChat(chatId: ChatId, keepStarred: boolean) {
      for (const m of getState().messages[chatId] ?? []) if (m.senderId === 'me' && m.status === 'pending' && !(keepStarred && m.starred)) cancelSend(m);
      if (sec) void sec.removeChatFiles(chatId, keepStarred).catch((e) => log?.warn('chat_files_failed', { err: e }));
    },
    loadMessages: (chatId: ChatId) => loadMessages(chatId).catch((e) => quiet(e, t('store.loadMessagesFailed'))),
    /** disappearing messages: purge what expired (phone database + media files); server mode just hides it */
    purgeExpired: async (): Promise<number> => {
      if (sec) return sec.purgeExpired();
      dispatch({ type: 'EXPIRE', now: now() });
      return 0;
    },
    nextExpiry: async (): Promise<number | undefined> => (sec ? sec.nextExpiry() : undefined),
    /** Chat history › Export chat: the whole chat from this phone (end-to-end encrypted chats live only here) */
    chatHistory: async (chatId: ChatId): Promise<Message[]> => (sec ? sec.allMessages(chatId) : getState().messages[chatId] ?? []),
    loadOlder,
    send: (m: Message) => void sendOne(m),
    cancelSend,
    flushCancels,
    uploadFile,
    reconnect: () => {
      const s = sockets.connect();
      attach(s);
      if (!s.connected) s.connect();
    },
    disconnect: () => getSocket()?.disconnect(),

    markRead(chatId: ChatId) {
      if (sec) {
        // "Mark as unread" is kept on the account: opening the chat ends it there too
        if (chatOf(chatId)?.markedUnread) void perform({ kind: 'chat', ids: [chatId], action: 'read' }).catch(() => {});
        return void sec.markRead(chatId).catch((e) => log?.warn('read_receipt_failed', { err: e }));
      }
      const list = getState().messages[chatId] ?? [];
      const last = [...list].reverse().find((m) => m.server && m.senderId !== 'me' && m.kind !== 'system');
      const chat = chatOf(chatId);
      if (!chat || (!last && !chat.unread && !chat.markedUnread)) return;
      if (last && lastReadAck.get(chatId) === last.id && !chat.unread && !chat.markedUnread) return;
      if (last) lastReadAck.set(chatId, last.id);
      const s = getSocket();
      if (s?.connected) s.emit('message:read', { chatId });
      else void api.request(`/chats/${chatId}/read`, { body: {} }).catch(() => {});
    },

    typing(chatId: ChatId) {
      const s = getSocket();
      if (!s?.connected || getState().settings.hideTyping) return;
      if (isMessageRequest(getState().chats.find((c) => c.id === chatId), (u) => !!savedNameOf(u))) return;
      const t = now();
      if (t - (typingSent.get(chatId) ?? 0) > 3000) {
        typingSent.set(chatId, t);
        s.emit('typing', { chatId, isTyping: true });
      }
      const prev = typingStop.get(chatId);
      if (prev) clearTimeout(prev);
      typingStop.set(chatId, setTimeout(() => {
        typingStop.delete(chatId);
        typingSent.delete(chatId);
        getSocket()?.emit('typing', { chatId, isTyping: false });
      }, 4000));
    },

    /** Offline: applied already by the store, queued here and sent on the next connect. */
    async chatAction(ids: ChatId[], action: ChatActionName, muteSeconds?: number, until?: number | null) {
      if (!ids.length) return;
      try {
        await perform(until !== undefined ? { kind: 'chat', ids, action, muteSeconds, until } : { kind: 'chat', ids, action, muteSeconds });
      } catch (e) {
        fail(e);
        void loadChats().catch(() => {});
      }
    },

    /** "Message yourself" — created on first use */
    async openSelf(): Promise<ChatId | null> {
      try {
        const c = await api.request<ChatDTO>('/chats/self', { body: {} });
        await mergeChats([c]);
        return c.id;
      } catch (e) {
        fail(e, t('store.openNotesFailed'));
        return null;
      }
    },
    /** Forward to up to 5 chats. The server reuses the stored files (no second upload, nothing more billed). If a
     *  file's cloud copy was already cleaned up, the phone's saved copy is sent instead. */
    async forward(sources: Message[], chatIds: ChatId[]): Promise<boolean> {
      if (sec) return sec.forward(sources, chatIds);
      const ids = sources.filter((m) => m.server && UUID.test(m.id)).map((m) => m.id);
      if (!ids.length || !chatIds.length) return false;
      try {
        const r = await api.request<{ messages: MessageDTO[] }>('/messages/forward', { body: { messageIds: ids, chatIds } });
        for (const dto of r.messages) {
          if (!chatOf(dto.chatId)) reloadChatsSoon();
          dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(dto), now: now() });
        }
        return true;
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'media_expired')) {
          fail(e, t('store.forwardFailed'));
          return false;
        }
        // re-send from this phone: text as-is, files from the saved copy
        let sent = 0;
        for (const chatId of chatIds) {
          for (const s of sources) {
            const local = s.media ? store?.localUri({ id: s.id, clientId: s.clientId, url: s.media.url }) ?? s.media.localUri : undefined;
            if (s.media && !local) continue;
            const id = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
            const copy: Message = {
              id, clientId: id, chatId, senderId: 'me', kind: s.kind, text: s.text, caption: s.caption, durationSec: s.durationSec,
              media: s.media ? { localUri: local, mimeType: s.media.mimeType, fileName: s.media.fileName, width: s.media.width, height: s.media.height, durationSec: s.media.durationSec } : undefined,
              forwarded: true, createdAt: now(), status: 'pending', local: true,
            };
            dispatch({ type: 'ADD_MESSAGE', message: copy });
            void sendOne(copy);
            sent++;
          }
        }
        if (!sent) toast(t('store.forwardFilesGone'));
        return sent > 0;
      }
    },
    ackDownloaded: (messageId: string) => (sec ? sec.ackDownloaded(messageId) : ackDownloaded(messageId)),
    /** E2EE: security codes + whole-history search on this phone (null without E2EE) */
    security: sec
      ? { safetyNumber: sec.safetyNumber, isVerified: sec.isVerified, setVerified: sec.setVerified, search: sec.search, browse: sec.browse, starred: sec.starred, setStarred: sec.setStarred, kept: sec.kept }
      : null,
    async openDirect(userId: UserId): Promise<ChatId | null> {
      try {
        const c = await api.request<ChatDTO>('/chats/direct', { body: { userId } });
        registerChats([c]);
        await mergeChats([c]);
        return c.id;
      } catch (e) {
        fail(e, t('store.openChatFailed'));
        return null;
      }
    },

    /** New chat search: is this one typed number on Vaanio? (rate-limited server-side; nothing stored) */
    async lookupNumber(raw: string): Promise<NumberLookup> {
      const r = await api.request<{ number: string; self: boolean; user: PublicUserDTO | null }>('/users/lookup-number', { body: { mobile: raw } });
      if (r.user) registerPeople([toPerson(r.user)]);
      return { number: r.number, self: r.self, userId: r.user?.id ?? null };
    },

    async searchUsers(q: string): Promise<UserId[]> {
      const r = await api.request<{ users: PublicUserDTO[] }>('/users/search', { query: { q } });
      registerPeople(r.users.map(toPerson));
      return r.users.map((u) => u.id);
    },

    async createGroup(title: string, description: string, memberIds: UserId[], opts: NewGroupOptions = {}): Promise<ChatId | null> {
      try {
        const r = await api.request<{ chat: ChatDTO; skipped: string[]; needsInvite?: string[] }>('/groups', {
          body: { title, description: description || undefined, memberIds, disappearingSeconds: opts.disappearingSeconds, permissions: opts.permissions },
        });
        registerChats([r.chat]);
        await mergeChats([r.chat]);
        if (r.skipped.length) toast(t('store.membersSkipped', { count: r.skipped.length }));
        // their Groups privacy doesn't let me add them: the server didn't add them, so say so
        if (r.needsInvite?.length) toast(t('store.membersNeedInvite', { count: r.needsInvite.length }));
        void loadGroupInfo(r.chat.id).catch(() => {});
        return r.chat.id;
      } catch (e) {
        fail(e, t('store.createGroupFailed'));
        return null;
      }
    },

    /** Offline: queued (the phone already shows it) and sent on the next connect. Resolves 'queued' then. */
    async setBlocked(userId: UserId, block: boolean): Promise<'done' | 'queued' | 'failed'> {
      try {
        return await perform({ kind: 'block', userId, block });
      } catch (e) {
        fail(e);
        // put my list back at once (the reload below may not get through)
        const cur = getState().blocked;
        dispatch({ type: 'SET_BLOCKED', ids: block ? cur.filter((id) => id !== userId) : cur.includes(userId) ? cur : [...cur, userId] });
        await reloadBlocked();
        return 'failed';
      }
    },

    /** Message request › Accept: replies, receipts and typing as usual from now on */
    async acceptChat(chatId: ChatId): Promise<boolean> {
      dispatch({ type: 'UPDATE_CHAT', chatId, patch: { accepted: true } });
      try {
        await perform({ kind: 'acceptChat', chatId });
        return true;
      } catch (e) {
        dispatch({ type: 'UPDATE_CHAT', chatId, patch: { accepted: false } });
        fail(e);
        return false;
      }
    },

    async deleteChats(ids: ChatId[]) {
      for (const id of ids) scheduleHooks.dropChat(id);
      const at = now();
      for (const id of ids) {
        try {
          await perform({ kind: 'deleteChat', chatId: id, at });
        } catch (e) {
          fail(e);
          reloadChatsSoon();
        }
      }
    },
    clearChat: (chatId: ChatId, keepStarred: boolean) =>
      sec ? Promise.resolve() : api.request(`/chats/${chatId}/clear`, { body: { keepStarred } }).catch((e) => { fail(e); void loadMessages(chatId).catch(() => {}); }),
    /* ---- group admin (WhatsApp group info / permissions) — each throws ApiError with the server's reason ---- */
    async updateGroup(chatId: ChatId, patch: GroupPatch) {
      await api.request(`/groups/${chatId}`, { method: 'PATCH', body: patch });
      await loadGroupInfo(chatId).catch(() => {});
    },
    async addGroupMembers(chatId: ChatId, userIds: UserId[]): Promise<{ added: number; skipped: number; needsInvite: number }> {
      const r = await api.request<{ added: string[]; skipped: string[]; needsInvite?: string[] }>(`/groups/${chatId}/members`, { body: { userIds } });
      await loadGroupInfo(chatId).catch(() => {});
      return { added: r.added.length, skipped: r.skipped.length, needsInvite: r.needsInvite?.length ?? 0 };
    },
    async removeGroupMember(chatId: ChatId, userId: UserId) {
      await api.request(`/groups/${chatId}/members/${userId}`, { method: 'DELETE' });
      await loadGroupInfo(chatId).catch(() => {});
    },
    async setGroupAdmin(chatId: ChatId, userId: UserId, admin: boolean) {
      await api.request(`/groups/${chatId}/admins/${userId}`, { method: admin ? 'PUT' : 'DELETE' });
      await loadGroupInfo(chatId).catch(() => {});
    },
    async answerJoinRequest(chatId: ChatId, userId: UserId, approve: boolean) {
      await api.request(`/groups/${chatId}/requests/${userId}`, { body: { approve } });
      await loadGroupInfo(chatId).catch(() => {});
    },
    /** my own label, or (admins) someone else's */
    async setMemberTag(chatId: ChatId, tag: string, userId?: UserId) {
      await api.request(`/groups/${chatId}/tag`, { method: 'PUT', body: { tag, ...(userId && userId !== 'me' ? { userId } : {}) } });
      await loadGroupInfo(chatId).catch(() => {});
    },
    /** admins: admin, moderator or ordinary member */
    async setGroupRole(chatId: ChatId, userId: UserId, role: 'admin' | 'moderator' | 'member') {
      await api.request(`/groups/${chatId}/roles/${userId}`, { method: 'PUT', body: { role } });
      await loadGroupInfo(chatId).catch(() => {});
    },
    async resetGroupInvite(chatId: ChatId) {
      await api.request(`/groups/${chatId}/invite`, { body: {} });
      await loadGroupInfo(chatId).catch(() => {});
    },
    invitePreview: (code: string) => api.request<GroupInvitePreview>(`/groups/invite/${code}`),
    async joinGroup(code: string): Promise<{ chatId: ChatId; pending: boolean }> {
      const r = await api.request<{ chatId: string; pending?: boolean }>('/groups/join', { body: { code } });
      if (!r.pending) {
        reloadChatsSoon();
        await loadGroupInfo(r.chatId).catch(() => {});
      }
      return { chatId: r.chatId, pending: !!r.pending };
    },
    /** This chat's disappearing-messages timer (1-to-1 and groups; groups: anyone unless only admins edit
     *  settings). */
    async setChatTimer(chatId: ChatId, seconds: number) {
      await api.request(`/chats/${chatId}/disappearing`, { method: 'PUT', body: { seconds } });
      dispatch({ type: 'UPDATE_CHAT', chatId, patch: { disappearingSeconds: seconds } });
    },

    async exitGroup(chatId: ChatId): Promise<'done' | 'queued' | 'failed'> {
      try {
        return await perform({ kind: 'exitGroup', chatId });
      } catch (e) {
        fail(e);
        reloadChatsSoon();
        return 'failed';
      }
    },

    /** `mine` = my reaction before this tap (the store already applied the toggle optimistically) */
    async react(chatId: ChatId, id: MessageId, emoji: string, mine: string | undefined) {
      if (sec) return void (await sec.react(chatId, id, emoji, mine).catch((e) => fail(e)));
      try {
        const r = await api.request<{ emoji: string | null }>(`/messages/${id}/reaction`, { method: 'PUT', body: { emoji: mine === emoji ? null : emoji } });
        dispatch({ type: 'REACTION_EVENT', chatId, id, userId: 'me', emoji: r.emoji });
      } catch (e) {
        fail(e);
        void loadMessages(chatId).catch(() => {});
      }
    },
    star: (id: MessageId, starred: boolean) => sec ? Promise.resolve() : api.request(`/messages/${id}/star`, { method: 'PUT', body: { starred } }).catch((e) => fail(e)),
    /** Keep in chat (end-to-end encrypted chats only) */
    keep: async (chatId: ChatId, id: MessageId, keep: boolean) => (sec ? sec.keep(chatId, id, keep).catch((e) => { fail(e); return false; }) : false),
    async edit(chatId: ChatId, id: MessageId, text: string) {
      if (sec) return void (await sec.edit(chatId, id, text).catch((e) => fail(e)));

      try {
        dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(await api.request<MessageDTO>(`/messages/${id}`, { method: 'PATCH', body: { text } })), now: now() });
      } catch (e) {
        fail(e);
        void loadMessages(chatId).catch(() => {});
      }
    },
    async deleteMessage(chatId: ChatId, m: Message, forEveryone: boolean) {
      if (sec) return void (await sec.deleteMessage(chatId, m, forEveryone).catch((e) => fail(e)));
      if (!m.server) {
        if (m.senderId === 'me') cancelSend(m); // queued / in flight: tombstone it
        return;
      }
      try {
        if (forEveryone) await api.request(`/messages/${m.id}`, { method: 'DELETE', query: { forEveryone: 'true' } });
        else await api.request('/messages/hide', { body: { messageIds: [m.id] } });
        void store?.removeForMessage(m.id).catch(() => {});
      } catch (e) {
        fail(e);
        void loadMessages(chatId).catch(() => {});
      }
    },
    async vote(chatId: ChatId, id: MessageId, optionId: string) {
      if (sec) return void (await sec.vote(chatId, id, optionId).catch((e) => fail(e)));
      const poll = getState().messages[chatId]?.find((m) => m.id === id)?.poll;
      try {
        const p = await api.request<NonNullable<MessageDTO['poll']>>(`/messages/${id}/vote`, { body: { optionIds: poll ? nextVote(poll, optionId) : [optionId] } });
        dispatch({ type: 'POLL_UPDATE', chatId, id, poll: toPoll(p, me()) });
      } catch (e) {
        fail(e);
      }
    },
    /* calls */
    loadCalls: () => loadCalls().catch((e) => quiet(e, t('store.loadCallsFailed'))),
    async clearCallLogs() {
      dispatch({ type: 'SET_CALL_LOGS', logs: [] });
      try {
        await api.request('/calls', { method: 'DELETE' });
      } catch (e) {
        fail(e);
        reloadCallsSoon();
      }
    },
    /** Ring someone (1-to-1 only: group calls aren't available yet). Resolves false if it couldn't start (reason toasted). */
    async startCall(personId: UserId, media: 'voice' | 'video', group?: { chatId: string }): Promise<boolean> {
      if (getState().activeCall?.callId) {
        toast(t('store.alreadyOnCall'));
        return false;
      }
      if (group) {
        toast(t('store.groupCallsUnavailable'));
        return false;
      }
      const mine = {};
      placing = mine;
      const cancelled = () => placing !== mine;
      try {
        const ack = await emitCall<{ callId: string; chatId: string; waiting?: boolean }>('call:invite', { toUserId: personId, media }, cancelled);
        if (cancelled()) {
          if (ack.ok) void emitWithAck('call:end', { callId: ack.data.callId }).catch(() => undefined);
          return false;
        }
        if (!ack.ok) {
          callErr(ack);
          if (ack.error.code === 'busy') reloadCallsSoon();
          return false;
        }
        dispatch({ type: 'SET_CALL', call: { personId, media, startedAt: now(), callId: ack.data.callId, phase: 'calling', outgoing: true, ...(ack.data.waiting ? { peerOnCall: true } : {}) } });
        const { callId } = ack.data;
        rememberCall(callId);
        limitRing(() => {
          if (!isRinging(callId)) return;
          toast(t('store.noAnswer'));
          dispatch({ type: 'END_CALL', callId });
          void emitWithAck('call:end', { callId }).catch(() => undefined);
          reloadCallsSoon();
        });
        return true;
      } catch {
        if (!cancelled()) toast(offlineMessage());
        return false;
      } finally {
        if (!cancelled()) placing = null;
      }
    },
    acceptCall: (callId: string) => acceptIncoming(callId),
    async declineCall(callId: string) {
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId });
      await emitWithAck('call:decline', { callId }).catch(() => undefined);
      reloadCallsSoon();
    },
    async endCall() {
      placing = null;
      const c = getState().activeCall;
      if (!c?.callId) return;
      dispatch({ type: 'END_CALL', callId: c.callId });
      await emitWithAck('call:end', { callId: c.callId }).catch(() => undefined);
      reloadCallsSoon();
    },
    /** Call waiting: answer the call ringing while I'm on another. The current call goes on hold, or ends. */
    async answerWaiting(callId: string, how: 'hold' | 'end'): Promise<boolean> {
      const c = getState().activeCall;
      if (c?.callId && how === 'hold') {
        if (getState().heldCall) return false;
        const ack = await emitWithAck('call:hold', { callId: c.callId, held: true }).catch(() => null);
        if (!ack?.ok) {
          toast(ack && !ack.ok ? callErrorText(ack.error.code) : offlineMessage());
          return false;
        }
        dispatch({ type: 'HOLD_CALL', callId: c.callId });
      } else if (c?.callId) {
        const keep = getState().heldCall?.callId;
        dispatch({ type: 'END_CALL', callId: c.callId });
        // a call already on hold stays on hold (END_CALL made it the active one)
        if (keep) dispatch({ type: 'HOLD_CALL', callId: keep });
        await emitWithAck('call:end', { callId: c.callId }).catch(() => undefined);
      }
      const ok = await acceptIncoming(callId);
      // the new call couldn't be answered (the caller gave up): back to the call on hold
      if (!ok && how === 'hold' && !getState().activeCall && getState().heldCall) await swapHeld();
      reloadCallsSoon();
      return ok;
    },
    /** Hold / Resume the call on screen (both sides' audio and video pause; the other person sees "On hold"). */
    async holdCall(held: boolean): Promise<boolean> {
      const c = getState().activeCall;
      if (!c?.callId || c.phase !== 'connected') return false;
      const ack = await emitWithAck<{ held: boolean; swapped: string | null }>('call:hold', { callId: c.callId, held }).catch(() => null);
      if (!ack?.ok) {
        toast(ack && !ack.ok ? callErrorText(ack.error.code) : offlineMessage());
        return false;
      }
      dispatch({ type: 'PATCH_CALL', callId: c.callId, patch: { heldByMe: held } });
      // resuming put my other call on hold on the server (swapped): show it held here too
      const other = getState().heldCall;
      if (!held && ack.data?.swapped && other?.callId === ack.data.swapped) dispatch({ type: 'PATCH_CALL', callId: other.callId, patch: { heldByMe: true } });
      return true;
    },
    /** The call on hold becomes the active one; the active one goes on hold. */
    swapCalls: () => swapHeld(),
    /** hang up the call on hold (the active one goes on) */
    async endHeldCall() {
      const h = getState().heldCall;
      if (!h?.callId) return;
      dispatch({ type: 'END_CALL', callId: h.callId });
      await emitWithAck('call:end', { callId: h.callId }).catch(() => undefined);
      reloadCallsSoon();
    },
    /** Add participant: this 1-to-1 call becomes a group call (same call) and the people picked are rung. */
    async addPeopleToCall(userIds: UserId[]): Promise<boolean> {
      const c = getState().activeCall;
      if (!c?.callId) return false;
      const r = await emitWithAck<{ room: CallMove['room']; rung: string[]; people: PublicUserDTO[] }>('call:add-people', { callId: c.callId, userIds }).catch(() => null);
      if (!r?.ok) {
        toast(r && !r.ok ? addErrorText(r.error.code, MAX_ROOM_PEOPLE) : offlineMessage());
        return false;
      }
      registerPeople(r.data.people.map(toPerson));
      // someone picked was on another call: say so (the others ring)
      const missed = notRungText(userIds, r.data.rung, (id) => getPersonName(id).split(' ')[0]);
      if (missed) toast(missed);
      // I hung up while the server was turning it into a group call: out of that one too
      if (getState().activeCall?.callId !== c.callId && getState().heldCall?.callId !== c.callId) {
        void emitWithAck('gcall:leave', { roomId: c.callId }).catch(() => undefined);
        return false;
      }
      moveToRoom(c.callId, r.data.room);
      return true;
    },
    /** Merge: the waiting call, or my live 1-to-1 call (group call on hold), joins my group call. */
    async mergeCallIntoGroup(callId: string): Promise<boolean> {
      const st = getState();
      const personId = [st.incomingCall, st.activeCall, st.heldCall].find((c) => c?.callId === callId)?.personId;
      const name = personId ? getPersonName(personId).split(' ')[0] : '';
      const r = await emitWithAck<{ roomId: string }>('call:merge', { callId }).catch(() => null);
      if (!r?.ok) {
        const code = r && !r.ok ? r.error.code : null;
        toast(!r ? offlineMessage()
          : code === 'too_many_participants' ? t('callExtras.mergeFull', { max: MAX_ROOM_PEOPLE })
          : code === 'user_unavailable' ? t('callExtras.mergeUnavailable', { name })
          : code === 'in_group_call' ? t('callExtras.mergeInOtherGroup', { name })
          : code === 'call_not_found' ? t('store.callEnded')
          : t('callExtras.mergeFailed'));
        return false;
      }
      toast(t('callExtras.mergedJoined', { name }));
      return true;
    },
    /** the media host moves the call's media into the group call room (see CallMediaHost) */
    onCallMoved(cb: (m: CallMove) => void) {
      moveListeners.add(cb);
      return () => void moveListeners.delete(cb);
    },
    /** Screen share (video calls): tells the other side; the track swap happens in the media engine. */
    async shareScreen(active: boolean): Promise<boolean> {
      const c = getState().activeCall;
      if (!c?.callId) return false;
      // stopped is stopped here, also when the server can't be told right now
      if (!active) dispatch({ type: 'PATCH_CALL', callId: c.callId, patch: { screenShare: undefined } });
      const r = await emitWithAck(active ? 'call:screen-share-start' : 'call:screen-share-stop', { callId: c.callId }).catch(() => null);
      if (!r?.ok) {
        log?.event('screen_share_failed', { errorCode: r ? r.error.code : 'offline' });
        if (active) toast(r && !r.ok ? r.error.message : offlineMessage());
        return false;
      }
      if (active) dispatch({ type: 'PATCH_CALL', callId: c.callId, patch: { screenShare: 'me' } });
      return true;
    },
    /** Consented recording: the server tells the other person *before* we record anything. */
    async startRecording(mode: 'manual' | 'auto'): Promise<boolean> {
      const c = getState().activeCall;
      if (!c?.callId) return false;
      const r = await emitWithAck('call:recording-start', { callId: c.callId, mode }).catch(() => null);
      if (!r?.ok) {
        log?.event('recording_start_failed', { errorCode: r ? r.error.code : 'offline' });
        if (r && !r.ok && mode === 'manual') toast(r.error.message);
        return false;
      }
      dispatch({ type: 'PATCH_CALL', callId: c.callId, patch: { recording: { by: 'me', mode, startedAt: now() }, recordingEnded: undefined } });
      return true;
    },
    async stopRecording() {
      const c = getState().activeCall;
      if (!c?.callId) return;
      dispatch({ type: 'PATCH_CALL', callId: c.callId, patch: { recording: undefined, recordingEnded: 'stopped' } });
      await emitWithAck('call:recording-stop', { callId: c.callId }).catch(() => undefined);
    },
    /** The other person is recording and I don't consent → it stops on their phone. */
    async declineRecording() {
      const c = getState().activeCall;
      if (!c?.callId) return;
      dispatch({ type: 'PATCH_CALL', callId: c.callId, patch: { recording: undefined, recordingEnded: 'declined' } });
      await emitWithAck('call:recording-decline', { callId: c.callId }).catch(() => undefined);
    },
    /** Low data / camera off → the other side shows "video paused". */
    async setCallMediaState(video: boolean, lowData: boolean) {
      const c = getState().activeCall;
      if (!c?.callId) return;
      dispatch({ type: 'PATCH_CALL', callId: c.callId, patch: { lowData } });
      if (c.phase === 'connected') await emitWithAck('call:media-state', { callId: c.callId, video, lowData }).catch(() => undefined);
    },
    /** STUN + optional TURN from the server (cached for the session). */
    /** a relay is on the server's list (null: the server couldn't be asked, so nothing is confirmed) */
    async hasRelay(): Promise<boolean | null> {
      if (!freshIce(iceCache, Date.now())) {
        try {
          const r = await api.request<{ iceServers: IceServer[]; ttlSeconds?: number }>('/calls/ice-servers');
          iceCache = cacheIce(r.iceServers, r.ttlSeconds, Date.now());
        } catch {
          return null;
        }
      }
      return hasTurn(iceCache!.servers);
    },
    async iceServers(): Promise<IceServer[]> {
      const cached = freshIce(iceCache, Date.now());
      if (cached) return cached;
      try {
        const r = await api.request<{ iceServers: IceServer[]; ttlSeconds?: number }>('/calls/ice-servers');
        iceCache = cacheIce(r.iceServers, r.ttlSeconds, Date.now());
      } catch (e) {
        log?.warn('ice_servers_failed', e instanceof ApiError ? { status: e.status } : {});
        // an older list while its TURN passwords last, else STUN only
        return fallbackIce(iceCache, Date.now());
      }
      return iceCache.servers;
    },
    /** Group calls, call links and scheduled calls: socket requests + events (people in replies are remembered). */
    groupPort: {
      async emit<T = unknown>(event: string, data: Record<string, unknown>): Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string } }> {
        try {
          const r = await (event === 'gcall:start' ? emitCall<T>(event, data) : emitWithAck<T>(event, data));
          if (r.ok) {
            const d = r.data as Record<string, unknown> | undefined;
            const people = [...((d?.people as PublicUserDTO[] | undefined) ?? []), ...((d?.inCall as PublicUserDTO[] | undefined) ?? []), ...(d?.creator ? [d.creator as PublicUserDTO] : [])];
            if (people.length) registerPeople(people.map(toPerson));
          }
          if (event === 'gcall:start' || event === 'gcall:leave') reloadCallsSoon();
          return r as { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
        } catch {
          return { ok: false, error: { code: 'offline', message: offlineMessage() } };
        }
      },
      on(cb: (event: string, data: Record<string, unknown>) => void) {
        groupListeners.add(cb);
        const ring = earlyRing;
        earlyRing = undefined;
        if (ring && Date.now() - ring.at < RING_LIMIT_MS) cb('gcall:incoming', ring.p);
        return () => void groupListeners.delete(cb);
      },
      async request<T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
        const r = await api.request<T>(path, init as never);
        const people = JSON.stringify(r ?? null).includes('"host"') ? extractPeople(r) : [];
        if (people.length) registerPeople(people.map(toPerson));
        return r;
      },
      remember: (people: PublicUserDTO[]) => registerPeople(people.map(toPerson)),
      /** an event cover photo (prepared JPEG) → its stored URL */
      uploadCover: async (localUri: string) => (await uploadFile(localUri, 'image/jpeg', 'avatar')).url,
    },
    /** WebRTC signalling for a media engine (react-native-webrtc in a development build). */
    sendSignal: (event: Signal, data: { callId: string; sdp?: unknown; candidate?: unknown }) => emitWithAck(event, data),
    onSignal(cb: (event: Signal, data: { callId: string; from: string; sdp?: unknown; candidate?: unknown }) => void) {
      signalListeners.add(cb);
      return () => void signalListeners.delete(cb);
    },

    /* statuses */
    loadStatuses: () => loadStatuses().catch((e) => quiet(e, t('store.loadUpdatesFailed'))),
    viewStatus: (statusId: string) => perform({ kind: 'viewStatus', id: statusId }).catch(() => {}),
    async reactStatus(statusId: string, emoji: string | null) {
      try {
        const r = await api.request<{ emoji: string | null; message: MessageDTO | null }>(`/statuses/${statusId}/reaction`, { method: 'PUT', body: { emoji } });
        // E2EE: the reaction also goes to their chat, encrypted by this phone
        if (sec && emoji) await statusMessage(statusId, emoji);
        // the server also drops the reaction into the owner's chat as a reply quoting the status
        if (r.message) {
          if (!chatOf(r.message.chatId)) reloadChatsSoon();
          dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(r.message), now: now() });
        }
      } catch (e) {
        fail(e);
        reloadStatusesSoon();
      }
    },
    async replyStatus(statusId: string, text: string): Promise<boolean> {
      if (sec) {
        const ok = await statusMessage(statusId, text).catch(() => false);
        if (!ok) toast(t('store.replyFailed'));
        return ok;
      }
      try {
        const clientMessageId = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
        const r = await api.request<{ chatId: string; message: MessageDTO }>(`/statuses/${statusId}/reply`, { body: { text, clientMessageId } });
        if (!chatOf(r.chatId)) reloadChatsSoon();
        dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(r.message), now: now() });
        return true;
      } catch (e) {
        fail(e, t('store.replyFailed'));
        return false;
      }
    },
    async setStatusMute(userId: UserId, muted: boolean) {
      try {
        await perform({ kind: 'statusMute', userId, muted });
      } catch (e) {
        fail(e);
        reloadStatusesSoon();
      }
    },
    /** Offline: kept (with its files on this phone) and posted on the next connect — true either way. */
    async postStatus(given: StatusPost): Promise<boolean> {
      const input: StatusPost = { ...given, clientId: given.clientId ?? newId('st') };
      try {
        if ((await perform({ kind: 'postStatus', input })) === 'queued' && !connected()) toast(t('store.statusQueuedOffline'));
        return true;
      } catch (e) {
        fail(e, t('store.postStatusFailed'));
        return false;
      }
    },
    /** Who sees my statuses: My contacts / My contacts except… / Only share with… (both lists kept). */
    async getStatusAudience(): Promise<StatusAudience | null> {
      try {
        const r = await api.request<StatusAudience>('/statuses/audience');
        return { audience: r.audience, except: r.except ?? [], only: r.only ?? [] };
      } catch (e) {
        quiet(e, t('store.loadStatusPrivacyFailed'));
        return null;
      }
    },
    async setStatusAudience(next: { audience: StatusAudience['audience']; except?: UserId[]; only?: UserId[] }): Promise<StatusAudience | null> {
      try {
        const r = await api.request<StatusAudience>('/statuses/audience', { method: 'PUT', body: next });
        return { audience: r.audience, except: r.except ?? [], only: r.only ?? [] };
      } catch (e) {
        fail(e, t('store.saveStatusPrivacyFailed'));
        return null;
      }
    },
    /** My close friends (who sees statuses posted to "Close friends"). */
    async getCloseFriends(): Promise<UserId[] | null> {
      try {
        return (await api.request<{ userIds: UserId[] }>('/statuses/close-friends')).userIds;
      } catch (e) {
        quiet(e, t('store.loadCloseFriendsFailed'));
        return null;
      }
    },
    async setCloseFriends(userIds: UserId[]): Promise<UserId[] | null> {
      try {
        return (await api.request<{ userIds: UserId[] }>('/statuses/close-friends', { method: 'PUT', body: { userIds } })).userIds;
      } catch (e) {
        fail(e, t('store.saveCloseFriendsFailed'));
        return null;
      }
    },
    /** True when it's deleted (or queued offline); refused → it's shown again. */
    async deleteStatus(id: string): Promise<boolean> {
      dispatch({ type: 'REMOVE_MY_STATUS', id });
      try {
        await perform({ kind: 'deleteStatus', id });
        return true;
      } catch (e) {
        fail(e, t('store.deleteStatusFailed'));
        reloadStatusesSoon();
        return false;
      }
    },
    async loadViewers(id: string) {
      try {
        const r = await api.request<{ viewers: StatusViewerDTO[] }>(`/statuses/${id}/viewers`);
        registerPeople(r.viewers.map((v) => toPerson(v.user)));
        dispatch({ type: 'SET_MY_VIEWERS', statusId: id, viewers: toViewers(r.viewers, now()) });
      } catch {
        /* keep what we have */
      }
    },

    /** Offline: kept on this phone and sent on the next connect; refused → the server's copy is shown again. */
    saveProfile: async (name: string, about: string): Promise<'done' | 'queued' | 'failed'> => {
      try {
        return await perform({ kind: 'profile', name, about });
      } catch (e) {
        fail(e, t('store.updateProfileFailed'));
        void reloadMe();
        return 'failed';
      }
    },
    /** About only (the "Select About" list): true when saved (or queued offline) */
    saveAbout: async (about: string): Promise<boolean> => {
      try {
        await perform({ kind: 'profile', about });
        return true;
      } catch (e) {
        fail(e, t('store.updateAboutFailed'));
        return false;
      }
    },
    /** Profile photo: upload the (already cropped + compressed) JPEG, then point my profile at it. Throws on failure. */
    async setAvatar(localUri: string): Promise<string> {
      const up = await uploadFile(localUri, 'image/jpeg', 'avatar');
      await api.request('/users/me', { method: 'PATCH', body: { avatarUrl: up.url } });
      registerPeople([{ id: 'me', avatarUrl: up.url }]);
      dispatch({ type: 'SET_AVATAR', url: up.url });
      return up.url;
    },
    /** Group icon: upload my (square, compressed) photo, then point the group at it. Throws on failure. */
    /** a community photo: uploaded like a group icon, set by the caller */
    async uploadPhoto(localUri: string): Promise<string> {
      return (await uploadFile(localUri, 'image/jpeg', 'avatar')).url;
    },
    async setGroupIcon(chatId: string, localUri: string): Promise<string> {
      const up = await uploadFile(localUri, 'image/jpeg', 'avatar');
      await api.request(`/groups/${chatId}`, { method: 'PATCH', body: { avatarUrl: up.url } });
      registerPeople([{ id: chatId, avatarUrl: up.url }]);
      return up.url;
    },
    async removeAvatar(): Promise<boolean> {
      try {
        await api.request('/users/me', { method: 'PATCH', body: { avatarUrl: null } });
        registerPeople([{ id: 'me', avatarUrl: null }]);
        dispatch({ type: 'SET_AVATAR', url: null });
        return true;
      } catch (e) {
        fail(e, t('store.removePhotoFailed'));
        return false;
      }
    },
    /** My past About texts, newest first (server copy — survives reinstalls). */
    aboutHistory: async (): Promise<{ id: string; text: string; usedAt: string }[]> =>
      (await api.request<{ items: { id: string; text: string; usedAt: string }[] }>('/users/me/about-history')).items,
    deleteAbout: (id: string) => api.request(`/users/me/about-history/${id}`, { method: 'DELETE' }),
    clearAbouts: () => api.request('/users/me/about-history', { method: 'DELETE' }),
    /** Retry a media message whose upload failed (the phone still has the file). */
    retry(m: Message) {
      dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { failed: undefined } });
      // offline: it stays queued (↑ on the photo) and goes out by itself on reconnect
      if (!getSocket()?.connected) toast(t('store.waitingForNetwork'));
      void sendOne({ ...m, failed: undefined });
    },
    /** Account settings. Offline: queued and sent on the next connect; refused → rolled back to the server's values. */
    saveSettings: async (patch: SettingsPatch): Promise<'done' | 'queued' | 'failed'> => {
      try {
        return await perform({ kind: 'settings', patch });
      } catch (e) {
        fail(e, t('store.saveSettingFailed'));
        void reloadMe();
        return 'failed';
      }
    },
  };
}

export type LiveSync = ReturnType<typeof createLiveSync>;
export type { Chat };
