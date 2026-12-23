/** Live mode: keeps the store in sync with the PingUp API. */
import type { Dispatch } from 'react';
import type { Socket } from 'socket.io-client';
import { OFFLINE_MESSAGE } from '@/lib/connectivity';
import { ApiError, type ApiClient } from '@/services/api/client';
import { clearLivePeople, getPerson, registerPeople, setPresence } from '@/data/people';
import type { CallLog, Chat, ChatId, Message, MessageId, UserId } from '@/data/types';
import {
  asMe, fromGroupInfo, statusTime, toChat as toChatBase, toGroupAvatar, toMessage, toPerson, toPoll, toStatusFeed, toViewers, freshFeed,
  type ChatDTO, type GroupInfoDTO, type MessageDTO, type PublicUserDTO, type StatusDTO, type StatusFeedDTO, type StatusViewerDTO,
} from '@/services/api/mappers';
import type { SocketManager } from '@/services/socket/manager';
import { initialState, type Action, type AppState } from './reducer';
import type { Logger } from '@/lib/logger';
import { muteSecondsLeft, parseMutedUntil } from '@/lib/muteUntil';
import { nextVote } from '@/lib/polls';
import { addOp, blockedOverlay, chatOverlay, deletedStatuses, meOverlay, mutedOverlay, parseOps, type ChatActionName, type PendingOp, type SettingsPatch } from './pendingOps';
import type { MediaStore } from '@/lib/storage/mediaStore';
import { createSecureMessaging, type SecureCtxIncoming, type SecureDeps } from './secure';
import { secondsToDefault } from '@/lib/disappearing';
import { autoDownloadAllowed, recordUsage } from '@/lib/dataSettingsCore';
import { silenceIncoming, wasSilenced } from '@/lib/callSilenceCore';

/** A chat-list row, plus when its mute ends (the server sends `mutedUntil`; "Always" = null). */
function toChat(c: ChatDTO, myId: string, now: number): Chat {
  const chat = toChatBase(c, myId, now);
  const until = parseMutedUntil((c as ChatDTO & { mutedUntil?: string | null }).mutedUntil, !!c.muted);
  return { ...chat, mutedUntil: until };
}

/** A song picked for a status (a file on this phone) and the part of it that plays. */
export interface StatusMusicPick { uri: string; mimeType: string; title: string; artist?: string; startSec: number; durationSec: number }

/** My status privacy (account setting): which audience, and both people lists. */
export interface StatusAudience { audience: 'contacts' | 'except' | 'only'; except: UserId[]; only: UserId[] }

/** A status to post: text or photo, plus who sees it and who's mentioned (@). */
export type StatusPost = (
  | { kind: 'text'; text: string; background: string; font?: string; music?: StatusMusicPick }
  | { kind: 'image'; uri: string; mimeType: string; caption?: string; music?: StatusMusicPick }
  | { kind: 'video'; uri: string; mimeType: string; caption?: string; durationSec?: number; music?: StatusMusicPick; /** stickers / text / drawing: a see-through PNG */ overlayUri?: string }
  | { kind: 'voice'; uri: string; mimeType: string; background: string; durationSec: number }
) & {
  audience?: 'contacts' | 'close_friends';
  mentions?: UserId[];
  /** viewers may share it (forward it, or add it to their own status) */
  allowShare?: boolean;
};

/** POST /users/lookup-number → which PingUp user (if any) has this number. */
export interface NumberLookup { number: string; self: boolean; userId: UserId | null }

/** WebRTC ICE server (STUN / TURN) as the server sends it */
/** WhatsApp "Group permissions" (true = only admins) */
export interface GroupPermissions { adminOnlyAdd?: boolean; adminOnlyInvite?: boolean; approvalRequired?: boolean; adminOnlyMessages?: boolean; adminOnlyEdit?: boolean }
export interface NewGroupOptions { disappearingSeconds?: number; permissions?: GroupPermissions }
export type GroupPatch = { title?: string; description?: string; avatarUrl?: string | null } & GroupPermissions;
export interface GroupInvitePreview { chatId: string | null; title: string; description: string | null; avatarUrl: string | null; memberCount: number; approvalRequired: boolean; alreadyMember: boolean; requested: boolean }

export interface IceServer { urls: string | string[]; username?: string; credential?: string }
/** "Add participant": a live 1-to-1 call became a group call room (same id); I send offers to `peers` */
export interface CallMove {
  callId: string;
  room: { roomId: string; media: 'voice' | 'video'; hostId: string; chatId: string | null; linkCode: string | null; joined: string[]; ringing: string[]; knocking: string[]; peers: string[] };
}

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
  sockets: Pick<SocketManager, 'connect' | 'get' | 'emitWithAck' | 'onLifecycle'>;
  dispatch: Dispatch<Action>;
  getState: () => AppState;
  /** Read a picked / recorded file. Default: fetch(file://…).blob() (React Native). Tests inject Node Blobs. */
  readFile?: (uri: string) => Promise<Blob>;
  toast: (text: string) => void;
  /** in-app banner (someone reacted to my status, missed call, …) */
  notify?: (b: { personId: string; title: string; body: string; href?: string }) => void;
  /** the phone's PingUp/ folder: keep a copy of what I send, download what I receive */
  media?: Pick<MediaStore, 'saveSent' | 'linkSent' | 'ensureReceived' | 'removeForMessage' | 'localUri'> & Partial<Pick<MediaStore, 'removeForMessages'>>;
  /** diagnostics log (never message text, tokens or numbers) */
  log?: Pick<Logger, 'warn' | 'error' | 'event'>;
  /** End-to-end encryption (the app always passes this): messages are encrypted on the phone, the server only
   *  relays ciphertext, history lives in the phone's database. */
  secure?: SecureDeps;
  /** signed in and the profile is loaded (the app loads contacts, checks backups then) / signed out */
  onSignedIn?: (myId: string) => void;
  /** a new received photo / video is on this phone (gallery copy, per Settings › Chats) */
  onMediaReceived?: (m: Message, fileUri: string) => void;
  onSignedOut?: () => void;
  /** a new message / a reaction to my message (end-to-end path) */
  onIncoming?: SecureCtxIncoming;
  /** where the offline action queue is kept, per account (the app: SQLite prefs). Default: memory only. */
  pendingStore?: { load: (userId: string) => Promise<string | null | undefined>; save: (userId: string, json: string) => Promise<void> };
}

/** people in call-event replies (host + guests), so avatars and names resolve */
function extractPeople(r: unknown): PublicUserDTO[] {
  const evs = (Array.isArray((r as { events?: unknown[] })?.events) ? (r as { events: unknown[] }).events : [r]) as { host?: PublicUserDTO | null; guests?: { user: PublicUserDTO | null }[] }[];
  return evs.flatMap((e) => [e?.host, ...(e?.guests ?? []).map((g) => g.user)]).filter((p): p is PublicUserDTO => !!p?.id);
}

export function createLiveSync({ api, sockets, dispatch, getState, toast, readFile, notify, media: store, log, secure, onSignedIn, onSignedOut, onMediaReceived, onIncoming, pendingStore }: LiveDeps) {
  const getSocket = sockets.get;
  const emitWithAck = sockets.emitWithAck;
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
  const fail = (e: unknown, fallback = 'Something went wrong — try again') => {
    log?.warn('api_failure', e instanceof ApiError ? { status: e.status, errorCode: e.code } : { err: e });
    if (e instanceof ApiError && e.isNetwork) toast(OFFLINE_MESSAGE);
    else toast(e instanceof ApiError ? e.message : fallback);
  };
  /** background refresh when a screen opens: offline is normal (cached data shows), so stay quiet */
  const quiet = (e: unknown, fallback: string) => {
    if (e instanceof ApiError && e.isNetwork) return log?.event('refresh_offline', {});
    fail(e, fallback);
  };
  const chatOf = (id: ChatId) => getState().chats.find((c) => c.id === id);

  /* ------------------------------ offline action queue ------------------------------ */
  /** what I did while the server couldn't be reached (see pendingOps.ts), oldest first */
  let ops: PendingOp[] = [];
  let opsOwner: string | undefined;
  let opsLoaded: Promise<void> = Promise.resolve();
  /** the op being sent right now (never folded away under the sender) */
  let opBusy: PendingOp | undefined;
  let opsFlushing: Promise<void> | undefined;
  const connected = () => !!getSocket()?.connected;
  /** worth trying again later (no network, server busy / down) — anything else the server refused for good */
  const retryable = (e: unknown) => e instanceof ApiError && (e.isNetwork || e.status >= 500 || e.status === 429 || e.status === 408);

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
        dispatch({ type: 'MERGE_CHATS', chats: r.chats.map((c) => toChat(c, me(), now())) });
        return;
      }
      case 'deleteChat':
        await api.request(`/chats/${op.chatId}`, { method: 'DELETE' }).catch((e) => { if (!(e instanceof ApiError && e.status === 404)) throw e; });
        return;
      case 'exitGroup': {
        const c = await api.request<ChatDTO>(`/groups/${op.chatId}/exit`, { body: {} });
        dispatch({ type: 'MERGE_CHATS', chats: [toChat(c, me(), now())] });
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
      case 'postStatus':
        await doPostStatus(op.input as StatusPost);
        return;
    }
  }

  /** The server refused a change for good: say why and show its real state again (rollback). */
  function undoFailed(op: PendingOp, e: unknown) {
    fail(e, op.kind === 'postStatus' ? 'Couldn’t post your status' : undefined);
    if (op.kind === 'chat' || op.kind === 'deleteChat' || op.kind === 'exitGroup') reloadChatsSoon();
    else if (op.kind === 'block') void reloadBlocked();
    else if (op.kind === 'settings' || op.kind === 'profile') void reloadMe();
    else if (op.kind === 'statusMute' || op.kind === 'deleteStatus') reloadStatusesSoon();
  }

  /** Replay the queue in order while connected; a network failure stops it until the next connect. */
  function flushOps(): Promise<void> {
    opsFlushing ??= (async () => {
      await opsReady();
      while (ops.length && connected()) {
        const op = ops[0];
        opBusy = op;
        try {
          await runOp(op);
        } catch (e) {
          if (retryable(e)) break;
          log?.warn('pending_op_dropped', { kind: op.kind, ...(e instanceof ApiError ? { status: e.status, errorCode: e.code } : {}) });
          undoFailed(op, e);
        } finally {
          opBusy = undefined;
        }
        ops = ops.filter((o) => o !== op);
        saveOps();
      }
    })().finally(() => { opsFlushing = undefined; });
    return opsFlushing;
  }

  /** Send a change now, or — offline, or while older changes are still waiting (order matters) — queue it for the
   *  next connect. Throws only when the server refused it for good. */
  async function perform(op: PendingOp): Promise<'done' | 'queued'> {
    await opsReady();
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
      if (!retryable(e)) throw e;
      ops = addOp(ops, op, opBusy);
      saveOps();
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
  async function loadGroupInfo(chatId: ChatId): Promise<UserId[]> {
    const g = await api.request<GroupInfoDTO>(`/groups/${chatId}`);
    const info = fromGroupInfo(g, me());
    registerPeople([...info.people, ...info.requestPeople]);
    dispatch({
      type: 'UPDATE_CHAT', chatId,
      patch: {
        memberIds: info.memberIds, adminIds: info.adminIds, createdBy: info.createdBy, inviteLink: info.inviteLink, createdOn: info.createdOn,
        description: g.description ?? undefined, adminOnlyMessages: !!g.adminOnlyMessages,
        adminOnlyEdit: !!g.adminOnlyEdit, adminOnlyAdd: !!g.adminOnlyAdd, adminOnlyInvite: g.adminOnlyInvite !== false, approvalRequired: !!g.approvalRequired,
        named: g.named !== false, disappearingSeconds: g.disappearingSeconds ?? 0, memberTags: info.memberTags, joinRequests: info.joinRequests,
        createdAtMs: info.createdAtMs, ...(info.autoTitle ? { title: info.autoTitle } : { title: g.title }),
      },
    });
    // someone left / was removed → my next group message uses a fresh sender key they never get
    if (sec?.e2ee) await sec.e2ee.membersChanged(chatId, info.memberIds.filter((m) => m !== 'me')).catch(() => {});
    return info.memberIds;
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
  const snapshot = (kind: 'me' | 'chats' | 'calls' | 'statuses', value: unknown) => {
    if (sec) void sec.saveSnapshot(kind, value).catch((e) => log?.warn('snapshot_save_failed', { kind, errorCode: (e as Error).message }));
  };

  async function loadChats() {
    const { chats } = await api.request<{ chats: ChatDTO[] }>('/chats');
    fresh.chats = true;
    snapshot('chats', chats);
    await applyChats(chats);
  }
  async function applyChats(chats: ChatDTO[]) {
    registerChats(chats);
    dispatch({ type: 'HYDRATE_CHATS', chats: chats.map((c) => toChat(c, me(), now())) });
    // E2EE: previews, unread counts and lock labels come from this phone's database
    if (sec) await sec.overlayChats().catch((e) => log?.warn('e2ee_overlay_failed', { errorCode: (e as Error).message }));
    // what I changed offline and the server hasn't got yet (pins, mutes, deletes, left groups …) stays
    for (const a of chatOverlay(ops)) dispatch(a as Action);
    // group members (names for "~ Priya" in bubbles, group info screen) — in the background
    for (const c of chats) if (c.type === 'group') loadGroupInfo(c.id).catch(() => {});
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
    if (sec) return sec.loadOlder(chatId).catch((e) => quiet(e, 'Couldn’t load earlier messages'));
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
      fail(e, 'Couldn’t load earlier messages');
    }
  }

  /** Offline catch-up after a reconnect. */
  async function catchUp() {
    if (sec || !lastSync) return; // E2EE: the relay queue is drained on connect instead
    const r = await api.request<{ messages: MessageDTO[]; serverTime: string }>('/sync', { query: { since: lastSync } });
    for (const m of r.messages) if (!isCancelled(m)) dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(m), now: now() });
    lastSync = r.serverTime;
    const theirs = r.messages.filter((m) => m.senderId && m.senderId !== me() && !m.deleted).map((m) => m.id);
    if (theirs.length) getSocket()?.emit('message:delivered', { messageIds: theirs.slice(-500) });
  }

  /* ------------------------------ calls ------------------------------ */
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
  /** the server's ICE servers until they need refreshing (per-user TURN passwords expire) */
  let iceCache: { servers: IceServer[]; until: number } | undefined;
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
  /** the call became a group call room: move the media into it first, then the 1-to-1 call ends here */
  const moveToRoom = (callId: string, room: CallMove['room']) => {
    for (const l of moveListeners) l({ callId, room });
    dispatch({ type: 'END_CALL', callId });
    reloadCallsSoon();
  };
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
  const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4' };
  /** Upload a file straight to storage with a one-time ticket from the API (R2 / Cloudinary / the dev server's
   *  local store). Returns the public URL to put in the message or status. */
  async function uploadFile(
    localUri: string,
    mimeType: string,
    purpose: 'message' | 'status' | 'avatar',
    opts: { onProgress?: (p: number) => void; signal?: AbortSignal } = {},
  ): Promise<{ url: string; key: string; size: number }> {
    const blob = readFile ? await readFile(localUri) : await (await fetch(localUri)).blob();
    if (opts.signal?.aborted) throw new ApiError(0, 'cancelled', 'Upload cancelled');
    const t = await api.request<UploadTicket>('/media/upload-url', { body: { purpose, mimeType, size: blob.size } });
    // a stalled upload (Wi-Fi ↔ mobile data switch) must fail, not hang: then the message shows Retry.
    // Allow ≥25 KB/s plus a minute, at most 30 minutes.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(60_000 + (blob.size / 25_000) * 1000, 30 * 60_000));
    const onCancel = () => ctrl.abort();
    opts.signal?.addEventListener('abort', onCancel);
    let ok: boolean;
    let status: number;
    try {
      let method: 'PUT' | 'POST';
      let headers: Record<string, string> = {};
      let body: Blob | FormData;
      if (t.method === 'PUT') {
        // the runtime sets Content-Length from the body (it's part of an R2 signature, so it must match)
        method = 'PUT';
        headers = Object.fromEntries(Object.entries(t.headers).filter(([k]) => k.toLowerCase() !== 'content-length'));
        body = blob;
      } else {
        method = 'POST';
        const form = new FormData();
        for (const [k, v] of Object.entries(t.fields ?? {})) form.append(k, v);
        const name = `upload.${EXT[mimeType] ?? 'bin'}`;
        // React Native uploads a file part from its uri; Node (tests) from the Blob
        form.append('file', readFile ? blob : ({ uri: localUri, name, type: mimeType } as unknown as Blob), name);
        body = form;
      }
      // on the phone XMLHttpRequest reports upload progress (the ring on the bubble); tests use fetch
      if (!readFile && typeof XMLHttpRequest !== 'undefined') {
        ({ ok, status } = await xhrUpload(method, t.uploadUrl, headers, body, ctrl.signal, opts.onProgress));
      } else {
        const res = await fetch(t.uploadUrl, { method, headers, body, signal: ctrl.signal });
        ({ ok, status } = res);
        opts.onProgress?.(1);
      }
    } catch {
      if (opts.signal?.aborted) throw new ApiError(0, 'cancelled', 'Upload cancelled');
      throw new ApiError(0, 'network', 'Upload interrupted — tap Retry when you’re back online');
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onCancel);
    }
    if (!ok) throw new ApiError(status, 'upload_failed', 'Couldn’t upload the file — try again');
    recordUsage(purpose === 'status' ? 'status' : 'media', blob.size, 0);
    return { url: t.publicUrl, key: t.key, size: blob.size };
  }

  /** XMLHttpRequest upload with progress + abort (fetch can't report upload progress). */
  function xhrUpload(method: string, url: string, headers: Record<string, string>, body: Blob | FormData, signal: AbortSignal, onProgress?: (p: number) => void) {
    return new Promise<{ ok: boolean; status: number }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, url);
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total); };
      xhr.onload = () => resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status });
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
  const lastReadAt = new Map<ChatId, number>();
  const sec = secure
    ? createSecureMessaging(secure, {
        api, dispatch, getState, me, getSocket, emitWithAck: (e, p) => emitWithAck(e, p), toast, log, store,
        uploadFile: (uri, mime, purpose, opts) => uploadFile(uri, mime, purpose, opts), reloadChatsSoon, loadGroupInfo, onMediaReceived, onIncoming,
      })
    : undefined;

  /* ------------------------------ outbox ------------------------------ */
  async function sendOne(m: Message) {
    if (sec) return sec.send(m);
    const clientId = m.clientId ?? m.id;
    if (cancelled.has(clientId) || sending.has(clientId) || !getSocket()?.connected) return;
    sending.add(clientId);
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
        text: m.kind === 'image' || m.kind === 'video' || m.kind === 'document' ? m.caption || undefined : m.kind === 'voice' ? undefined : m.text,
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
      else if (ack.error.code !== 'rate_limited') {
        // the server refused it for good (blocked, not a member, admins only …): drop the bubble, say why
        dispatch({ type: 'DELETE', chatId: m.chatId, id: m.id, forEveryone: false });
        toast(ack.error.message);
      }
    } catch (e) {
      // offline or timed out: stays queued (🕓) and goes out on the next reconnect.
      // An upload the server refused for good (type / size): drop it and say why.
      if (e instanceof ApiError && !e.isNetwork && e.status >= 400 && e.status < 500 && e.status !== 429) {
        dispatch({ type: 'DELETE', chatId: m.chatId, id: m.id, forEveryone: false });
        toast(e.message);
      }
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

  /* ------------------------------ socket ------------------------------ */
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
      dispatch({ type: 'SET_ONLINE', online: true });
      void (async () => {
        await boot();
        // changes made offline reach the server before anything is reloaded over them
        await flushOps().catch(() => {});
        try {
          await loadChats();
          await catchUp();
          if (sec) await sec.onConnect().catch((e) => log?.warn('e2ee_connect_failed', { errorCode: (e as Error).message }));
          void loadStatuses().catch(() => {});
          void loadCalls().catch(() => {});
        } catch {
          /* next reconnect retries */
        }
        if (!lastSync) lastSync = new Date().toISOString();
        await flushCancels(); // before resending anything
        flushOutbox();
        void flushAcks();
      })();
    };
    listen('connect', onConnect);
    if (socket.connected) onConnect();
    listen('disconnect', (reason: string) => {
      log?.event('socket_disconnect', { reason });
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
      dispatch({ type: 'MERGE_CHATS', chats: p.chats.map((c) => toChat(c, me(), now())) });
    });
    listen('chat:deleted', (p: { chatId: string }) => dispatch({ type: 'DELETE_CHATS', ids: [p.chatId] }));
    listen('chat:cleared', (p: { chatId: string }) => {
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
    listen('call:incoming', (p: { callId: string; chatId: string; media: 'voice' | 'video'; from: PublicUserDTO; dt?: string }) => {
      registerPeople([toPerson(p.from)]);
      if (getState().blocked.includes(p.from.id)) return void emitWithAck('call:decline', { callId: p.callId }).catch(() => {});
      // tell the caller it's ringing here (their screen switches from "Calling…" to "Ringing…")
      void emitWithAck('call:ringing', { callId: p.callId }).catch(() => {});
      // Settings › Privacy › Calls › Silence unknown callers: no ring, no call screen — a quiet notice, and
      // Calls shows it as a silenced call once it's missed
      if (silenceIncoming(getState().settings.silenceUnknown, p.callId, p.from.id)) {
        notify?.({ personId: p.from.id, title: getPersonName(p.from.id), body: `Silenced ${p.media} call · not in your contacts`, href: '/calls' });
        return;
      }
      dispatch({ type: 'SET_INCOMING_CALL', call: { callId: p.callId, personId: p.from.id, chatId: p.chatId, media: p.media, dt: p.dt } });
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
      if (c?.callId === p.callId) toast(`${getPersonName(c.personId)} declined the call`);
      dispatch({ type: 'END_CALL', callId: p.callId });
      reloadCallsSoon();
    });
    listen('call:ended', (p: { callId: string; reason: string; durationSec: number }) => {
      const c = getState().activeCall;
      if (p.reason !== 'hangup' && p.reason !== 'cancelled') log?.event('call_ended', { reason: p.reason });
      if (c?.callId === p.callId) {
        toast(p.reason === 'no_answer' ? 'No answer' : p.reason === 'connection_lost' ? 'Call dropped · connection lost' : p.durationSec ? `Call ended · ${fmtDur(p.durationSec)}` : 'Call ended');
      }
      dispatch({ type: 'END_CALL', callId: p.callId });
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId: p.callId });
      reloadCallsSoon();
    });
    /* screen share + consented recording: both sides always see the state */
    listen('call:screen-share-start', (p: { callId: string }) => dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { screenShare: 'peer' } }));
    listen('call:screen-share-stop', (p: { callId: string }) => {
      if (getState().activeCall?.screenShare === 'peer') dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { screenShare: undefined } });
    });
    listen('call:recording-started', (p: { callId: string; mode: 'manual' | 'auto' }) =>
      dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { recording: { by: 'peer', mode: p.mode, startedAt: now() }, recordingEnded: undefined } }));
    listen('call:recording-stopped', (p: { callId: string; reason: 'stopped' | 'declined' }) => {
      const c = getState().activeCall;
      if (c?.callId !== p.callId) return;
      if (c.recording?.by === 'me' && p.reason === 'declined') toast('They declined recording — it was stopped and deleted');
      dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { recording: undefined, recordingEnded: p.reason } });
    });
    listen('call:media-state', (p: { callId: string; video: boolean }) => dispatch({ type: 'PATCH_CALL', callId: p.callId, patch: { peerVideoPaused: !p.video } }));
    // the other person added people: this call is a group call now — move into its room (no ring)
    listen('call:to-group', (p: { callId: string; from: string; room: CallMove['room']; people?: PublicUserDTO[] }) => {
      if (p.people?.length) registerPeople(p.people.map(toPerson));
      if (getState().activeCall?.callId !== p.callId) return;
      toast(`${getPersonName(p.from)} added people · it’s a group call now`);
      moveToRoom(p.callId, p.room);
    });
    listen('call:missed', (p: { callId: string; from: string; media: 'voice' | 'video'; reason?: string }) => {
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId: p.callId });
      // a silenced call already showed its quiet notice
      if (!wasSilenced(p.callId)) notify?.({ personId: p.from, title: getPersonName(p.from), body: `Missed ${p.media} call`, href: '/calls' });
      reloadCallsSoon();
    });
    for (const ev of ['gcall:incoming', 'gcall:state', 'gcall:joined', 'gcall:left', 'gcall:declined', 'gcall:ended', 'gcall:signal', 'gcall:media', 'gcall:knock', 'gcall:admitted', 'call-event:changed']) {
      listen(ev, (p: Record<string, unknown>) => {
        const people = [p.from, p.user, ...((p.participants as unknown[] | undefined) ?? []), ...((p.people as unknown[] | undefined) ?? [])].filter(Boolean) as PublicUserDTO[];
        if (people.length) registerPeople(people.map(toPerson));
        if (ev === 'gcall:incoming' && getState().blocked.includes((p.from as PublicUserDTO | undefined)?.id ?? '')) {
          void emitWithAck('gcall:decline', { roomId: p.roomId }).catch(() => {});
          return;
        }
        // Silence unknown callers: someone not in my contacts adding me to a call (not a group chat's call)
        const caller = (p.from as PublicUserDTO | undefined)?.id;
        if (ev === 'gcall:incoming' && !p.chatId && caller && silenceIncoming(getState().settings.silenceUnknown, p.roomId as string, caller)) {
          notify?.({ personId: caller, title: getPersonName(caller), body: `Silenced group ${p.media as string} call · not in your contacts`, href: '/calls' });
          return;
        }
        if (ev === 'gcall:ended' || ev === 'gcall:declined' || ev === 'gcall:left') reloadCallsSoon();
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
    listen('status:viewed', reloadStatusesSoon);
    listen('status:reaction', (p: { statusId: string; userId: string; name?: string; emoji: string | null; at: string }) => {
      if (p.emoji) {
        dispatch({ type: 'INCOMING_STATUS_REACTION', personId: p.userId, emoji: p.emoji, time: statusTime(Date.parse(p.at), now()) });
        notify?.({ personId: p.userId, title: p.name ?? 'PingUp', body: `Reacted ${p.emoji} to your status`, href: '/my-status' });
      }
      reloadStatusesSoon();
    });
  }

  /* ------------------------------ lifecycle ------------------------------ */
  /** Profile, settings and blocked list — once per session (retried on the next connect if it failed). */
  async function boot() {
    if (booted) return;
    myId = myId ?? (await api.currentUserId());
    try {
      const meDto = await api.request<MeDTO>('/users/me');
      myId = meDto.id;
      await opsReady();
      // E2EE: open this account's keys + message database (and bring back the offline queue)
      if (sec) await sec.start(meDto.id);
      fresh.me = true;
      snapshot('me', meDto);
      applyMe(meDto);
      const blocked = await api.request<{ users: PublicUserDTO[] }>('/users/me/blocked');
      registerPeople(blocked.users.map(toPerson));
      dispatch({ type: 'SET_BLOCKED', ids: blockedOverlay(blocked.users.map((u) => u.id), ops) });
      booted = true;
      onSignedIn?.(meDto.id);
    } catch (e) {
      if (!(e instanceof ApiError && (e.status === 401 || e.isNetwork))) fail(e, 'Couldn’t load your profile');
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
    warming ??= (async () => {
      if (!sec) return;
      const id = await api.currentUserId().catch(() => undefined);
      if (!id || booted) return;
      myId ??= id;
      await opsReady(); // what I changed offline is laid over the cached lists below
      await sec.start(id); // keys + message db + queued messages (🕓) — all on this phone
      const [meDto, chats, calls, feed] = await Promise.all([
        sec.loadSnapshot<MeDTO>('me'),
        sec.loadSnapshot<ChatDTO[]>('chats'),
        sec.loadSnapshot<CallDTO[]>('calls'),
        sec.loadSnapshot<StatusFeedDTO>('statuses'),
      ]);
      if (myId !== id) return; // signed out / another account meanwhile
      if (meDto && !fresh.me && meDto.id === id) applyMe(meDto);
      if (chats && !fresh.chats) await applyChats(chats);
      if (calls && !fresh.calls) applyCalls(calls);
      if (feed && !fresh.statuses) applyStatuses(freshFeed(feed, now()));
      log?.event('warm_start', { count: chats?.length ?? 0 });
    })().catch((e) => {
      warming = undefined;
      log?.warn('warm_start_failed', { errorCode: (e as Error).message });
    });
    return warming;
  }

  async function refreshPerson(userId: string) {
    try {
      const u = await api.request<PublicUserDTO>(`/users/${userId}`);
      registerPeople([toPerson(u)]);
      dispatch({ type: 'PRESENCE', userId, online: !!u.online, lastSeenAt: u.lastSeenAt ? Date.parse(u.lastSeenAt) : undefined });
    } catch {
      /* next chat list load brings it */
    }
  }

  /** Logged out / session ended: forget everything from this account. */
  function stop() {
    sec?.stop();
    warming = undefined;
    ops = [];
    opsOwner = undefined;
    opsLoaded = Promise.resolve();
    opBusy = undefined;
    fresh.chats = fresh.calls = fresh.statuses = fresh.me = false;
    lastReadAt.clear();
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
      dispatch({ type: 'MERGE_CHATS', chats: [toChat(c, me(), now())] });
      chatId = c.id;
    }
    const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
    const preview = item.kind === 'text' ? (item.text ?? '').slice(0, 80) : item.caption || 'Photo';
    const m: Message = {
      id, clientId: id, chatId, senderId: 'me', kind: 'text', text, createdAt: now(), status: 'pending', local: true,
      replyTo: { id: `status-${statusId}`, senderId: st.personId, text: `Status · ${preview}`, kind: 'text' },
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
      dispatch({ type: 'MERGE_CHATS', chats: [toChat(c, me(), now())] });
      chatId = c.id;
    }
    const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
    const preview = st.kind === 'text' ? (st.text ?? '').slice(0, 80) : st.caption || (st.kind === 'image' ? 'Photo' : st.kind === 'voice' ? 'Voice' : 'Video');
    const m: Message = {
      id, clientId: id, chatId, senderId: 'me', kind: 'text', text: 'Mentioned you in my status', createdAt: now(), status: 'pending', local: true,
      replyTo: { id: `status-${st.id}`, senderId: 'me', text: `Status · ${preview}`, kind: 'text' },
    };
    dispatch({ type: 'ADD_MESSAGE', message: m });
    void sendOne(m);
  }

  /** Upload + post a status (throws; the queue retries it on a network failure). */
  async function doPostStatus(input: StatusPost) {
    const share = { audience: input.audience, mentions: input.mentions?.length ? input.mentions : undefined, allowShare: input.allowShare || undefined };
    let posted: StatusDTO;
    const pick = input.kind !== 'voice' ? input.music : undefined;
    let music: object | undefined;
    if (pick) {
      const song = await uploadFile(pick.uri, pick.mimeType, 'status');
      music = { url: song.url, key: song.key, mimeType: pick.mimeType, size: song.size, title: pick.title, artist: pick.artist || undefined, startSec: Math.round(pick.startSec * 10) / 10, durationSec: Math.round(pick.durationSec * 10) / 10 };
    }
    if (input.kind === 'text') {
      posted = await api.request<StatusDTO>('/statuses', { body: { kind: 'text', text: input.text, background: input.background, font: input.font, music, ...share } });
    } else {
      const up = await uploadFile(input.uri, input.mimeType, 'status');
      const durationSec = input.kind === 'image' ? undefined : input.durationSec ? Math.round(input.durationSec * 10) / 10 : undefined;
      const media = { url: up.url, key: up.key, mimeType: input.mimeType, size: up.size, durationSec };
      let overlay: object | undefined;
      if (input.kind === 'video' && input.overlayUri) {
        const layer = await uploadFile(input.overlayUri, 'image/png', 'status');
        overlay = { url: layer.url, key: layer.key, mimeType: 'image/png', size: layer.size };
      }
      posted = await api.request<StatusDTO>('/statuses', {
        body: input.kind === 'voice'
          ? { kind: 'voice', background: input.background, media, ...share }
          : { kind: input.kind, caption: input.caption || undefined, media, music, overlay, ...share },
      });
    }
    // tell each mentioned person in our chat (sent — and end-to-end encrypted — by this phone)
    for (const userId of input.mentions ?? []) await mentionMessage(posted, userId).catch(() => undefined);
    // it's posted: a failed refresh must not make the queue post it twice
    await loadStatuses().catch(() => reloadStatusesSoon());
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
    reloadChats: () => loadChats(),
    loadMessages: (chatId: ChatId) => loadMessages(chatId).catch((e) => quiet(e, 'Couldn’t load messages')),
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
      if (sec) return sec.markRead(chatId, lastReadAt);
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
        dispatch({ type: 'MERGE_CHATS', chats: [toChat(c, me(), now())] });
        return c.id;
      } catch (e) {
        fail(e, 'Couldn’t open your notes');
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
          fail(e, 'Couldn’t forward');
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
        if (!sent) toast('These files are no longer available to forward');
        return sent > 0;
      }
    },
    ackDownloaded: (messageId: string) => (sec ? sec.ackDownloaded(messageId) : ackDownloaded(messageId)),
    /** E2EE: security codes + whole-history search on this phone (null without E2EE) */
    security: sec
      ? { safetyNumber: sec.safetyNumber, isVerified: sec.isVerified, setVerified: sec.setVerified, search: sec.search, browse: sec.browse, starred: sec.starred, setStarred: sec.setStarred }
      : null,
    async openDirect(userId: UserId): Promise<ChatId | null> {
      try {
        const c = await api.request<ChatDTO>('/chats/direct', { body: { userId } });
        registerChats([c]);
        dispatch({ type: 'MERGE_CHATS', chats: [toChat(c, me(), now())] });
        return c.id;
      } catch (e) {
        fail(e, 'Couldn’t open the chat');
        return null;
      }
    },

    /** New chat search: is this one typed number on PingUp? (rate-limited server-side; nothing stored) */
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
        dispatch({ type: 'MERGE_CHATS', chats: [toChat(r.chat, me(), now())] });
        if (r.skipped.length) toast(`${r.skipped.length} couldn’t be added`);
        // their Groups privacy doesn't let me add them: the server didn't add them, so say so
        if (r.needsInvite?.length) toast(`${r.needsInvite.length} can only be invited (their privacy settings) — share the group’s invite link with them`);
        void loadGroupInfo(r.chat.id).catch(() => {});
        return r.chat.id;
      } catch (e) {
        fail(e, 'Couldn’t create the group');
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

    async deleteChats(ids: ChatId[]) {
      for (const id of ids) {
        try {
          await perform({ kind: 'deleteChat', chatId: id });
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
    async setMemberTag(chatId: ChatId, tag: string) {
      await api.request(`/groups/${chatId}/tag`, { method: 'PUT', body: { tag } });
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
    loadCalls: () => loadCalls().catch((e) => quiet(e, 'Couldn’t load calls')),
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
        toast('You’re already on a call');
        return false;
      }
      if (group) {
        toast('Group calls aren’t available yet — you can call people one-to-one');
        return false;
      }
      try {
        const ack = await emitWithAck<{ callId: string; chatId: string }>('call:invite', { toUserId: personId, media });
        if (!ack.ok) {
          callErr(ack);
          if (ack.error.code === 'busy') reloadCallsSoon();
          return false;
        }
        dispatch({ type: 'SET_CALL', call: { personId, media, startedAt: now(), callId: ack.data.callId, phase: 'calling', outgoing: true } });
        return true;
      } catch {
        toast(OFFLINE_MESSAGE);
        return false;
      }
    },
    async acceptCall(callId: string): Promise<boolean> {
      const inc = getState().incomingCall;
      try {
        const ack = await emitWithAck('call:accept', { callId });
        dispatch({ type: 'CLEAR_INCOMING_CALL', callId });
        if (!ack.ok) {
          callErr(ack);
          return false;
        }
        if (inc?.callId === callId) dispatch({ type: 'SET_CALL', call: { personId: inc.personId, media: inc.media, startedAt: now(), callId, phase: 'connected' } });
        return true;
      } catch {
        // stop ringing here; if the call still rings when we're back online, the server rings this phone again
        dispatch({ type: 'CLEAR_INCOMING_CALL', callId });
        toast('Couldn’t answer — check your connection');
        return false;
      }
    },
    async declineCall(callId: string) {
      dispatch({ type: 'CLEAR_INCOMING_CALL', callId });
      await emitWithAck('call:decline', { callId }).catch(() => undefined);
      reloadCallsSoon();
    },
    async endCall() {
      const c = getState().activeCall;
      if (!c?.callId) return;
      dispatch({ type: 'END_CALL', callId: c.callId });
      await emitWithAck('call:end', { callId: c.callId }).catch(() => undefined);
      reloadCallsSoon();
    },
    /** Add participant: this 1-to-1 call becomes a group call (same call) and the people picked are rung. */
    async addPeopleToCall(userIds: UserId[]): Promise<boolean> {
      const c = getState().activeCall;
      if (!c?.callId) return false;
      const r = await emitWithAck<{ room: CallMove['room']; rung: string[]; people: PublicUserDTO[] }>('call:add-people', { callId: c.callId, userIds }).catch(() => null);
      if (!r?.ok) {
        toast(r && !r.ok ? r.error.message : OFFLINE_MESSAGE);
        return false;
      }
      registerPeople(r.data.people.map(toPerson));
      moveToRoom(c.callId, r.data.room);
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
      const r = await emitWithAck(active ? 'call:screen-share-start' : 'call:screen-share-stop', { callId: c.callId }).catch(() => null);
      if (!r?.ok) {
        log?.event('screen_share_failed', { errorCode: r ? r.error.code : 'offline' });
        if (r && !r.ok) toast(r.error.message);
        return false;
      }
      dispatch({ type: 'PATCH_CALL', callId: c.callId, patch: { screenShare: active ? 'me' : undefined } });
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
    async iceServers(): Promise<IceServer[]> {
      if (iceCache && Date.now() < iceCache.until) return iceCache.servers;
      try {
        const r = await api.request<{ iceServers: IceServer[]; ttlSeconds?: number }>('/calls/ice-servers');
        const ttl = r.ttlSeconds && r.ttlSeconds > 0 ? r.ttlSeconds : 3600;
        iceCache = { servers: r.iceServers, until: Date.now() + ttl * 1000 };
      } catch (e) {
        log?.warn('ice_servers_failed', e instanceof ApiError ? { status: e.status } : {});
        return iceCache?.servers ?? []; // an older list beats none (STUN still works)
      }
      return iceCache.servers;
    },
    /** Group calls, call links and scheduled calls: socket requests + events (people in replies are remembered). */
    groupPort: {
      async emit<T = unknown>(event: string, data: Record<string, unknown>): Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string } }> {
        try {
          const r = await emitWithAck<T>(event, data);
          if (r.ok) {
            const d = r.data as Record<string, unknown> | undefined;
            const people = [...((d?.people as PublicUserDTO[] | undefined) ?? []), ...((d?.inCall as PublicUserDTO[] | undefined) ?? []), ...(d?.creator ? [d.creator as PublicUserDTO] : [])];
            if (people.length) registerPeople(people.map(toPerson));
          }
          if (event === 'gcall:start' || event === 'gcall:leave') reloadCallsSoon();
          return r as { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
        } catch {
          return { ok: false, error: { code: 'offline', message: OFFLINE_MESSAGE } };
        }
      },
      on(cb: (event: string, data: Record<string, unknown>) => void) {
        groupListeners.add(cb);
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
    loadStatuses: () => loadStatuses().catch((e) => quiet(e, 'Couldn’t load updates')),
    viewStatus: (statusId: string) => api.request(`/statuses/${statusId}/view`, { body: {} }).catch(() => {}),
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
        if (!ok) toast('Couldn’t send your reply');
        return ok;
      }
      try {
        const clientMessageId = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
        const r = await api.request<{ chatId: string; message: MessageDTO }>(`/statuses/${statusId}/reply`, { body: { text, clientMessageId } });
        if (!chatOf(r.chatId)) reloadChatsSoon();
        dispatch({ type: 'UPSERT_MESSAGE', message: mapMsg(r.message), now: now() });
        return true;
      } catch (e) {
        fail(e, 'Couldn’t send your reply');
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
    async postStatus(input: StatusPost): Promise<boolean> {
      try {
        if ((await perform({ kind: 'postStatus', input })) === 'queued' && !connected()) toast('You’re offline — your status will be posted when you’re back online');
        return true;
      } catch (e) {
        fail(e, 'Couldn’t post your status');
        return false;
      }
    },
    /** Who sees my statuses: My contacts / My contacts except… / Only share with… (both lists kept). */
    async getStatusAudience(): Promise<StatusAudience | null> {
      try {
        const r = await api.request<StatusAudience>('/statuses/audience');
        return { audience: r.audience, except: r.except ?? [], only: r.only ?? [] };
      } catch (e) {
        quiet(e, 'Couldn’t load your status privacy');
        return null;
      }
    },
    async setStatusAudience(next: { audience: StatusAudience['audience']; except?: UserId[]; only?: UserId[] }): Promise<StatusAudience | null> {
      try {
        const r = await api.request<StatusAudience>('/statuses/audience', { method: 'PUT', body: next });
        return { audience: r.audience, except: r.except ?? [], only: r.only ?? [] };
      } catch (e) {
        fail(e, 'Couldn’t save your status privacy');
        return null;
      }
    },
    /** My close friends (who sees statuses posted to "Close friends"). */
    async getCloseFriends(): Promise<UserId[] | null> {
      try {
        return (await api.request<{ userIds: UserId[] }>('/statuses/close-friends')).userIds;
      } catch (e) {
        quiet(e, 'Couldn’t load your close friends');
        return null;
      }
    },
    async setCloseFriends(userIds: UserId[]): Promise<UserId[] | null> {
      try {
        return (await api.request<{ userIds: UserId[] }>('/statuses/close-friends', { method: 'PUT', body: { userIds } })).userIds;
      } catch (e) {
        fail(e, 'Couldn’t save your close friends');
        return null;
      }
    },
    async deleteStatus(id: string) {
      dispatch({ type: 'REMOVE_MY_STATUS', id });
      try {
        await perform({ kind: 'deleteStatus', id });
      } catch (e) {
        fail(e);
        reloadStatusesSoon();
      }
    },
    async loadViewers(id: string) {
      try {
        const r = await api.request<{ viewers: StatusViewerDTO[] }>(`/statuses/${id}/viewers`);
        registerPeople(r.viewers.map((v) => toPerson(v.user)));
        dispatch({ type: 'SET_MY_VIEWERS', viewers: toViewers(r.viewers, now()) });
      } catch {
        /* keep what we have */
      }
    },

    /** Offline: kept on this phone and sent on the next connect; refused → the server's copy is shown again. */
    saveProfile: async (name: string, about: string): Promise<'done' | 'queued' | 'failed'> => {
      try {
        return await perform({ kind: 'profile', name, about });
      } catch (e) {
        fail(e, 'Couldn’t update your profile');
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
        fail(e, 'Couldn’t update your About');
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
        fail(e, 'Couldn’t remove your photo');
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
      if (!getSocket()?.connected) toast('Waiting for network — it will send when you’re back online');
      void sendOne({ ...m, failed: undefined });
    },
    /** Account settings. Offline: queued and sent on the next connect; refused → rolled back to the server's values. */
    saveSettings: async (patch: SettingsPatch): Promise<'done' | 'queued' | 'failed'> => {
      try {
        return await perform({ kind: 'settings', patch });
      } catch (e) {
        fail(e, 'Couldn’t save the setting');
        void reloadMe();
        return 'failed';
      }
    },
  };
}

export type LiveSync = ReturnType<typeof createLiveSync>;
export type { Chat };
