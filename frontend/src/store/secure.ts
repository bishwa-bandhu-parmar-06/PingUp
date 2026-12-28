/** End-to-end encrypted messaging for live mode. The server is an untrusted relay: it only ever sees opaque
 *  envelopes and deletes each one when this phone ACKs it. */
import type { Dispatch } from 'react';
import { getPerson, savedNameOf } from '@/data/people';
import { t } from '@/i18n/core';
import type { Chat, ChatId, Message, MessageId, UserId } from '@/data/types';
import type { E2ee, IdentityEvent } from '@/lib/e2ee/client';
import { decryptMedia, encryptMedia, MAX_ENCRYPTED_MEDIA_BYTES, MEDIA_SINGLE_BYTES, splitBlob } from '@/lib/e2ee/media';
import type { ContentKind, Payload, WireEnvelope } from '@/lib/e2ee/protocol';
import type { Logger } from '@/lib/logger';
import type { MediaStore } from '@/lib/storage/mediaStore';
import type { InboxItem, MessageDb, QueuedControl, SnapshotKind } from '@/lib/storage/messageDb';
import { ApiError, type ApiClient } from '@/services/api/client';
import { asMe } from '@/services/api/mappers';
import { tombstoned, withReaction, type Action, type AppState } from './reducer';
import { runSelfTicks } from './selfTicks';
import { transfers, withTimeout } from '@/lib/transfers';
import { linksIn } from '@/lib/chatMedia';
import { mentionsUser } from '@/lib/textFormat';
import { stampExpiry, ttlOf } from '@/lib/disappearing';
import { autoDownloadAllowed } from '@/lib/dataSettingsCore';
import { DELETE_FOR_EVERYONE_MS, EDIT_WINDOW_MS } from '@/lib/selection';
import { canModerate, roleOf } from '@/lib/groupRoles';
import { sendsReadReceipt, shownReceipt } from '@/lib/privacyCore';
import { nextVote } from '@/lib/polls';
import { applyKeep, mayUnkeep, withEdit } from '@/lib/messageExtras';
import { slowMode } from '@/lib/slowModeStore';
import { groupTick } from './ticks';
import { reminderHooks } from '@/lib/reminderHooks';
import { notifyLines } from '@/lib/notifyLineHooks';
import { previewText } from '@/lib/bg/noticeCore';
import { contactText, locationText } from '@/lib/shareCards';
import { isMessageRequest } from '@/lib/messageRequests';

/** Reading / saving / writing one file on the phone must finish within this. */
const STEP_TIMEOUT_MS = 60_000;
/** the most messages loaded at once to jump back to an old one */
const MAX_JUMP = 1_500;

/** clock drift / short queue allowance on the edit & delete windows */
export const CONTROL_SLACK_MS = 2 * 60_000;
/** slow mode checked on receipt: the server times it a moment before stamping the envelope */
const SLOW_SLACK_MS = 3_000;
/** a received message that still couldn't be applied after this long is given up */
const INBOX_KEEP_MS = 7 * 86_400_000;

export interface RelayMessageDTO { id: string; messageId: string; senderId: string; chatId: string; type: 'prekey' | 'msg' | 'group'; body: string; createdAt: string; seq?: number; checked?: true }

/** Platform pieces (expo in the app, node:fs / node:sqlite in tests). */
export interface SecureDeps {
  /** open this account's key store + message database */
  open(myId: string, hooks: { onIdentityChanged: (e: IdentityEvent) => void }): Promise<{ e2ee: E2ee; db: MessageDb }>;
  files: {
    read(uri: string): Promise<Uint8Array>;
    /** size in bytes without reading the file (checked before anything is loaded into memory) */
    size?(uri: string): Promise<number | undefined>;
    /** write bytes to a temporary file, return its uri (the encrypted blob before upload) */
    writeTemp(bytes: Uint8Array, name: string): Promise<string>;
    remove(uri: string): Promise<void>;
  };
}

type Ack<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
interface Ctx {
  api: ApiClient;
  dispatch: Dispatch<Action>;
  getState: () => AppState;
  me: () => string;
  getSocket: () => { connected: boolean } | null | undefined;
  emitWithAck: <T>(event: string, payload: unknown) => Promise<Ack<T>>;
  toast: (t: string) => void;
  log?: Pick<Logger, 'warn' | 'error' | 'event'>;
  store?: Pick<MediaStore, 'saveSent' | 'ensureReceived' | 'removeForMessage' | 'localUri'> & Partial<Pick<MediaStore, 'removeForMessages' | 'removeForChat' | 'cancelReceive'>>;
  uploadFile: (uri: string, mimeType: string, purpose: 'message', opts?: { onProgress?: (p: number) => void; signal?: AbortSignal }) => Promise<{ url: string; key: string; size: number }>;
  reloadChatsSoon: () => void;
  /** a NEW received photo / video finished downloading (Settings › Chats › Media visibility copies it to the gallery) */
  onMediaReceived?: (m: Message, fileUri: string) => void;
  /** a new message for me, or someone reacted to my message (notifications, conversation tone) */
  onIncoming?: (e: { kind: 'message' | 'reaction'; chatId: ChatId; from: UserId; message: Message; emoji?: string; mention?: boolean; /** a reaction's relay id (its push's `mid`) */ relayId?: string }) => void;
  /** group members (fresh from the server), mapped to 'me' for me */
  loadGroupInfo: (chatId: ChatId) => Promise<UserId[]>;
  /** who may write in a group, fresh from the server */
  loadGroupAdmins: (chatId: ChatId) => Promise<{ adminIds: UserId[]; moderatorIds?: UserId[]; adminOnlyMessages: boolean }>;
  /** something didn't get through: try everything that waits again in a while / it worked: no need to wait longer */
  retryLater: () => void;
  worked: () => void;
  /** everyone's app is new enough for contact and location messages (absent / false: they go out as text) */
  peersCanRead?: () => boolean;
}

/** work of an account that has signed out: it stops, quietly */
export const SIGNED_OUT = 'signed_out';
export const signedOut = () => new ApiError(0, SIGNED_OUT, 'You signed out');
/** a message opened but not applied: after this many odd errors it no longer holds up its chat */
const MAX_ODD_APPLIES = 5;

/** server answers that pass by themselves; any other "no" is final */
const PASSING = new Set(['internal', 'rate_limited', 'offline', 'unauthorized']);
/** No network, a timeout or a server problem: the same thing can work a moment later. */
const passing = (e: unknown) =>
  e instanceof ApiError
    ? (e.isNetwork && e.code !== 'cancelled' && e.code !== SIGNED_OUT) || e.status >= 500 || [401, 408, 429].includes(e.status)
    : /^offline$|timed out|timeout|disconnected/i.test((e as Error)?.message ?? '');

const ENC_MIME = 'application/octet-stream';
const KIND_OF: Record<string, ContentKind> = { text: 'text', image: 'image', video: 'video', voice: 'voice', document: 'document', poll: 'poll', contact: 'contact', location: 'location' };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}
const newId = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export function createSecureMessaging(deps: SecureDeps, ctx: Ctx) {
  const { dispatch, getState, log } = ctx;
  let e2ee: E2ee | undefined;
  let db: MessageDb | undefined;
  let opened: Promise<void> | undefined;
  /** anything that runs before sign-in finishes waits here (instead of failing) */
  let gate = deferred();
  const now = () => Date.now();
  const me = ctx.me;
  const real = (u: UserId) => (u === 'me' ? me() : u);
  const chatOf = (id: ChatId) => getState().chats.find((c) => c.id === id);
  const stateMsg = (chatId: ChatId, id: MessageId) => getState().messages[chatId]?.find((m) => m.id === id);
  const sending = new Set<string>();
  /** message → how many times it waited for its chat to appear in the list */
  const chatWaits = new Map<string, number>();
  const cancelled = new Set<string>();
  /** message ids that may have reached the server (deleting one must reach the others too) */
  const emitted = new Set<string>();
  /** message ids the server confirmed in this session (the state catches up a moment later) */
  const confirmed = new Set<string>();
  /** message → how often it failed for a reason we don't know */
  const oddFailures = new Map<string, number>();
  /** my unsent messages with an edit, reaction or vote waiting for them */
  const awaited = new Set<string>();
  /** group → who its admins are, and when we asked (server time) */
  const admins = new Map<ChatId, { at: number; adminIds: UserId[]; moderatorIds?: UserId[]; adminOnlyMessages: boolean }>();
  /** server time − phone time, from the newest envelopes (never more than the truth: envelopes are stamped before
   *  they reach me); 0 until one arrives */
  let skew = -Infinity;
  const serverNow = () => now() + (Number.isFinite(skew) ? skew : 0);
  /** "group|member" → server time of their last message here (slow mode) */
  const lastPosted = new Map<string, number>();
  /** goes up on sign-out: work started for the previous account stops */
  let session = 0;
  const check = (s: number) => { if (s !== session) throw signedOut(); };
  /** The keys / database of one sign-in: every call on them stops once that account has signed out. */
  const tied = <T extends object>(target: T, s: number): T => new Proxy(target, {
    get: (t, k) => {
      const v = Reflect.get(t, k) as unknown;
      if (typeof v !== 'function') return v;
      return async (...args: unknown[]) => {
        check(s);
        const r = (await (v as (...a: unknown[]) => unknown).apply(t, args)) as unknown;
        check(s);
        return r;
      };
    },
  });
  /** uploads and downloads that are running (stopped on sign-out) */
  const uploads = new Set<AbortController>();
  const downloads = new Set<MessageId>();
  /** slow mode: one waiting timer per message */
  const slowTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** chats with an opened message that couldn't be applied yet: what comes later waits behind it */
  const held = new Set<ChatId>();
  const oddApplies = new Map<string, number>();
  /** message id → storage key of its encrypted blob (for the "downloaded" ACK) */
  const mediaKeys = new Map<string, string[]>();
  /** every stored file of an attachment (a big one is stored in parts) */
  const storageKeys = (media: Message['media']): string[] | undefined =>
    (media?.key ? [media.key, ...(media.enc?.parts ?? []).flatMap((p) => p.storageKey ?? [])] : undefined);
  /** "chat|sender" → when I last asked them to resync (at most every 10 minutes) */
  const lastResync = new Map<string, number>();
  let draining: Promise<void> | undefined;
  /** something waiting on the server couldn't be fetched or saved: ask again */
  let missed = false;

  /** Group envelopes share one ciphertext: send it once (a 256-member group stays far under limits). */
  function packGroup(envelopes: WireEnvelope[]): { envelopes: WireEnvelope[]; group?: string } {
    if (!envelopes.length || envelopes.some((e) => e.type !== 'group')) return { envelopes };
    const group = JSON.stringify((JSON.parse(envelopes[0].body) as { g: unknown }).g);
    return {
      group,
      envelopes: envelopes.map((e) => {
        const b = JSON.parse(e.body) as Record<string, unknown>;
        delete b.g;
        return { ...e, body: JSON.stringify(b) };
      }),
    };
  }

  /* ------------------------------ lifecycle ------------------------------ */
  function onIdentityChanged(e: IdentityEvent) {
    const name = getPerson(e.userId).name;
    const s = getState();
    const chats = s.chats.filter((c) => !c.isSelf && (c.type === 'direct' ? c.avatarId === e.userId : c.memberIds.includes(e.userId)));
    // the same key change seen again (reconnect, replay) gets the same id, so it's never shown twice
    const id = `sec:${e.userId}.${e.current.replace(/[^A-Za-z0-9]/g, '').slice(0, 16)}`;
    for (const c of chats) {
      if (stateMsg(c.id, id)) continue;
      const m: Message = {
        id, chatId: c.id, senderId: 'system', kind: 'system', createdAt: now(), server: true,
        text: t('msgExtras.securityCodeChanged', { name }), notice: 'security_code_changed', noticeFor: e.userId,
      };
      const at = session;
      const d = db && tied(db, at);
      void (async () => {
        if (d && (await d.get(c.id, id).catch(() => null))) return;
        await d?.upsert([m]).catch(() => {});
        if (at === session) dispatch({ type: 'UPSERT_MESSAGE', message: m, now: now() });
      })();
    }
    log?.event('e2ee_identity_changed');
  }

  /** Sign-in finished: open this account's keys + database, bring back the offline queue. */
  function start(myId: string) {
    if (opened) return opened;
    const at = session;
    const mine = gate;
    const p = (async () => {
      const r = await deps.open(myId, { onIdentityChanged: (e) => { if (at === session) onIdentityChanged(e); } });
      check(at);
      e2ee = r.e2ee;
      db = r.db;
      db.setOwner(myId);
      const d = tied(r.db, at);
      for (const it of await d.inbox()) held.add(it.env.chatId);
      for (const m of await d.pendingOutbox()) {
        emitted.add(m.clientId ?? m.id); // it may have gone out just before the app closed
        dispatch({ type: 'ADD_MESSAGE', message: { ...m, local: true } });
      }
      void d.pruneSeen(now() - 45 * 86_400_000).catch(() => {});
    })();
    opened = p;
    p.then(mine.resolve, (e) => {
      if (at !== session) return;
      opened = undefined;
      log?.error('e2ee_open_failed', { errorCode: (e as Error).message });
    });
    return p;
  }
  /** This account's keys and database. `s`: the sign-in the work began in; throws when that one is over. */
  const ready = async (s = session) => {
    check(s);
    await (opened ?? gate.promise);
    check(s);
    if (!e2ee || !db) await gate.promise;
    check(s);
    return { e2ee: tied(e2ee!, s), db: tied(db!, s) };
  };

  /* ------------------------------ encryption helpers ------------------------------ */
  async function membersOf(chat: Chat): Promise<UserId[]> {
    let members = chat.memberIds.filter((m) => m !== 'me');
    if (!members.length) members = (await ctx.loadGroupInfo(chat.id)).filter((m) => m !== 'me');
    return members;
  }
  async function encryptForChat(chat: Chat, payload: Payload, s: number): Promise<WireEnvelope[]> {
    const { e2ee: x } = await ready(s);
    if (chat.type === 'group') {
      const members = await membersOf(chat);
      return members.length ? x.encryptGroup(chat.id, members, payload) : [];
    }
    return [await x.encryptDirect(chat.avatarId, payload)];
  }
  const isRequest = (chatId: ChatId) => isMessageRequest(chatOf(chatId), (u) => !!savedNameOf(u));
  const markE2ee = (chatId: ChatId) => {
    const c = chatOf(chatId);
    if (c && !c.e2ee && !c.isSelf) dispatch({ type: 'UPDATE_CHAT', chatId, patch: { e2ee: true } });
  };

  /* ------------------------------ sending ------------------------------ */
  /** A lasting refusal: the message stays, with Retry. */
  function markFailed(m: Message, why?: string) {
    dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { failed: true } });
    if (why) ctx.toast(why);
  }
  /** The server took these group envelopes: remember who has my group key now. */
  async function keysDelivered(chat: Chat, envelopes: WireEnvelope[], ack: { rejected?: string[]; duplicates?: number } | undefined, s: number) {
    if (chat.type !== 'group' || ack?.duplicates) return; // a repeat: the first copy counts, and it may differ
    await (await ready(s)).e2ee.distributed(chat.id, envelopes, ack?.rejected ?? []).catch((e) => log?.warn('e2ee_distribution_failed', { errorCode: (e as Error).message }));
  }
  /** Slow mode: it stays queued and goes out, as it is then, when the wait is over. */
  function sendAfter(m: Message, waitMs: number) {
    const clientId = m.clientId ?? m.id;
    clearTimeout(slowTimers.get(clientId));
    slowTimers.set(clientId, setTimeout(() => {
      slowTimers.delete(clientId);
      const cur = stateMsg(m.chatId, m.id);
      if (cur && cur.status === 'pending' && !cur.failed && !confirmed.has(cur.id)) void send(cur);
    }, waitMs));
  }
  /** The encrypted content of one of my messages. */
  function payloadOf(m: Message, chat: Chat, media: Message['media']): Payload {
    return {
      t: 'msg', chatId: m.chatId, id: m.id, kind: KIND_OF[m.kind] ?? 'text', at: m.createdAt,
      text: m.kind === 'text' ? m.text : undefined,
      caption: m.caption || undefined,
      durationSec: m.durationSec,
      forwarded: m.forwarded || undefined,
      viewOnce: ((m.kind === 'image' || m.kind === 'video') && m.viewOnce) || undefined,
      replyTo: m.replyTo
        ? { id: m.replyTo.id, senderId: real(m.replyTo.senderId), text: m.replyTo.text.slice(0, 400), kind: m.replyTo.kind, ...(m.replyTo.fromChatId ? { fromChat: m.replyTo.fromChatId, fromTitle: m.replyTo.fromTitle?.slice(0, 100) } : {}) }
        : undefined,
      everyone: (chat.type === 'group' && m.everyone && (chat.adminIds ?? []).includes('me')) || undefined,
      poll: m.poll ? { question: m.poll.question, options: m.poll.options.map((o) => ({ id: o.id, text: o.text })), multi: m.poll.multi || undefined } : undefined,
      contact: m.kind === 'contact' ? m.contact : undefined,
      location: m.kind === 'location' ? m.location : undefined,
      preview: m.kind === 'text' ? m.linkPreview : undefined,
      sticker: m.kind === 'image' && m.sticker ? (m.sticker.pack ? { pack: m.sticker.pack } : {}) : undefined,
      ttl: ttlOf(m),
      media: media?.url && media.enc
        ? {
            url: media.url, storageKey: media.key, key: media.enc.key, iv: media.enc.iv, sha256: media.enc.sha256, parts: media.enc.parts, mimeType: media.mimeType,
            size: media.size ?? 0, fileName: media.fileName, width: media.width, height: media.height, durationSec: media.durationSec,
            thumb: media.thumb, gif: media.gif || undefined,
          }
        : undefined,
    };
  }
  async function send(given: Message) {
    const clientId = given.clientId ?? given.id;
    if (given.prepare || cancelled.has(clientId) || sending.has(clientId) || confirmed.has(given.id)) return;
    const s = session;
    const chat = chatOf(given.chatId);
    if (!chat) {
      // the chat list is still catching up (a chat created a moment ago): reload it and try again
      const tries = (chatWaits.get(clientId) ?? 0) + 1;
      chatWaits.set(clientId, tries);
      if (tries <= 5) {
        ctx.reloadChatsSoon();
        setTimeout(() => { if (s === session) void send(given); }, 600 * tries);
      } else if (tries <= 30) ctx.retryLater();
      else markFailed(given);
      return;
    }
    // the stored copy wins: it has the disappearing timer, and may have been edited while it waited
    const kept = stateMsg(given.chatId, given.id);
    const expiresAt = kept?.expiresAt ?? given.expiresAt ?? (!kept || chatWaits.has(clientId) ? stampExpiry(given, chat.disappearingSeconds).expiresAt : undefined);
    if (kept && expiresAt && !kept.expiresAt) dispatch({ type: 'PATCH_MESSAGE', chatId: given.chatId, id: given.id, patch: { expiresAt } });
    let m: Message = { ...given, text: kept?.text ?? given.text, caption: kept?.caption ?? given.caption, expiresAt };
    // already uploaded, or already turned into text, by an earlier try
    if (kept?.media?.url) m = { ...m, media: kept.media };
    if (kept) m = { ...m, kind: kept.kind, contact: kept.contact, location: kept.location };
    chatWaits.delete(clientId);
    if (chat.isSelf) return sendToSelf(m);
    if (!ctx.getSocket()?.connected) return;
    // an older app would lose the card: it goes out as text, and shows as text here too
    const card = m.kind === 'contact' && m.contact ? contactText(m.contact) : m.kind === 'location' && m.location ? locationText(m.location) : undefined;
    if (card && !ctx.peersCanRead?.()) {
      const patch = { kind: 'text' as const, text: card, contact: undefined, location: undefined };
      dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch });
      m = { ...m, ...patch };
    }
    sending.add(clientId);
    let uploading = false;
    try {
      let media = m.media;
      if (media && !media.url && media.localUri) {
        uploading = true;
        // too big to encrypt in memory: refuse before reading anything (no out-of-memory on old phones)
        const known = media.size ?? (await deps.files.size?.(media.localUri).catch(() => undefined));
        check(s);
        if (known !== undefined && known > MAX_ENCRYPTED_MEDIA_BYTES) return markFailed(m, t('store.filesUpTo32'));
        // the bubble's loader lives exactly as long as this block (✕ cancels it); every step is bounded,
        // so a photo can never spin forever — any failure ends as "failed" with Retry
        const ctrl = new AbortController();
        uploads.add(ctrl);
        transfers.start(m.id, { cancel: () => ctrl.abort() });
        const stop = () => { if (ctrl.signal.aborted) throw new ApiError(0, 'cancelled', t('store.uploadCancelled')); };
        const ups: { url: string; key: string }[] = [];
        let enc: ReturnType<typeof encryptMedia>;
        let plain: Uint8Array;
        try {
          // keep my own copy (plaintext, private PingUp/ folder), then encrypt → upload only the .enc blob
          let source = media.localUri;
          if (ctx.store) source = await withTimeout(ctx.store.saveSent({ clientId, chatId: m.chatId, localUri: media.localUri, mimeType: media.mimeType, fileName: media.fileName }), STEP_TIMEOUT_MS).catch(() => media!.localUri!);
          stop();
          plain = await withTimeout(deps.files.read(source), STEP_TIMEOUT_MS, 'read_timeout');
          stop();
          if (plain.length > MAX_ENCRYPTED_MEDIA_BYTES) return markFailed(m, t('store.filesUpTo32'));
          enc = encryptMedia(plain);
          const blobs = splitBlob(enc.blob);
          if (enc.blob.length > MEDIA_SINGLE_BYTES && !ctx.peersCanRead?.()) ctx.toast(t('store.filesOver10'));
          for (const [i, part] of blobs.entries()) {
            const tmp = await withTimeout(deps.files.writeTemp(part, `${clientId}.${i}.enc`), STEP_TIMEOUT_MS, 'write_timeout');
            try {
              stop();
              ups.push(await ctx.uploadFile(tmp, ENC_MIME, 'message', { onProgress: (p) => transfers.progress(m.id, (i + p) / blobs.length), signal: ctrl.signal }));
            } finally {
              void deps.files.remove(tmp).catch(() => {});
            }
          }
        } finally {
          uploads.delete(ctrl);
          transfers.end(m.id);
        }
        check(s);
        const [up, ...more] = ups;
        const parts = more.length ? more.map((x) => ({ url: x.url, storageKey: x.key })) : undefined;
        media = { ...media, url: up.url, key: up.key, size: plain.length, enc: { key: enc.key, iv: enc.iv, sha256: enc.sha256, parts } };
        if (cancelled.has(clientId)) return;
        dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { media, failed: undefined } });
        uploading = false;
      }
      const payload = payloadOf(m, chat, media);
      const envelopes = await encryptForChat(chat, payload, s);
      if (!envelopes.length) {
        // nobody to deliver to yet (no encryption session): don't leave it pending silently —
        // text and media alike end as "failed" with a Retry
        return markFailed(m);
      }
      if (cancelled.has(clientId)) return;
      emitted.add(clientId);
      const relay = (notify?: { kind: 'everyone' }) => ctx.emitWithAck<{ accepted: number; duplicates?: number; rejected: string[] }>('relay:send', {
        chatId: m.chatId, messageId: m.id, ...packGroup(envelopes), mediaKeys: storageKeys(media), ...(notify ? { notify } : {}),
      });
      const everyone = payload.t === 'msg' && !!payload.everyone;
      let ack = await relay(everyone ? { kind: 'everyone' } : undefined);
      check(s);
      // an older server doesn't know this notification: the message itself must still go out
      if (!ack.ok && ack.error.code === 'validation_failed' && everyone) ack = await relay();
      check(s);
      if (ack.ok) {
        confirmed.add(m.id);
        clearTimeout(slowTimers.get(clientId));
        slowTimers.delete(clientId);
        oddFailures.delete(clientId);
        ctx.worked();
        dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { server: true, failed: undefined } });
        dispatch({ type: 'SET_STATUS', chatId: m.chatId, id: m.id, status: 'sent' });
        if (chat.type === 'group' && chat.slowModeSeconds && !(chat.adminIds ?? []).includes('me')) slowMode.sent(m.chatId);
        markE2ee(m.chatId);
        await keysDelivered(chat, envelopes, ack.data, s);
        if (awaited.delete(m.id)) void flushControls();
        if (ack.data.rejected.length && chat.type === 'group') {
          // someone left: refresh members; the next message rotates my sender key
          const members = await ctx.loadGroupInfo(chat.id).catch(() => null);
          if (members) await (await ready(s)).e2ee.membersChanged(chat.id, members.filter((x) => x !== 'me'));
        }
      } else if (ack.error.code === 'slow_mode') {
        const wait = Number((ack.error as { details?: { retryAfter?: number } }).details?.retryAfter) || 10;
        slowMode.refused(m.chatId, chat.slowModeSeconds ?? wait, wait);
        sendAfter(m, wait * 1000 + 300);
      } else if (PASSING.has(ack.error.code)) {
        log?.warn('e2ee_send_refused', { errorCode: ack.error.code });
        ctx.retryLater();
      } else markFailed(m, ack.error.message);
    } catch (e) {
      if (s !== session) return;
      log?.warn('e2ee_send_failed', e instanceof ApiError ? { status: e.status, errorCode: e.code } : { errorCode: (e as Error).message });
      const lasting = e instanceof ApiError && !e.isNetwork && !passing(e);
      // a photo / file that couldn't be encrypted or uploaded: keep it (and the phone's copy) with a Retry
      if (uploading) markFailed(m, lasting ? e.message : undefined);
      // offline / timed out / server trouble: stays queued (🕓) and goes out by itself
      else if (passing(e)) ctx.retryLater();
      else if (lasting) markFailed(m, e.message);
      else {
        const tries = (oddFailures.get(clientId) ?? 0) + 1;
        oddFailures.set(clientId, tries);
        if (tries < 5) ctx.retryLater();
        else markFailed(m);
      }
    } finally {
      if (s === session) sending.delete(clientId);
    }
  }

  /** "Message yourself": nothing is uploaded or relayed — it's saved on this phone only. */
  async function sendToSelf(m: Message) {
    const clientId = m.clientId ?? m.id;
    const s = session;
    if (selfTicks.has(m.id)) return;
    const saved = (async () => {
      let media = m.media;
      if (media?.localUri && ctx.store) {
        const copy = await ctx.store.saveSent({ clientId, chatId: m.chatId, localUri: media.localUri, mimeType: media.mimeType, fileName: media.fileName }).catch(() => undefined);
        if (copy) media = { ...media, localUri: copy };
      }
      if (s !== session) return;
      dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { server: true, media } });
    })();
    // 🕓 → ✓ (saved) → ✓✓ → blue ✓✓, like WhatsApp's "Message yourself"
    const cancel = runSelfTicks(dispatch, m.chatId, m.id, saved);
    selfTicks.set(m.id, cancel);
    await saved;
  }
  /** running self-note tick animations (cancelled on logout) */
  const selfTicks = new Map<string, () => void>();

  /* ------------------------------ control messages (durable outbox) ------------------------------ */
  let flushing: Promise<void> | undefined;
  /** a control was queued while a flush was running → run again when it ends */
  let again = false;
  async function control(chatId: ChatId, target: 'chat' | UserId, payload: Payload, undo?: Message, s = session) {
    const { db: d } = await ready(s);
    await d.queueControl({ id: newId('c'), chatId, target, payload, createdAt: now(), undo });
    void flushControls();
  }
  /** An edit / delete the others won't get: show the message here as they still see it. */
  async function putBack(c: QueuedControl, why: string, s: number) {
    if (!c.undo) return;
    const { db: d } = await ready(s);
    const cur = stateMsg(c.chatId, c.undo.id) ?? (await d.get(c.chatId, c.undo.id));
    if (!cur) return; // cleared meanwhile
    const back: Message = { ...c.undo, status: cur.status, statusAt: cur.statusAt, receipts: cur.receipts };
    await d.upsert([back]);
    if (stateMsg(c.chatId, back.id)) dispatch({ type: 'PATCH_MESSAGE', chatId: c.chatId, id: back.id, patch: { deleted: undefined, edited: undefined, editedAt: undefined, editHistory: undefined, ...back } });
    ctx.toast(why);
  }
  /** Every phone ignores an edit after 15 minutes and a "delete for everyone" after 60 hours. */
  function tooLate(c: QueuedControl): string | undefined {
    if (!c.undo) return undefined;
    const age = now() - c.undo.createdAt - CONTROL_SLACK_MS;
    if (c.payload.t === 'edit' && age > EDIT_WINDOW_MS) return t('store.editTooLate');
    if (c.payload.t === 'delete' && c.undo.senderId === 'me' && age > DELETE_FOR_EVERYONE_MS) return t('store.deleteTooLate');
    return undefined;
  }
  /** About a message of mine that hasn't gone out yet: it has to follow that message. */
  function waitsFor(c: QueuedControl): MessageId | undefined {
    if (c.payload.t !== 'edit' && c.payload.t !== 'reaction' && c.payload.t !== 'vote' && c.payload.t !== 'keep') return undefined;
    const m = stateMsg(c.chatId, c.payload.id);
    return m?.senderId === 'me' && m.status === 'pending' && !confirmed.has(m.id) ? m.id : undefined;
  }
  function flushControls(): Promise<void> {
    if (flushing) {
      again = true;
      return flushing;
    }
    again = false;
    const s = session;
    const run = (async () => {
      try {
        const { e2ee: x, db: d } = await ready(s);
        /** where an earlier change is still waiting: later ones stay behind it */
        const blocked = new Set<string>();
        const undone = new Set<MessageId>();
        const giveUp = async (c: QueuedControl, why: string) => {
          await d.dropControl(c.id);
          if (!c.undo || undone.has(c.undo.id)) return; // the first one refused knows the original
          undone.add(c.undo.id);
          await putBack(c, why, s);
        };
        for (const c of await d.controls()) {
          if (!ctx.getSocket()?.connected) return;
          const place = `${c.chatId}|${c.target}`;
          if (blocked.has(place)) continue;
          const first = waitsFor(c);
          if (first) { awaited.add(first); continue; }
          const late = tooLate(c);
          if (late) { await giveUp(c, late); continue; }
          const chat = chatOf(c.chatId);
          if (chat?.isSelf) { await d.dropControl(c.id); continue; }
          if (!chat && c.target === 'chat') {
            // chat list still loading (just reconnected): keep it for the next flush, unless it's stale
            if (now() - c.createdAt > 7 * 86_400_000) await d.dropControl(c.id);
            continue;
          }
          let envelopes: WireEnvelope[];
          try {
            envelopes = c.target === 'chat' ? await encryptForChat(chat!, c.payload, s) : [await x.encryptDirect(c.target, c.payload)];
          } catch (e) {
            check(s);
            log?.warn('e2ee_control_encrypt_failed', { errorCode: (e as Error).message });
            if (passing(e)) {
              blocked.add(place);
              ctx.retryLater();
            } else await giveUp(c, e instanceof ApiError ? e.message : t('store.updateMessageFailed'));
            continue;
          }
          if (!envelopes.length) { await d.dropControl(c.id); continue; }
          // a reaction to someone's message: the server may push "reacted to your message" to its author (no emoji, no content)
          const author = c.payload.t === 'reaction' && c.payload.emoji ? stateMsg(c.chatId, c.payload.id)?.senderId : undefined;
          const notify = author && author !== 'me' && author !== 'system' ? { kind: 'reaction' as const, to: author } : undefined;
          const ack = await ctx.emitWithAck<{ duplicates?: number; rejected?: string[] }>('relay:send', { chatId: c.chatId, messageId: c.id, ...packGroup(envelopes), control: true, ...(notify ? { notify } : {}) }).catch(() => null);
          check(s);
          if (!ack || (!ack.ok && PASSING.has(ack.error.code))) return ctx.retryLater();
          if (!ack.ok) { await giveUp(c, ack.error.message); continue; }
          ctx.worked();
          await d.dropControl(c.id);
          if (chat && c.target === 'chat') await keysDelivered(chat, envelopes, ack.data, s);
          // deleted for everyone now: my own copy of the file goes too
          if (c.payload.t === 'delete') removeFiles([{ id: c.payload.id, clientId: c.undo?.clientId }]);
        }
      } catch (e) {
        if (s === session) log?.warn('e2ee_controls_failed', { errorCode: (e as Error).message });
      } finally {
        if (s === session) {
          flushing = undefined;
          if (again && ctx.getSocket()?.connected) void flushControls();
        }
      }
    })();
    flushing = run;
    return run;
  }

  /* ------------------------------ receiving ------------------------------ */
  let queue: Promise<void> = Promise.resolve();
  const acks = new Set<string>();
  /** an ACK is on the wire (the ones arriving meanwhile go in the next batch) */
  let ackBusy = false;
  const receipts = new Map<string, { chatId: ChatId; to: UserId; ids: Set<MessageId> }>();

  async function flushAcks() {
    if (ackBusy || !acks.size || !ctx.getSocket()?.connected) return;
    ackBusy = true;
    const s = session;
    try {
      while (acks.size && ctx.getSocket()?.connected) {
        const ids = [...acks].slice(0, 500);
        const r = await ctx.emitWithAck('message:ack', { ids }).catch(() => null);
        if (s !== session) return;
        if (!r?.ok) return ctx.retryLater();
        for (const id of ids) acks.delete(id);
      }
    } finally {
      if (s === session) ackBusy = false;
    }
  }
  /** ACK = "decrypted and saved on this phone" → the server deletes its copy. Not on a timer: Android pauses
   *  timers in the background, and the server pushes a message nobody ACKed. */
  const ackLater = (id: string) => {
    acks.add(id);
    void Promise.resolve().then(flushAcks);
  };
  /** A receipt (encrypted, from their app) or "on their phone" (from the push, see relay:delivered). */
  async function applyReceipt(chatId: ChatId, from: UserId, ids: MessageId[], status: 'delivered' | 'read', s = session) {
    for (const id of ids) {
      await mutate(chatId, id, (m) => {
        if (m.senderId !== 'me' || !m.status) return null;
        const chat = chatOf(chatId);
        if (chat?.type === 'group') {
          const r = { delivered: [...(m.receipts?.delivered ?? [])], read: [...(m.receipts?.read ?? [])] };
          const list = status === 'read' ? r.read : r.delivered;
          if (list.includes(from)) return null;
          list.push(from);
          const next = groupTick({ createdAt: m.createdAt, receipts: r }, chat) ?? m.status;
          return { ...m, receipts: r, status: rank(next) > rank(m.status) ? next : m.status };
        }
        // 1-to-1 with my read receipts off: I don't see theirs either
        const shown = shownReceipt(status, getState().settings.readReceipts, chat?.type);
        return rank(shown) > rank(m.status) ? { ...m, status: shown } : null;
      }, s);
    }
  }
  function queueReceipt(chatId: ChatId, to: UserId, id: MessageId) {
    const k = `${chatId}|${to}`;
    const r = receipts.get(k) ?? { chatId, to, ids: new Set<MessageId>() };
    r.ids.add(id);
    receipts.set(k, r);
  }
  async function flushReceipts(s = session) {
    const all = [...receipts.values()];
    receipts.clear();
    for (const r of all) {
      const ids = [...r.ids];
      for (let i = 0; i < ids.length; i += 500) await control(r.chatId, r.to, { t: 'receipt', chatId: r.chatId, ids: ids.slice(i, i + 500), status: 'delivered' }, undefined, s);
    }
  }
  function removeFiles(refs: { id: MessageId; clientId?: string }[]) {
    if (ctx.store?.removeForMessages) void ctx.store.removeForMessages(refs).catch(() => {});
    else for (const r of refs) void ctx.store?.removeForMessage(r.id).catch(() => {});
  }

  /** Change one message here and in the database. False when there was nothing to change. */
  async function mutate(chatId: ChatId, id: MessageId, fn: (m: Message) => Message | null, s = session): Promise<boolean> {
    const { db: d } = await ready(s);
    const inState = stateMsg(chatId, id);
    const cur = inState ?? (await d.get(chatId, id));
    if (!cur) return false;
    const next = fn(cur);
    if (!next || next === cur) return false;
    await d.upsert([next]);
    const latest = inState && stateMsg(chatId, id);
    if (!latest) return true;
    // changed here while that was saved: make this change on top of it, so neither is lost
    const final = latest === cur ? next : (fn(latest) ?? latest);
    dispatch({ type: 'PATCH_MESSAGE', chatId, id, patch: final });
    if (final !== next) await d.upsert([stateMsg(chatId, id) ?? final]);
    return true;
  }

  /** `fresh`: a message that just arrived (history re-opened later never goes to the gallery again) */
  function fetchMedia(m: Message, fresh = false) {
    const media = m.media;
    if (!ctx.store || !media?.url || !media.enc || m.opened) return;
    const keys = storageKeys(media);
    if (keys) mediaKeys.set(m.id, keys);
    // Settings › Storage and data › Media auto-download (otherwise the bubble shows ↓); never in a message request
    // a chat not in my list yet, from someone not in my contacts, counts as a request too
    const request = chatOf(m.chatId) ? isRequest(m.chatId) : !savedNameOf(m.senderId);
    if (!autoDownloadAllowed(media.mimeType) || request) return;
    const enc = media.enc;
    const s = session;
    downloads.add(m.id);
    void ctx.store.ensureReceived({ messageId: m.id, chatId: m.chatId, url: media.url, mimeType: media.mimeType, fileName: media.fileName, moreUrls: enc.parts?.map((p) => p.url), decrypt: (blob) => decryptMedia(blob, enc) })
      .then(async (uri) => {
        if (s !== session || !uri) return;
        // it may have been deleted, opened or expired while it downloaded
        const cur = stateMsg(m.chatId, m.id) ?? (await (await ready(s)).db.get(m.chatId, m.id));
        if (!cur || cur.deleted || (cur.expiresAt && cur.expiresAt <= now())) return removeFiles([{ id: m.id }]);
        if (fresh && !cur.opened) ctx.onMediaReceived?.(m, uri);
      })
      .catch(() => undefined)
      .finally(() => { if (s === session) downloads.delete(m.id); });
  }

  /** Was this edit / delete relayed within `windowMs` of the message it changes? (2 min slack for clocks / queues) */
  function withinWindow(env: InboxItem['env'], m: Message, windowMs: number) {
    const at = Date.parse(env.createdAt);
    if (!Number.isFinite(at) || !m.createdAt) return true;
    return at - m.createdAt <= windowMs + CONTROL_SLACK_MS;
  }

  /** The group's roles, asked again when my copy is older than `sentAt` (server time). The copy's time is the
   *  server's too (phone time + the skew seen on envelopes), so a phone clock that runs fast can't keep a stale copy. */
  async function rolesAt(chatId: ChatId, sentAt: number) {
    let a = admins.get(chatId);
    if (!a || a.at <= sentAt) {
      a = { at: serverNow(), ...(await ctx.loadGroupAdmins(chatId)) }; // throws when offline: the message waits in the inbox
      admins.set(chatId, a);
    }
    return a;
  }
  /** May this person write in an "only admins can send" group? My list can be older than their message. */
  async function mayWrite(chatId: ChatId, from: UserId, sentAt: number): Promise<boolean> {
    const a = await rolesAt(chatId, sentAt);
    return !a.adminOnlyMessages || a.adminIds.includes(from);
  }
  /** Is this person an admin of the group? My list can be older than their message. */
  async function isAdmin(chatId: ChatId, who: UserId, sentAt: number): Promise<boolean> {
    if ((chatOf(chatId)?.adminIds ?? []).includes(who)) return true;
    return (await rolesAt(chatId, sentAt)).adminIds.includes(who);
  }
  /** May `who` delete `author`'s message for everyone (admin, or moderator and not an admin's)? Asks the server
   *  when my list is older than the delete. */
  async function mayModerate(chatId: ChatId, who: UserId, author: UserId, sentAt: number): Promise<boolean> {
    const a = await rolesAt(chatId, sentAt);
    return canModerate(roleOf(a, who), roleOf(a, author));
  }
  const notePosted = (chatId: ChatId, from: UserId, at: number) => {
    const key = `${chatId}|${from}`;
    lastPosted.set(key, Math.max(lastPosted.get(key) ?? 0, at));
  };
  /** Slow mode, checked here too: a message can be relayed as a "control" the server doesn't time. One that came
   *  sooner than the wait allows from a member (not admin / moderator) is dropped, after a fresh look at the group. */
  async function tooSoon(chatId: ChatId, from: UserId, relayAt: number): Promise<boolean> {
    const key = `${chatId}|${from}`;
    const last = lastPosted.get(key);
    const staff = (c: Chat | undefined) => !!c && ((c.adminIds ?? []).includes(from) || (c.moderatorIds ?? []).includes(from));
    const wait = (c: Chat | undefined) => (c?.type === 'group' ? (c.slowModeSeconds ?? 0) * 1000 : 0);
    const early = (c: Chat | undefined) => last !== undefined && wait(c) > 0 && !staff(c) && Math.abs(relayAt - last) < wait(c) - SLOW_SLACK_MS;
    if (early(chatOf(chatId))) {
      // my copy of the setting may be old: ask before dropping anything
      await ctx.loadGroupAdmins(chatId).catch(() => undefined);
      if (early(chatOf(chatId))) return true;
    }
    lastPosted.set(key, Math.max(last ?? 0, relayAt));
    return false;
  }
  /** A message whose chat isn't in the list yet: counted in the database, and shown when the chat appears. */
  let earlyCounts = 0;
  let counting: Promise<unknown> = Promise.resolve();
  function countEarly(chatId: ChatId) {
    earlyCounts++;
    const p = ready().then(({ db: d }) => d.addUnread(chatId));
    counting = Promise.allSettled([counting, p]);
    return p;
  }

  /** Sound, badge and notification. A new chat has to be in the list first. */
  function announce(e: Parameters<NonNullable<Ctx['onIncoming']>>[0], tries = 0, s = session) {
    if (tries > 0) waiting.delete(e);
    if (s !== session) return;
    // a message request: no sound or banner (the chat list shows it)
    if (chatOf(e.chatId)) return isRequest(e.chatId) ? undefined : ctx.onIncoming?.(e);
    if (tries < 60) { waiting.add(e); setTimeout(() => announce(e, tries + 1, s), 500); }
  }
  /** notices still waiting for their chat to load: a background run waits for them before Android freezes it */
  const waiting = new Set<object>();
  async function announced(maxMs: number) {
    for (let t = 0; waiting.size && t < maxMs; t += 250) await new Promise((r) => setTimeout(r, 250));
  }

  async function applyPayload(env: InboxItem['env'], p: Payload, s: number) {
    const from = asMe(env.senderId, me());
    const chatId = env.chatId;
    switch (p.t) {
      case 'msg': {
        if (from === 'me') return;
        const chat = chatOf(chatId);
        // "only admins can send" (announcement groups too): sent as a "control" the server can't check it, so every phone
        // does. One it did check fit the rules when it was sent, whatever they are now.
        if (!env.checked && chat?.type === 'group' && (chat.adminOnlyMessages || chat.announcement) && !(chat.adminIds ?? []).includes(from) && !(await mayWrite(chatId, from, Date.parse(env.createdAt) || now()))) {
          log?.warn('e2ee_admin_only_dropped');
          return;
        }
        const { db: d } = await ready(s);
        if (stateMsg(chatId, p.id) || (await d.get(chatId, p.id))) return queueReceipt(chatId, env.senderId, p.id); // already have it
        const relayAt = Date.parse(env.createdAt) || now();
        if (env.checked) notePosted(chatId, from, relayAt);
        else if (chat?.type === 'group' && (await tooSoon(chatId, from, relayAt))) {
          log?.warn('e2ee_slow_mode_dropped');
          return;
        }
        const createdAt = Math.max(0, Math.min(p.at, relayAt + 60_000));
        const expiresAt = p.ttl ? createdAt + p.ttl * 1000 : undefined;
        if (expiresAt && expiresAt <= now()) return; // arrived after it already disappeared: never shown or saved
        const m: Message = {
          id: p.id, chatId, senderId: from, kind: p.kind, text: p.text, caption: p.caption, durationSec: p.durationSec,
          createdAt, expiresAt, server: true, forwarded: p.forwarded || undefined, viewOnce: p.viewOnce || undefined,
          media: p.media
            ? {
                url: p.media.url, key: p.media.storageKey, mimeType: p.media.mimeType, size: p.media.size, fileName: p.media.fileName,
                width: p.media.width, height: p.media.height, durationSec: p.media.durationSec, enc: { key: p.media.key, iv: p.media.iv, sha256: p.media.sha256, parts: p.media.parts },
                thumb: p.kind === 'video' ? p.media.thumb : undefined, gif: (p.kind === 'video' && p.media.gif) || undefined,
              }
            : undefined,
          replyTo: p.replyTo
            ? {
                id: p.replyTo.id, text: p.replyTo.text, senderId: asMe(p.replyTo.senderId, me()), kind: (p.replyTo.kind as Message['kind']) ?? 'text',
                ...(p.replyTo.fromChat && chat?.type !== 'group' ? { fromChatId: p.replyTo.fromChat, fromTitle: p.replyTo.fromTitle } : {}),
              }
            : undefined,
          // @everyone counts only from an admin of this group (the server can't read it, so every phone checks)
          everyone: (p.everyone && chat?.type === 'group' && (await isAdmin(chatId, from, relayAt).catch(() => false))) || undefined,
          poll: p.poll ? { question: p.poll.question, options: p.poll.options.map((o) => ({ id: o.id, text: o.text, votes: 0, voters: [] })), multi: p.poll.multi === true || undefined } : undefined,
          contact: p.contact,
          location: p.location,
          linkPreview: p.kind === 'text' ? p.preview : undefined,
          sticker: p.kind === 'image' ? p.sticker : undefined,
        };
        await d.upsert([m]); // saved on this phone BEFORE the ACK
        const early = !chatOf(chatId);
        dispatch({ type: 'UPSERT_MESSAGE', message: m, now: now() });
        if (early) {
          await countEarly(chatId);
          check(s);
          ctx.reloadChatsSoon();
        }
        markE2ee(chatId);
        queueReceipt(chatId, env.senderId, p.id);
        fetchMedia(m, true);
        announce({ kind: 'message', chatId, from, message: m, mention: m.everyone || mentionsUser(m.text ?? m.caption, getPerson('me').username) || undefined });
        return;
      }
      case 'receipt':
        await applyReceipt(chatId, from, p.ids, p.status, s);
        return;
      case 'reaction': {
        await mutate(chatId, p.id, (m) => withReaction(m, from, p.emoji), s);
        if (from === 'me' || !p.emoji) return;
        const target = stateMsg(chatId, p.id) ?? (await (await ready(s)).db.get(chatId, p.id));
        if (target?.senderId === 'me') ctx.onIncoming?.({ kind: 'reaction', chatId, from, message: target, emoji: p.emoji, relayId: env.mid });
        return;
      }
      case 'resync': {
        // they couldn't decrypt something from me; decrypting this (a fresh X3DH message) already rebuilt
        // our session. In a group they also need my group key again.
        const chat = chatOf(chatId);
        if (chat?.type === 'group' && chat.memberIds.includes(from)) await (await ready(s)).e2ee.resendGroupKey(chatId, env.senderId);
        return;
      }
      case 'edit': {
        // the server can't read (or time-check) an encrypted edit: every phone enforces the 15-min window,
        // measured by when the server relayed it (envelope time), with a little slack for clock drift
        // the version before stays on this phone (Message info › Edit history)
        const out: { m?: Message | null } = {};
        const changed = await mutate(chatId, p.id, (m) => (out.m = m.senderId !== from || m.deleted || !withinWindow(env, m, EDIT_WINDOW_MS) ? null : withEdit(m, p.text, Date.parse(env.createdAt) || now())), s);
        // its notification line shows the new text (lock screen too)
        if (changed && out.m) notifyLines.changed(chatId, [p.id], previewText('message', out.m));
        return;
      }
      case 'keep': {
        // anyone in the chat may keep; un-keeping is for whoever kept it, or a group admin
        const chat = chatOf(chatId);
        const cur = stateMsg(chatId, p.id) ?? (await (await ready(s)).db.get(chatId, p.id));
        if (!cur) return;
        const at = Date.parse(env.createdAt) || now();
        if (!p.keep && cur.kept?.by !== from && !(chat?.type === 'group' && (await isAdmin(chatId, from, at)))) return;
        await mutate(chatId, p.id, (m) => applyKeep(m, from, p.keep, at), s);
        return;
      }
      case 'delete': {
        // "Delete for everyone": the sender within its window, or a group admin / moderator (checked here)
        const cur = stateMsg(chatId, p.id) ?? (await (await ready(s)).db.get(chatId, p.id));
        if (!cur || cur.deleted) return;
        const staff = cur.senderId !== from && chatOf(chatId)?.type === 'group' && cur.senderId !== 'system'
          && (await mayModerate(chatId, from, cur.senderId, Date.parse(env.createdAt) || now()));
        if (await mutate(chatId, p.id, (m) => (m.deleted || (staff ? false : m.senderId !== from || !withinWindow(env, m, DELETE_FOR_EVERYONE_MS)) ? null : tombstoned(m)), s)) {
          removeFiles([{ id: p.id }]);
          reminderHooks.gone(chatId, [p.id]);
          // the old text leaves the notification and the lock screen too
          notifyLines.changed(chatId, [p.id], null);
        }
        return;
      }
      case 'vote':
        await mutate(chatId, p.id, (m) => {
          if (!m.poll || m.deleted) return null;
          // a single-answer poll counts one pick per person, whatever a sender's app put in the vote
          const valid = p.optionIds.filter((o) => m.poll!.options.some((x) => x.id === o));
          const chosen = new Set(m.poll.multi ? valid : valid.slice(0, 1));
          const options = m.poll.options.map((o) => {
            const voters = o.voters.filter((v) => v !== from);
            if (chosen.has(o.id)) voters.push(from);
            return { ...o, voters, votes: voters.length };
          });
          return { ...m, poll: { ...m.poll, options } };
        }, s);
        return;
      default:
        return;
    }
  }
  const RANK = { pending: 0, sent: 1, delivered: 2, read: 3 } as const;
  const rank = (s: Message['status']) => (s ? RANK[s] : 0);

  async function handleEnvelope(env: RelayMessageDTO) {
    const s = session;
    const stamped = Date.parse(env.createdAt);
    if (Number.isFinite(stamped)) skew = Math.max(skew, stamped - now());
    const { e2ee: x, db: d } = await ready(s);
    if (await d.isSeen(env.id)) return ackLater(env.id);
    let p: Payload | null = null;
    const item = { id: env.id, chatId: env.chatId, senderId: env.senderId, createdAt: env.createdAt, ...(env.checked ? { checked: true as const } : {}), ...(typeof env.messageId === 'string' && env.messageId.length <= 64 ? { mid: env.messageId } : {}) };
    try {
      // the message and the new encryption state are saved together: a crash here loses neither
      await x.decrypt(env, async (opened, state) => {
        if (opened && opened.chatId !== env.chatId) log?.warn('e2ee_chat_mismatch'); // the server tried to move a message to another chat: drop it
        else p = opened;
        await d.receive(env.id, p ? { env: item, payload: p } : null, state);
      });
    } catch (e) {
      check(s);
      const code = (e as Error).message;
      if (code === 'save_failed') {
        // nothing changed on this phone, so it isn't ACKed: the server keeps it for the next try
        log?.warn('e2ee_save_failed');
        missed = true;
        return ctx.retryLater();
      }
      p = null;
      log?.warn('e2ee_decrypt_failed', { errorCode: code, type: env.type });
      if (code !== 'duplicate_message') {
        // one notice per run of failures (not one per message), then try to heal the session
        const last = (getState().messages[env.chatId] ?? []).at(-1);
        if (!(last?.notice === 'undecryptable' && last.noticeFor === env.senderId)) {
          const m: Message = {
            id: newId('und'), chatId: env.chatId, senderId: 'system', kind: 'system', createdAt: Date.parse(env.createdAt) || now(), server: true,
            text: t('store.waitingForMessage', { name: getPerson(env.senderId).name }),
            notice: 'undecryptable', noticeFor: env.senderId,
          };
          await d.upsert([m]);
          dispatch({ type: 'UPSERT_MESSAGE', message: m, now: now() });
        }
        void recover(env, code, s).catch((err) => log?.warn('e2ee_recover_failed', { errorCode: (err as Error).message }));
      }
      await d.markSeen(env.id);
    }
    ackLater(env.id);
    // an earlier one of this chat still waits: this one stays behind it in the inbox (replayInbox)
    if (p && !held.has(env.chatId)) await applySaved(item, p, s);
  }
  /** Apply an opened message. Until that worked it stays in the inbox and is tried again (replayInbox). */
  async function applySaved(env: InboxItem['env'], p: Payload, s: number) {
    try {
      await applyPayload(env, p, s);
      await (await ready(s)).db.inboxDone(env.id);
      oddApplies.delete(env.id);
    } catch (e) {
      check(s);
      log?.warn('e2ee_apply_failed', { errorCode: (e as Error).message });
      const odd = passing(e) ? 0 : (oddApplies.get(env.id) ?? 0) + 1;
      oddApplies.set(env.id, odd);
      if (odd >= MAX_ODD_APPLIES) return; // it's looked at again on the next connect, but holds up nothing
      held.add(env.chatId);
      ctx.retryLater();
    }
  }
  /** Messages opened earlier but not applied yet (the app closed, or we were offline). */
  function replayInbox(): Promise<void> {
    return inTurn(async () => {
      const s = session;
      const { db: d } = await ready(s);
      const waiting = await d.inbox();
      held.clear();
      for (const it of waiting) {
        if (now() - it.at > INBOX_KEEP_MS) await d.inboxDone(it.env.id);
        else if (!held.has(it.env.chatId)) await applySaved(it.env, it.payload, s);
      }
    });
  }
  /** A message I couldn't decrypt: drop the broken session and send a "resync" that rebuilds it (and re-asks for
   *  the group key). */
  async function recover(env: RelayMessageDTO, code: string, s: number) {
    if (code === 'bad_envelope') return;
    const k = `${env.chatId}|${env.senderId}`;
    if (now() - (lastResync.get(k) ?? 0) < 10 * 60_000) return;
    lastResync.set(k, now());
    // a group message whose group key I just don't have: our pairwise session is fine
    const pairwiseBroken = env.type !== 'group' || !['unknown_sender_key', 'bad_signature', 'too_many_skipped'].includes(code);
    if (pairwiseBroken) await (await ready(s)).e2ee.resetSession(env.senderId);
    await control(env.chatId, env.senderId, { t: 'resync', chatId: env.chatId }, undefined, s);
  }

  /** Received things are handled one at a time, in order. */
  const inTurn = (fn: () => Promise<void>) => {
    const s = session;
    const mine = (work: () => Promise<void>) => () => (s === session ? work() : undefined);
    queue = queue.then(mine(fn)).catch((e) => {
      log?.warn('e2ee_receive_failed', { errorCode: (e as Error).message });
      if (s !== session) return;
      // the phone's database failed: the server still has it, so ask again
      missed = true;
      ctx.retryLater();
    });
    queue = queue.then(mine(async () => { if (receipts.size) await flushReceipts(); })).catch(() => {});
    return queue;
  };
  const receive = (env: RelayMessageDTO) => inTurn(() => handleEnvelope(env));

  /** Everything that waited on the server while this phone was offline (one drain at a time). */
  function drainPending(): Promise<void> {
    if (draining) return draining;
    const s = session;
    const run = drainOnce(s).finally(() => { if (s === session) draining = undefined; });
    draining = run;
    return run;
  }
  async function drainOnce(s: number) {
    await ready(s);
    let after: number | undefined;
    for (let page = 0; page < 50; page++) {
      const r = await ctx.api.request<{ messages: RelayMessageDTO[]; hasMore: boolean }>('/relay/pending', { query: { limit: 200, ...(after ? { after } : {}) } });
      check(s);
      for (const env of r.messages) void receive(env);
      await queue;
      check(s);
      if (!r.hasMore || !r.messages.length) break;
      after = r.messages[r.messages.length - 1].seq;
    }
    await flushAcks();
  }

  /* ------------------------------ socket ------------------------------ */
  function attach(listen: (event: string, fn: (...args: never[]) => void) => void) {
    listen('relay:message', (env: RelayMessageDTO) => void receive(env));
    // their phone got the push while Vaanio was closed: ✓✓ now, the encrypted receipt follows when it opens
    listen('relay:delivered', (p: { chatId: ChatId; userId: UserId; messageIds: MessageId[] }) => {
      if (!p?.chatId || !p.userId || !Array.isArray(p.messageIds)) return;
      void inTurn(() => applyReceipt(p.chatId, asMe(p.userId, me()), p.messageIds.slice(0, 500), 'delivered'));
    });
    listen('keys:changed', (p: { userId: string }) => void ready().then(({ e2ee: x }) => x.refreshIdentity(p.userId)).catch(() => {}));
    listen('keys:low', () => void ready().then(({ e2ee: x }) => x.ensureKeys()).catch(() => {}));
  }

  async function catchUp() {
    missed = false;
    const s = session;
    await drainPending().catch((e) => {
      if (s !== session) return;
      log?.warn('e2ee_drain_failed', { errorCode: (e as Error).message });
      missed = true;
      ctx.retryLater();
    });
  }
  /** What waited for a better moment (called after a pause, while connected). */
  async function resume() {
    const s = session;
    if (missed) await catchUp();
    if (s === session && held.size) await replayInbox();
    if (s !== session) return;
    await flushControls().catch(() => {});
    if (s === session) await flushAcks();
  }

  async function onConnect() {
    const s = session;
    const { e2ee: x } = await ready(s);
    await x.ensureKeys().catch((e) => log?.warn('e2ee_keys_failed', e instanceof ApiError ? { status: e.status, errorCode: e.code } : { errorCode: (e as Error).message }));
    check(s);
    await catchUp();
    check(s);
    await replayInbox();
    check(s);
    await flushControls().catch(() => {});
    check(s);
    await flushAcks();
  }

  /** After the chat list loads: previews, lock labels, identity checks. */
  async function overlayChats() {
    const { e2ee: x, db: d } = await ready();
    const latest = new Map((await d.latestPerChat()).map((m) => [m.chatId, m]));
    const before = getState().chats;
    const sessions = new Map(await Promise.all(before.filter((c) => !c.isSelf && !c.e2ee && c.type === 'direct')
      .map(async (c) => [c.id, await x.hasSession(c.avatarId).catch(() => false)] as const)));
    // every chat is patched in one go (one redraw of the list, not one per chat)
    const s = getState();
    for (const c of s.chats) {
      const patch: Partial<Chat> = {};
      // the server never sees end-to-end encrypted (or self) messages' times: sort by what's on this phone
      const last = latest.get(c.id);
      if (last && last.createdAt > (c.lastActivity ?? 0)) patch.lastActivity = last.createdAt;
      if (!c.isSelf && !c.e2ee && (c.type === 'direct' ? sessions.get(c.id) : latest.has(c.id))) patch.e2ee = true;
      if (Object.keys(patch).length) dispatch({ type: 'UPDATE_CHAT', chatId: c.id, patch });
      // the preview is the newest message on this phone, even when an older one (e.g. unsent) is loaded
      if (last && !s.messages[c.id]?.some((m) => m.id === last.id || m.createdAt > last.createdAt)) dispatch({ type: 'PREPEND_MESSAGES', chatId: c.id, messages: [last], now: now() });
    }
    // everyone I share a chat or group with: catches reinstalls that happened while I was offline
    const peers = [...new Set(s.chats.filter((c) => !c.isSelf).flatMap((c) => (c.type === 'direct' ? [c.avatarId] : c.memberIds)))].filter((u) => u && u !== 'me' && u !== 'system');
    for (let i = 0; i < peers.length; i += 500) void x.checkIdentities(peers.slice(i, i + 500)).catch(() => {});
    void replayInbox();
  }

  /** read receipts being queued right now (two quick calls must not send them twice) */
  const receiptBusy = new Set<MessageId>();

  /* ------------------------------ commands ------------------------------ */
  return {
    start,
    attach,
    onConnect,
    announced,
    overlayChats,
    drainPending,
    /** offline cold start: the last chat list / call log / status feed / profile saved on this phone */
    async saveSnapshot(kind: SnapshotKind, value: unknown) {
      const { db: d } = await ready();
      await d.saveSnapshot(kind, JSON.stringify(value));
    },
    async loadSnapshot<T>(kind: SnapshotKind): Promise<T | null> {
      const { db: d } = await ready();
      const r = await d.loadSnapshot(kind);
      if (!r) return null;
      try {
        return JSON.parse(r.data) as T;
      } catch {
        return null;
      }
    },
    send: (m: Message) => void send(m),
    /** never send it (again): deleted, or its chat was cleared */
    cancel(m: Message) {
      cancelled.add(m.clientId ?? m.id);
      transfers.cancel(m.id);
    },
    resume,
    /** `apply` runs with counts that miss nothing: a message that comes in while they're read makes it read again. */
    async withUnreadCounts(apply: (counts: Record<ChatId, number>) => void) {
      const s = session;
      for (;;) {
        const seen = earlyCounts;
        await counting;
        const counts = await ready(s).then(({ db: d }) => d.unreadMap()).catch(() => ({}));
        check(s);
        if (seen === earlyCounts) return apply(counts);
      }
    },
    /** Group notices ("added Priya") that came while I was offline. */
    async saveNotices(list: Message[]) {
      const { db: d } = await ready();
      const quiet = list.filter((m) => !getState().messages[m.chatId]?.length);
      if (quiet.length) await d.upsert(quiet);
      for (const m of list) if (!quiet.includes(m)) dispatch({ type: 'UPSERT_MESSAGE', message: m, now: now() });
    },

    async loadMessages(chatId: ChatId) {
      const { db: d } = await ready();
      const r = await d.page(chatId, { limit: 100 });
      dispatch({ type: 'SET_MESSAGES', chatId, messages: r.messages, now: now() });
      dispatch({ type: 'SET_HISTORY', chatId, hasMore: r.hasMore, loading: false });
      // a view-once photo that was showing when the app was closed: its file goes now
      const seen = r.messages.filter((m) => m.viewOnce && m.opened && m.senderId !== 'me' && ctx.store?.localUri({ id: m.id, clientId: m.clientId }));
      if (seen.length) removeFiles(seen);
      for (const m of r.messages) if (m.senderId !== 'me' && m.media?.enc && !m.deleted && !m.opened) fetchMedia(m);
      // a self note whose tick animation was interrupted (app closed) finishes as read
      if (chatOf(chatId)?.isSelf) {
        for (const m of r.messages) if (m.senderId === 'me' && (m.status === 'sent' || m.status === 'delivered') && !selfTicks.has(m.id)) dispatch({ type: 'SET_STATUS', chatId, id: m.id, status: 'read' });
      }
    },
    /** The group's members loaded or changed: messages whose receipts are now complete get their ticks. */
    async recheckTicks(chatId: ChatId): Promise<void> {
      const { db: d } = await ready();
      for (const m of await d.withReceipts(chatId)) {
        await mutate(chatId, m.id, (x) => {
          const chat = chatOf(chatId);
          const next = chat && x.status ? groupTick(x, chat) : null;
          return next && rank(next) > rank(x.status) ? { ...x, status: next } : null;
        });
      }
    },
    /** Disappearing messages: delete expired rows and their media files from this phone, hide them, and bring each
     *  affected chat's preview back to the newest message that's still here. Returns how many went. */
    async purgeExpired(): Promise<number> {
      const { db: d } = await ready();
      const gone = await d.purgeExpired();
      dispatch({ type: 'EXPIRE', now: now() });
      if (!gone.length) return 0;
      // disappeared messages leave their notifications too
      for (const chatId of new Set(gone.map((g) => g.chatId))) notifyLines.changed(chatId, gone.filter((g) => g.chatId === chatId).map((g) => g.id), null);
      const files = gone.filter((g) => g.hadMedia);
      if (files.length) await ctx.store?.removeForMessages?.(files).catch(() => 0);
      // unread ones that went are no longer unread
      for (const chatId of new Set(gone.filter((g) => g.unread).map((g) => g.chatId))) {
        const left = await d.unreadLeft(chatId);
        const unread = chatOf(chatId)?.unread ?? 0;
        const next = Math.min(unread, Math.max(left, unread - gone.filter((g) => g.unread && g.chatId === chatId).length));
        if (next !== unread) dispatch({ type: 'UPDATE_CHAT', chatId, patch: { unread: next } });
      }
      const latest = new Map((await d.latestPerChat()).map((m) => [m.chatId, m]));
      for (const chatId of new Set(gone.map((g) => g.chatId))) {
        const left = latest.get(chatId);
        if (left && !getState().messages[chatId]?.some((m) => m.kind !== 'system')) dispatch({ type: 'SET_MESSAGES', chatId, messages: [left], now: now() });
      }
      return gone.length;
    },
    /** Chat history › Export chat: every message of a chat on this phone, oldest first */
    async allMessages(chatId: ChatId): Promise<Message[]> {
      const { db: d } = await ready();
      const out: Message[] = [];
      let first: Message | undefined;
      for (let i = 0; i < 200; i++) { // up to 100 000 messages
        const r = await d.page(chatId, { before: first?.createdAt, beforeId: first?.id, limit: 500 });
        out.unshift(...r.messages);
        if (!r.hasMore || !r.messages.length) break;
        first = r.messages[0];
      }
      return out;
    },
    /** the soonest expiry stored on this phone (schedules the next purge) */
    nextExpiry: async () => (await ready()).db.nextExpiry(),
    async loadOlder(chatId: ChatId) {
      const h = getState().history[chatId];
      if (!h?.hasMore || h.loading) return;
      const oldest = (getState().messages[chatId] ?? [])[0];
      if (!oldest) return;
      dispatch({ type: 'SET_HISTORY', chatId, loading: true });
      try {
        const { db: d } = await ready();
        const r = await d.page(chatId, { before: oldest.createdAt, beforeId: oldest.id, limit: 100 });
        dispatch({ type: 'PREPEND_MESSAGES', chatId, messages: r.messages, now: now() });
        dispatch({ type: 'SET_HISTORY', chatId, hasMore: r.hasMore, loading: false });
      } catch (e) {
        dispatch({ type: 'SET_HISTORY', chatId, loading: false });
        throw e;
      }
    },
    /** Search in one chat: its whole history on this phone, newest first */
    async searchChat(chatId: ChatId, query: string): Promise<Message[]> {
      const term = query.trim();
      return term ? (await ready()).db.searchChat(chatId, term) : [];
    },
    /** Every photo, video, voice note, file and link of a chat on this phone, newest first */
    async chatMedia(chatId: ChatId): Promise<Message[]> {
      return (await (await ready()).db.chatMedia(chatId)).filter((m) => m.media || linksIn(m.text).length || linksIn(m.caption).length);
    },
    /** Load the history back to this message (and a little before it). False when it isn't on this phone. The open chat
     *  is one list without gaps, so a message too far back isn't loaded: a small phone would run out of memory. */
    async loadUntil(chatId: ChatId, id: MessageId): Promise<boolean | 'too_far'> {
      if (stateMsg(chatId, id)) return true;
      const { db: d } = await ready();
      const m = await d.get(chatId, id);
      if (!m) return false;
      if ((await d.countSince(chatId, m.createdAt)) > MAX_JUMP) return 'too_far';
      const [before, after] = await Promise.all([d.page(chatId, { before: m.createdAt, beforeId: m.id, limit: 30 }), d.since(chatId, m.createdAt)]);
      dispatch({ type: 'PREPEND_MESSAGES', chatId, messages: [...before.messages, ...after], now: now() });
      dispatch({ type: 'SET_HISTORY', chatId, hasMore: before.hasMore, loading: false });
      return true;
    },

    /** Scheduled message: uploaded and encrypted now, the server keeps the ciphertext and relays it at `sendAt`.
     *  My group key isn't marked as handed over: until then my live messages carry it too. */
    async schedule(given: Message, sendAt: number): Promise<{ id: string; recipients: UserId[]; media?: Message['media']; expiresAt?: number }> {
      const s = session;
      const chat = chatOf(given.chatId);
      if (!chat || chat.isSelf) throw new ApiError(0, 'unavailable', t('msgExtras.cantScheduleHere'));
      await ready(s);
      const clientId = given.clientId ?? given.id;
      let media = given.media;
      if (media && !media.url && media.localUri) {
        const known = media.size ?? (await deps.files.size?.(media.localUri).catch(() => undefined));
        if (known !== undefined && known > MAX_ENCRYPTED_MEDIA_BYTES) throw new ApiError(0, 'too_large', t('msgExtras.fileTooBig', { size: '32 MB' }));
        let source = media.localUri;
        if (ctx.store) source = await withTimeout(ctx.store.saveSent({ clientId, chatId: given.chatId, localUri: media.localUri, mimeType: media.mimeType, fileName: media.fileName }), STEP_TIMEOUT_MS).catch(() => media!.localUri!);
        const plain = await withTimeout(deps.files.read(source), STEP_TIMEOUT_MS, 'read_timeout');
        if (plain.length > MAX_ENCRYPTED_MEDIA_BYTES) throw new ApiError(0, 'too_large', t('msgExtras.fileTooBig', { size: '32 MB' }));
        const enc = encryptMedia(plain);
        const ups: { url: string; key: string }[] = [];
        for (const [i, part] of splitBlob(enc.blob).entries()) {
          const tmp = await withTimeout(deps.files.writeTemp(part, `${clientId}.${i}.enc`), STEP_TIMEOUT_MS, 'write_timeout');
          try {
            check(s);
            ups.push(await ctx.uploadFile(tmp, ENC_MIME, 'message'));
          } finally {
            void deps.files.remove(tmp).catch(() => {});
          }
        }
        check(s);
        const [up, ...more] = ups;
        const parts = more.length ? more.map((x) => ({ url: x.url, storageKey: x.key })) : undefined;
        media = { ...media, localUri: source, url: up.url, key: up.key, size: plain.length, enc: { key: enc.key, iv: enc.iv, sha256: enc.sha256, parts } };
      }
      // it carries the time it goes out, and the chat's disappearing timer as it is now
      const m = stampExpiry({ ...given, createdAt: sendAt, expiresAt: undefined }, chat.disappearingSeconds);
      const payload = payloadOf(m, chat, media);
      const envelopes = await encryptForChat(chat, payload, s);
      if (!envelopes.length) throw new ApiError(0, 'no_recipients', t('msgExtras.couldntEncrypt'));
      const r = await ctx.api.request<{ id: string }>('/scheduled-messages', {
        method: 'POST',
        // an admin's @everyone notifies like a live one (same rule as payloadOf)
        body: { chatId: m.chatId, messageId: m.id, sendAt: new Date(sendAt).toISOString(), ...packGroup(envelopes), mediaKeys: storageKeys(media), ...(payload.t === 'msg' && payload.everyone ? { notify: { kind: 'everyone' } } : {}) },
      });
      check(s);
      return { id: r.id, recipients: envelopes.map((e) => asMe(e.to, me())), media, expiresAt: m.expiresAt };
    },
    /** A scheduled message went out (or I'm told late): it joins the chat as sent. */
    async scheduledSent(m: Message, at: number) {
      const s = session;
      const { db: d } = await ready(s);
      if (stateMsg(m.chatId, m.id) || (await d.get(m.chatId, m.id))) return;
      const sent: Message = { ...m, createdAt: at, status: 'sent', server: true, local: true, statusAt: { sent: at } };
      confirmed.add(m.id);
      await d.upsert([sent]);
      check(s);
      dispatch({ type: 'UPSERT_MESSAGE', message: sent, now: now() });
      markE2ee(m.chatId);
    },

    /** Read receipts go to each sender, encrypted (only when read receipts are on). Taken from the phone's database:
     *  the chat's history may still be loading when it opens. */
    async markRead(chatId: ChatId): Promise<void> {
      const chat = chatOf(chatId);
      if (!chat || chat.isSelf) return;
      // a message request: no read receipts until it's accepted
      if (isRequest(chatId)) return;
      const s = session;
      const { db: d } = await ready(s);
      for (;;) {
        const fresh = (await d.withoutReadReceipt(chatId)).filter((m) => !receiptBusy.has(m.id));
        if (!fresh.length) return;
        for (const m of fresh) receiptBusy.add(m.id);
        try {
          // read receipts off: none for 1-to-1 chats; groups always get them (WhatsApp)
          if (sendsReadReceipt(getState().settings.readReceipts, chat.type)) {
            const bySender = new Map<UserId, MessageId[]>();
            for (const m of fresh) bySender.set(m.senderId, [...(bySender.get(m.senderId) ?? []), m.id]);
            for (const [to, ids] of bySender) await control(chatId, real(to), { t: 'receipt', chatId, ids, status: 'read' }, undefined, s);
          }
          await d.setReadReceiptSent(chatId, fresh.map((m) => m.id));
        } finally {
          for (const m of fresh) receiptBusy.delete(m.id);
        }
      }
    },
    /** Keep in chat / un-keep: here at once, then to everyone in the chat */
    async keep(chatId: ChatId, id: MessageId, keep: boolean): Promise<boolean> {
      const chat = chatOf(chatId);
      const cur = stateMsg(chatId, id);
      if (!chat || !cur) return false;
      if (!keep && !mayUnkeep(cur, 'me', (chat.adminIds ?? []).includes('me'))) return false;
      const s = session;
      if (!(await mutate(chatId, id, (m) => applyKeep(m, 'me', keep, now()), s))) return false;
      if (!chat.isSelf) await control(chatId, 'chat', { t: 'keep', chatId, id, keep }, undefined, s);
      return true;
    },
    react: (chatId: ChatId, id: MessageId, emoji: string, mine: string | undefined) =>
 control(chatId, 'chat', { t: 'reaction', chatId, id, emoji: mine === emoji ? null : emoji }),
    async edit(chatId: ChatId, id: MessageId, text: string) {
      const before = stateMsg(chatId, id);
      const key = before?.clientId ?? id;
      // still waiting here: it goes out with the new text
      if (before && !before.server && !emitted.has(key) && !sending.has(key)) return;
      await control(chatId, 'chat', { t: 'edit', chatId, id, text }, before);
    },
    async deleteMessage(chatId: ChatId, m: Message, forEveryone: boolean) {
      if (!m.server) {
        const key = m.clientId ?? m.id;
        cancelled.add(key); // never sent: it simply never leaves the phone
        transfers.cancel(m.id);
        removeFiles([{ id: m.id, clientId: m.clientId }]);
        // it may have got out before the answer was lost
        if (m.senderId === 'me' && emitted.has(key) && !chatOf(chatId)?.isSelf) await control(chatId, 'chat', { t: 'delete', chatId, id: m.id });
        return;
      }
      // the file stays until the others have been told (a refused delete brings the message back)
      // someone else's message: a group admin / moderator (the other phones check the role)
      if (forEveryone && (m.senderId === 'me' || chatOf(chatId)?.type === 'group') && !chatOf(chatId)?.isSelf) await control(chatId, 'chat', { t: 'delete', chatId, id: m.id }, m);
      else removeFiles([{ id: m.id, clientId: m.clientId }]);
    },
    /** Delete for me, for a message that is only in this phone's database */
    async deleteStored(chatId: ChatId, id: MessageId) {
      const { db: d } = await ready();
      const m = await d.get(chatId, id);
      if (!m) return;
      await d.remove(chatId, [id]);
      removeFiles([{ id: m.id, clientId: m.clientId }]);
    },
    async starStored(chatId: ChatId, id: MessageId) {
      const { db: d } = await ready();
      const m = await d.get(chatId, id);
      if (m && !m.deleted) await d.upsert([{ ...m, starred: !m.starred }]);
    },
    /** A chat was cleared or deleted: its files leave this phone too (starred ones stay when asked). */
    async removeChatFiles(chatId: ChatId, keepStarred: boolean) {
      const keep = keepStarred ? (await (await ready()).db.starred()).filter((m) => m.chatId === chatId) : [];
      await ctx.store?.removeForChat?.(chatId, keep);
    },
    vote(chatId: ChatId, id: MessageId, optionId: string) {
      const poll = stateMsg(chatId, id)?.poll;
      const optionIds = poll ? nextVote(poll, optionId) : [optionId];
      return control(chatId, 'chat', { t: 'vote', chatId, id, optionIds });
    },

    /** Forward = send again, end-to-end encrypted, from this phone's copy (files get a fresh key). */
    forward(sources: Message[], chatIds: ChatId[]): boolean {
      let sent = 0;
      for (const chatId of chatIds) {
        for (const s of sources) {
          const local = s.media ? ctx.store?.localUri({ id: s.id, clientId: s.clientId, url: s.media.url }) ?? s.media.localUri : undefined;
          if (s.media && !local) continue;
          const id = newId('f');
          const copy: Message = {
            id, clientId: id, chatId, senderId: 'me', kind: s.kind, text: s.text, caption: s.caption, durationSec: s.durationSec,
            media: s.media ? { localUri: local, mimeType: s.media.mimeType, fileName: s.media.fileName, width: s.media.width, height: s.media.height, durationSec: s.media.durationSec, thumb: s.media.thumb, gif: s.media.gif } : undefined,
            contact: s.contact, location: s.location, sticker: s.sticker, linkPreview: s.linkPreview,
            forwarded: true, createdAt: now(), status: 'pending', local: true,
          };
          dispatch({ type: 'ADD_MESSAGE', message: copy });
          void send(copy);
          sent++;
        }
      }
      if (!sent) ctx.toast(t('store.forwardFilesNotOnPhone'));
      return sent > 0;
    },

    ackDownloaded(messageId: string) {
      let keys = mediaKeys.get(messageId);
      if (!keys) {
        // downloaded by the chat screen rather than on arrival: find the message
        for (const list of Object.values(getState().messages)) {
          const m = list.find((x) => x.id === messageId);
          if (m?.media?.enc && m.media.key) { keys = storageKeys(m.media); break; }
        }
      }
      if (!keys) return;
      mediaKeys.delete(messageId);
      void ctx.emitWithAck('relay:media-downloaded', { keys }).catch(() => {});
    },

    /* security codes */
    safetyNumber: async (userId: UserId) => (await ready()).e2ee.safetyNumberWith(userId),
    isVerified: async (userId: UserId) => (await ready()).e2ee.isVerified(userId),
    setVerified: async (userId: UserId, v: boolean) => (await ready()).e2ee.setVerified(userId, v),
    /** Starred messages screen: every starred message on this phone, not only the chats loaded right now */
    starred: async (): Promise<Message[]> => (await ready()).db.starred(),
    /** Keep in chat: a chat's kept messages on this phone, newest first */
    kept: async (chatId: ChatId): Promise<Message[]> => (await ready()).db.kept(chatId),
    /** star / unstar a message that may not be loaded on screen (saved on this phone) */
    setStarred: (chatId: ChatId, id: MessageId, starred: boolean) =>
      mutate(chatId, id, (m) => (m.deleted || !!m.starred === starred ? null : { ...m, starred })),
    /** local search across the whole history on this phone */
    search: async (term: string) => (await ready()).db.search(term),
    /** local search with a type filter (photos, links…) — Chats › Search pills */
    browse: async (opts: Parameters<MessageDb['browse']>[0]) => (await ready()).db.browse(opts),
    get db() { return db; },
    get e2ee() { return e2ee; },

    stop() {
      session++;
      for (const c of uploads) c.abort();
      uploads.clear();
      for (const id of downloads) ctx.store?.cancelReceive?.(id);
      downloads.clear();
      slowTimers.forEach((t) => clearTimeout(t));
      slowTimers.clear();
      slowMode.clear();
      held.clear();
      oddApplies.clear();
      receiptBusy.clear();
      flushing = undefined;
      again = false;
      draining = undefined;
      missed = false;
      counting = Promise.resolve();
      queue = Promise.resolve();
      emitted.clear();
      confirmed.clear();
      oddFailures.clear();
      chatWaits.clear();
      awaited.clear();
      admins.clear();
      lastPosted.clear();
      skew = -Infinity;
      opened = undefined;
      gate = deferred();
      e2ee = undefined;
      db = undefined;
      acks.clear();
      receipts.clear();
      sending.clear();
      cancelled.clear();
      mediaKeys.clear();
      lastResync.clear();
      selfTicks.forEach((cancel) => cancel());
      selfTicks.clear();
      ackBusy = false;
    },
  };
}
export type SecureCtxIncoming = NonNullable<Ctx['onIncoming']>;
