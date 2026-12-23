/** End-to-end encrypted messaging for live mode. The server is an untrusted relay: it only ever sees opaque
 *  envelopes and deletes each one when this phone ACKs it. */
import type { Dispatch } from 'react';
import { getPerson } from '@/data/people';
import type { Chat, ChatId, Message, MessageId, UserId } from '@/data/types';
import type { E2ee, IdentityEvent } from '@/lib/e2ee/client';
import { decryptMedia, encryptMedia, MAX_ENCRYPTED_MEDIA_BYTES } from '@/lib/e2ee/media';
import type { ContentKind, Payload, WireEnvelope } from '@/lib/e2ee/protocol';
import type { Logger } from '@/lib/logger';
import type { MediaStore } from '@/lib/storage/mediaStore';
import type { MessageDb, SnapshotKind } from '@/lib/storage/messageDb';
import { ApiError, type ApiClient } from '@/services/api/client';
import { asMe } from '@/services/api/mappers';
import { tombstoned, withReaction, type Action, type AppState } from './reducer';
import { runSelfTicks } from './selfTicks';
import { transfers, withTimeout } from '@/lib/transfers';
import { ttlOf } from '@/lib/disappearing';
import { autoDownloadAllowed } from '@/lib/dataSettingsCore';
import { DELETE_FOR_EVERYONE_MS, EDIT_WINDOW_MS } from '@/lib/selection';
import { sendsReadReceipt, shownReceipt } from '@/lib/privacyCore';
import { nextVote } from '@/lib/polls';

/** Reading / saving / writing one file on the phone must finish within this. */
const STEP_TIMEOUT_MS = 60_000;

/** clock drift / short queue allowance on the edit & delete windows */
export const CONTROL_SLACK_MS = 2 * 60_000;

export interface RelayMessageDTO { id: string; messageId: string; senderId: string; chatId: string; type: 'prekey' | 'msg' | 'group'; body: string; createdAt: string; seq?: number }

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
  store?: Pick<MediaStore, 'saveSent' | 'ensureReceived' | 'removeForMessage' | 'localUri'> & Partial<Pick<MediaStore, 'removeForMessages'>>;
  uploadFile: (uri: string, mimeType: string, purpose: 'message', opts?: { onProgress?: (p: number) => void; signal?: AbortSignal }) => Promise<{ url: string; key: string; size: number }>;
  reloadChatsSoon: () => void;
  /** a NEW received photo / video finished downloading (Settings › Chats › Media visibility copies it to the gallery) */
  onMediaReceived?: (m: Message, fileUri: string) => void;
  /** a new message for me, or someone reacted to my message (notifications, conversation tone) */
  onIncoming?: (e: { kind: 'message' | 'reaction'; chatId: ChatId; from: UserId; message: Message; emoji?: string }) => void;
  /** group members (fresh from the server), mapped to 'me' for me */
  loadGroupInfo: (chatId: ChatId) => Promise<UserId[]>;
}

const ENC_MIME = 'application/octet-stream';
const KIND_OF: Record<string, ContentKind> = { text: 'text', image: 'image', video: 'video', voice: 'voice', document: 'document', poll: 'poll' };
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
  /** message id → storage key of its encrypted blob (for the "downloaded" ACK) */
  const mediaKeys = new Map<string, string>();
  /** "chat|sender" → when I last asked them to resync (at most every 10 minutes) */
  const lastResync = new Map<string, number>();
  let draining: Promise<void> | undefined;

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
    for (const c of chats) {
      const m: Message = {
        id: newId('sec'), chatId: c.id, senderId: 'system', kind: 'system', createdAt: now(), server: true,
        text: `Your security code with ${name} changed. Tap to verify.`, notice: 'security_code_changed', noticeFor: e.userId,
      };
      void db?.upsert([m]).catch(() => {});
      dispatch({ type: 'UPSERT_MESSAGE', message: m, now: now() });
    }
    log?.event('e2ee_identity_changed');
  }

  /** Sign-in finished: open this account's keys + database, bring back the offline queue. */
  function start(myId: string) {
    opened ??= (async () => {
      const r = await deps.open(myId, { onIdentityChanged });
      e2ee = r.e2ee;
      db = r.db;
      db.setOwner(myId);
      for (const m of await db.pendingOutbox()) dispatch({ type: 'ADD_MESSAGE', message: { ...m, local: true } });
      void db.pruneSeen(now() - 45 * 86_400_000).catch(() => {});
    })();
    opened.then(gate.resolve, (e) => { opened = undefined; log?.error('e2ee_open_failed', { errorCode: (e as Error).message }); });
    return opened;
  }
  const ready = async () => {
    await (opened ?? gate.promise);
    if (!e2ee || !db) await gate.promise;
    return { e2ee: e2ee!, db: db! };
  };

  /* ------------------------------ encryption helpers ------------------------------ */
  async function membersOf(chat: Chat): Promise<UserId[]> {
    let members = chat.memberIds.filter((m) => m !== 'me');
    if (!members.length) members = (await ctx.loadGroupInfo(chat.id)).filter((m) => m !== 'me');
    return members;
  }
  async function encryptForChat(chat: Chat, payload: Payload): Promise<WireEnvelope[]> {
    const { e2ee: x } = await ready();
    if (chat.type === 'group') {
      const members = await membersOf(chat);
      return members.length ? x.encryptGroup(chat.id, members, payload) : [];
    }
    return [await x.encryptDirect(chat.avatarId, payload)];
  }
  const markE2ee = (chatId: ChatId) => {
    const c = chatOf(chatId);
    if (c && !c.e2ee && !c.isSelf) dispatch({ type: 'UPDATE_CHAT', chatId, patch: { e2ee: true } });
  };

  const messageIn = (chatId: ChatId, id: string) => getState().messages[chatId]?.find((x) => x.id === id);

  /* ------------------------------ sending ------------------------------ */
  /** automatic retries after the server said "rate_limited", per message */
  const rateWaits = new Map<string, number>();
  const MAX_RATE_RETRIES = 3;
  async function send(m: Message) {
    const clientId = m.clientId ?? m.id;
    if (cancelled.has(clientId) || sending.has(clientId)) return;
    const chat = chatOf(m.chatId);
    if (!chat) {
      // the chat list is still catching up (a chat created a moment ago): reload it and try again
      const tries = (chatWaits.get(clientId) ?? 0) + 1;
      chatWaits.set(clientId, tries);
      if (tries <= 5) {
        ctx.reloadChatsSoon();
        setTimeout(() => void send(m), 600 * tries);
      }
      return;
    }
    chatWaits.delete(clientId);
    if (chat.isSelf) return sendToSelf(m);
    if (!ctx.getSocket()?.connected) return;
    sending.add(clientId);
    try {
      let media = m.media;
      if (media && !media.url && media.localUri) {
        // too big to encrypt in memory: refuse before reading anything (no out-of-memory on old phones)
        const known = media.size ?? (await deps.files.size?.(media.localUri).catch(() => undefined));
        if (known !== undefined && known > MAX_ENCRYPTED_MEDIA_BYTES) {
          dispatch({ type: 'DELETE', chatId: m.chatId, id: m.id, forEveryone: false });
          ctx.toast('Files can be up to 32 MB');
          return;
        }
        // the bubble's loader lives exactly as long as this block (✕ cancels it); every step is bounded,
        // so a photo can never spin forever — any failure ends as "failed" with Retry
        const ctrl = new AbortController();
        transfers.start(m.id, { cancel: () => ctrl.abort() });
        const stop = () => { if (ctrl.signal.aborted) throw new ApiError(0, 'cancelled', 'Upload cancelled'); };
        let up: { url: string; key: string };
        let enc: ReturnType<typeof encryptMedia>;
        let plain: Uint8Array;
        try {
          // keep my own copy (plaintext, private PingUp/ folder), then encrypt → upload only the .enc blob
          let source = media.localUri;
          if (ctx.store) source = await withTimeout(ctx.store.saveSent({ clientId, chatId: m.chatId, localUri: media.localUri, mimeType: media.mimeType, fileName: media.fileName }), STEP_TIMEOUT_MS).catch(() => media!.localUri!);
          stop();
          plain = await withTimeout(deps.files.read(source), STEP_TIMEOUT_MS, 'read_timeout');
          if (plain.length > MAX_ENCRYPTED_MEDIA_BYTES) {
            dispatch({ type: 'DELETE', chatId: m.chatId, id: m.id, forEveryone: false });
            ctx.toast('Files can be up to 32 MB');
            return;
          }
          stop();
          enc = encryptMedia(plain);
          const tmp = await withTimeout(deps.files.writeTemp(enc.blob, `${clientId}.enc`), STEP_TIMEOUT_MS, 'write_timeout');
          try {
            stop();
            up = await ctx.uploadFile(tmp, ENC_MIME, 'message', { onProgress: (p) => transfers.progress(m.id, p), signal: ctrl.signal });
          } finally {
            void deps.files.remove(tmp).catch(() => {});
          }
        } finally {
          transfers.end(m.id);
        }
        media = { ...media, url: up.url, key: up.key, size: plain.length, enc: { key: enc.key, iv: enc.iv, sha256: enc.sha256 } };
        if (cancelled.has(clientId)) return;
        dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { media, failed: undefined } });
      }
      const payload: Payload = {
        t: 'msg', chatId: m.chatId, id: m.id, kind: KIND_OF[m.kind] ?? 'text', at: m.createdAt,
        text: m.kind === 'text' ? m.text : undefined,
        caption: m.caption || undefined,
        durationSec: m.durationSec,
        forwarded: m.forwarded || undefined,
        viewOnce: ((m.kind === 'image' || m.kind === 'video') && m.viewOnce) || undefined,
        replyTo: m.replyTo ? { id: m.replyTo.id, senderId: real(m.replyTo.senderId), text: m.replyTo.text.slice(0, 400), kind: m.replyTo.kind } : undefined,
        poll: m.poll ? { question: m.poll.question, options: m.poll.options.map((o) => ({ id: o.id, text: o.text })), multi: m.poll.multi || undefined } : undefined,
        ttl: ttlOf(m),
        media: media?.url && media.enc
          ? {
              url: media.url, storageKey: media.key, key: media.enc.key, iv: media.enc.iv, sha256: media.enc.sha256, mimeType: media.mimeType,
              size: media.size ?? 0, fileName: media.fileName, width: media.width, height: media.height, durationSec: media.durationSec,
              thumb: media.thumb, gif: media.gif || undefined,
            }
          : undefined,
      };
      const envelopes = await encryptForChat(chat, payload);
      if (!envelopes.length) {
        // nobody to deliver to yet (no encryption session): don't leave it pending silently —
        // text and media alike end as "failed" with a Retry
        dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { failed: true } });
        return;
      }
      if (cancelled.has(clientId)) return;
      const ack = await ctx.emitWithAck<{ accepted: number; rejected: string[] }>('relay:send', {
        chatId: m.chatId, messageId: m.id, ...packGroup(envelopes), mediaKeys: media?.key ? [media.key] : undefined,
      });
      if (ack.ok) {
        rateWaits.delete(clientId);
        dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { server: true, failed: undefined } });
        dispatch({ type: 'SET_STATUS', chatId: m.chatId, id: m.id, status: 'sent' });
        markE2ee(m.chatId);
        if (ack.data.rejected.length && chat.type === 'group') {
          // someone left: refresh members; the next message rotates my sender key
          const members = await ctx.loadGroupInfo(chat.id).catch(() => null);
          if (members) await (await ready()).e2ee.membersChanged(chat.id, members.filter((x) => x !== 'me'));
        }
      } else if (ack.error.code === 'rate_limited') {
        // sending too fast: try again by itself a few times (3 s, 6 s, 12 s), then show Retry
        const tries = (rateWaits.get(clientId) ?? 0) + 1;
        rateWaits.set(clientId, tries);
        if (tries <= MAX_RATE_RETRIES) setTimeout(() => void send(messageIn(m.chatId, m.id) ?? m), 3000 * 2 ** (tries - 1));
        else {
          rateWaits.delete(clientId);
          dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { failed: true } });
        }
      } else {
        dispatch({ type: 'DELETE', chatId: m.chatId, id: m.id, forEveryone: false });
        ctx.toast(ack.error.message);
      }
    } catch (e) {
      // offline / timed out: stays queued (🕓) and goes out on the next reconnect
      log?.warn('e2ee_send_failed', e instanceof ApiError ? { status: e.status, errorCode: e.code } : { errorCode: (e as Error).message });
      const uploading = !!m.media && !chatOf(m.chatId)?.isSelf && !messageIn(m.chatId, m.id)?.media?.url;
      if (uploading) {
        // a photo / file that couldn't be encrypted or uploaded: keep it (and the phone's copy) with a Retry
        dispatch({ type: 'PATCH_MESSAGE', chatId: m.chatId, id: m.id, patch: { failed: true } });
      } else if (e instanceof ApiError && !e.isNetwork && e.status >= 400 && e.status < 500 && e.status !== 429) {
        dispatch({ type: 'DELETE', chatId: m.chatId, id: m.id, forEveryone: false });
        ctx.toast(e.message);
      }
    } finally {
      sending.delete(clientId);
    }
  }

  /** "Message yourself": nothing is uploaded or relayed — it's saved on this phone only. */
  async function sendToSelf(m: Message) {
    const clientId = m.clientId ?? m.id;
    if (selfTicks.has(m.id)) return;
    const saved = (async () => {
      let media = m.media;
      if (media?.localUri && ctx.store) {
        const copy = await ctx.store.saveSent({ clientId, chatId: m.chatId, localUri: media.localUri, mimeType: media.mimeType, fileName: media.fileName }).catch(() => undefined);
        if (copy) media = { ...media, localUri: copy };
      }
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
  async function control(chatId: ChatId, target: 'chat' | UserId, payload: Payload) {
    const { db: d } = await ready();
    await d.queueControl({ id: newId('c'), chatId, target, payload, createdAt: now() });
    void flushControls();
  }
  function flushControls(): Promise<void> {
    if (flushing) {
      again = true;
      return flushing;
    }
    again = false;
    flushing = (async () => {
      try {
        const { e2ee: x, db: d } = await ready();
        for (const c of await d.controls()) {
          if (!ctx.getSocket()?.connected) return;
          const chat = chatOf(c.chatId);
          if (chat?.isSelf) { await d.dropControl(c.id); continue; }
          if (!chat && c.target === 'chat') {
            // chat list still loading (just reconnected): keep it for the next flush, unless it's stale
            if (now() - c.createdAt > 7 * 86_400_000) await d.dropControl(c.id);
            continue;
          }
          let envelopes: WireEnvelope[];
          try {
            envelopes = c.target === 'chat' ? await encryptForChat(chat!, c.payload) : [await x.encryptDirect(c.target, c.payload)];
          } catch (e) {
            log?.warn('e2ee_control_encrypt_failed', { errorCode: (e as Error).message });
            if (!(e instanceof ApiError && e.isNetwork)) await d.dropControl(c.id);
            continue;
          }
          if (!envelopes.length) { await d.dropControl(c.id); continue; }
          // a reaction to someone's message: the server may push "reacted to your message" to its author (no emoji, no content)
          const author = c.payload.t === 'reaction' && c.payload.emoji ? stateMsg(c.chatId, c.payload.id)?.senderId : undefined;
          const notify = author && author !== 'me' && author !== 'system' ? { kind: 'reaction' as const, to: author } : undefined;
          const ack = await ctx.emitWithAck('relay:send', { chatId: c.chatId, messageId: c.id, ...packGroup(envelopes), control: true, ...(notify ? { notify } : {}) }).catch(() => null);
          if (!ack) return; // offline: retried on the next connect
          if (ack.ok || ack.error.code !== 'rate_limited') await d.dropControl(c.id);
        }
      } finally {
        flushing = undefined;
        if (again && ctx.getSocket()?.connected) void flushControls();
      }
    })();
    return flushing;
  }

  /* ------------------------------ receiving ------------------------------ */
  let queue: Promise<void> = Promise.resolve();
  const acks = new Set<string>();
  let ackTimer: ReturnType<typeof setTimeout> | undefined;
  const receipts = new Map<string, { chatId: ChatId; to: UserId; ids: Set<MessageId> }>();

  async function flushAcks() {
    ackTimer = undefined;
    if (!acks.size || !ctx.getSocket()?.connected) return;
    const ids = [...acks].slice(0, 500);
    const r = await ctx.emitWithAck('message:ack', { ids }).catch(() => null);
    if (r?.ok) for (const id of ids) acks.delete(id);
    if (acks.size && r?.ok) ackTimer = setTimeout(() => void flushAcks(), 20);
  }
  /** ACK = "decrypted and saved on this phone" → the server deletes its copy */
  const ackLater = (id: string) => {
    acks.add(id);
    ackTimer ??= setTimeout(() => void flushAcks(), 40);
  };
  function queueReceipt(chatId: ChatId, to: UserId, id: MessageId) {
    const k = `${chatId}|${to}`;
    const r = receipts.get(k) ?? { chatId, to, ids: new Set<MessageId>() };
    r.ids.add(id);
    receipts.set(k, r);
  }
  async function flushReceipts() {
    const all = [...receipts.values()];
    receipts.clear();
    for (const r of all) await control(r.chatId, r.to, { t: 'receipt', chatId: r.chatId, ids: [...r.ids].slice(0, 500), status: 'delivered' });
  }

  async function mutate(chatId: ChatId, id: MessageId, fn: (m: Message) => Message | null) {
    const { db: d } = await ready();
    const inState = stateMsg(chatId, id);
    const cur = inState ?? (await d.get(chatId, id));
    if (!cur) return;
    const next = fn(cur);
    if (!next || next === cur) return;
    await d.upsert([next]);
    if (inState) dispatch({ type: 'PATCH_MESSAGE', chatId, id, patch: next });
  }

  /** `fresh`: a message that just arrived (history re-opened later never goes to the gallery again) */
  function fetchMedia(m: Message, fresh = false) {
    const media = m.media;
    if (!ctx.store || !media?.url || !media.enc) return;
    if (media.key) mediaKeys.set(m.id, media.key);
    // Settings › Storage and data › Media auto-download (otherwise the bubble shows ↓)
    if (!autoDownloadAllowed(media.mimeType)) return;
    const enc = media.enc;
    void ctx.store.ensureReceived({ messageId: m.id, chatId: m.chatId, url: media.url, mimeType: media.mimeType, fileName: media.fileName, decrypt: (blob) => decryptMedia(blob, enc) })
      .then((uri) => { if (fresh && uri) ctx.onMediaReceived?.(m, uri); })
      .catch(() => undefined);
  }

  /** Was this edit / delete relayed within `windowMs` of the message it changes? (2 min slack for clocks / queues) */
  function withinWindow(env: RelayMessageDTO, m: Message, windowMs: number) {
    const at = Date.parse(env.createdAt);
    if (!Number.isFinite(at) || !m.createdAt) return true;
    return at - m.createdAt <= windowMs + CONTROL_SLACK_MS;
  }

  async function applyPayload(env: RelayMessageDTO, p: Payload) {
    const from = asMe(env.senderId, me());
    const chatId = env.chatId;
    switch (p.t) {
      case 'msg': {
        if (from === 'me') return;
        const chat = chatOf(chatId);
        // "only admins can send": the server can't tell a message from a reaction, so every phone checks
        if (chat?.type === 'group' && chat.adminOnlyMessages && !(chat.adminIds ?? []).includes(from)) {
          log?.warn('e2ee_admin_only_dropped');
          return;
        }
        const { db: d } = await ready();
        if (stateMsg(chatId, p.id) || (await d.get(chatId, p.id))) return; // already have it
        const relayAt = Date.parse(env.createdAt) || now();
        const createdAt = Math.max(0, Math.min(p.at, relayAt + 60_000));
        const expiresAt = p.ttl ? createdAt + p.ttl * 1000 : undefined;
        if (expiresAt && expiresAt <= now()) return; // arrived after it already disappeared: never shown or saved
        const m: Message = {
          id: p.id, chatId, senderId: from, kind: p.kind, text: p.text, caption: p.caption, durationSec: p.durationSec,
          createdAt, expiresAt, server: true, forwarded: p.forwarded || undefined, viewOnce: p.viewOnce || undefined,
          media: p.media
            ? {
                url: p.media.url, key: p.media.storageKey, mimeType: p.media.mimeType, size: p.media.size, fileName: p.media.fileName,
                width: p.media.width, height: p.media.height, durationSec: p.media.durationSec, enc: { key: p.media.key, iv: p.media.iv, sha256: p.media.sha256 },
                thumb: p.kind === 'video' ? p.media.thumb : undefined, gif: (p.kind === 'video' && p.media.gif) || undefined,
              }
            : undefined,
          replyTo: p.replyTo ? { ...p.replyTo, senderId: asMe(p.replyTo.senderId, me()), kind: (p.replyTo.kind as Message['kind']) ?? 'text' } : undefined,
          poll: p.poll ? { question: p.poll.question, options: p.poll.options.map((o) => ({ id: o.id, text: o.text, votes: 0, voters: [] })), multi: p.poll.multi === true || undefined } : undefined,
        };
        await d.upsert([m]); // saved on this phone BEFORE the ACK
        if (!chatOf(chatId)) ctx.reloadChatsSoon();
        dispatch({ type: 'UPSERT_MESSAGE', message: m, now: now() });
        markE2ee(chatId);
        queueReceipt(chatId, env.senderId, p.id);
        fetchMedia(m, true);
        ctx.onIncoming?.({ kind: 'message', chatId, from, message: m });
        return;
      }
      case 'receipt':
        for (const id of p.ids) {
          await mutate(chatId, id, (m) => {
            if (m.senderId !== 'me' || !m.status) return null;
            const chat = chatOf(chatId);
            if (chat?.type === 'group') {
              const r = { delivered: [...(m.receipts?.delivered ?? [])], read: [...(m.receipts?.read ?? [])] };
              const list = p.status === 'read' ? r.read : r.delivered;
              if (!list.includes(from)) list.push(from);
              const others = chat.memberIds.filter((x) => x !== 'me');
              const allRead = others.length > 0 && others.every((x) => r.read.includes(x));
              const allGot = others.length > 0 && others.every((x) => r.read.includes(x) || r.delivered.includes(x));
              const status = allRead ? 'read' : allGot ? 'delivered' : m.status;
              return { ...m, receipts: r, status: rank(status) > rank(m.status) ? status : m.status };
            }
            // 1-to-1 with my read receipts off: I don't see theirs either
            const shown = shownReceipt(p.status, getState().settings.readReceipts, chat?.type);
            return rank(shown) > rank(m.status) ? { ...m, status: shown } : null;
          });
        }
        return;
      case 'reaction': {
        await mutate(chatId, p.id, (m) => withReaction(m, from, p.emoji));
        if (from === 'me' || !p.emoji) return;
        const target = stateMsg(chatId, p.id) ?? (await (await ready()).db.get(chatId, p.id));
        if (target?.senderId === 'me') ctx.onIncoming?.({ kind: 'reaction', chatId, from, message: target, emoji: p.emoji });
        return;
      }
      case 'resync': {
        // they couldn't decrypt something from me; decrypting this (a fresh X3DH message) already rebuilt
        // our session. In a group they also need my group key again.
        const chat = chatOf(chatId);
        if (chat?.type === 'group' && chat.memberIds.includes(from)) await (await ready()).e2ee.resendGroupKey(chatId, env.senderId);
        return;
      }
      case 'edit':
        // the server can't read (or time-check) an encrypted edit: every phone enforces the 15-min window,
        // measured by when the server relayed it (envelope time), with a little slack for clock drift
        return mutate(chatId, p.id, (m) => (m.senderId !== from || m.deleted || !withinWindow(env, m, EDIT_WINDOW_MS) ? null : m.kind === 'text' ? { ...m, text: p.text, edited: true } : { ...m, caption: p.text, edited: true }));
      case 'delete':
        // "Delete for everyone" only within its window (same rule as the server's plain-text path)
        await mutate(chatId, p.id, (m) => (m.senderId !== from || m.deleted || !withinWindow(env, m, DELETE_FOR_EVERYONE_MS) ? null : tombstoned(m)));
        void ctx.store?.removeForMessage(p.id).catch(() => {});
        return;
      case 'vote':
        return mutate(chatId, p.id, (m) => {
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
        });
      default:
        return;
    }
  }
  const RANK = { pending: 0, sent: 1, delivered: 2, read: 3 } as const;
  const rank = (s: Message['status']) => (s ? RANK[s] : 0);

  async function handleEnvelope(env: RelayMessageDTO) {
    const { e2ee: x, db: d } = await ready();
    if (await d.isSeen(env.id)) return ackLater(env.id);
    let p: Payload | null = null;
    try {
      p = await x.decrypt(env);
    } catch (e) {
      const code = (e as Error).message;
      log?.warn('e2ee_decrypt_failed', { errorCode: code, type: env.type });
      if (code !== 'duplicate_message') {
        // one notice per run of failures (not one per message), then try to heal the session
        const last = (getState().messages[env.chatId] ?? []).at(-1);
        if (!(last?.notice === 'undecryptable' && last.noticeFor === env.senderId)) {
          const m: Message = {
            id: newId('und'), chatId: env.chatId, senderId: 'system', kind: 'system', createdAt: Date.parse(env.createdAt) || now(), server: true,
            text: `Waiting for this message from ${getPerson(env.senderId).name}. Couldn’t decrypt it — PingUp asked their phone to fix the secure session; ask them to send it again if it doesn’t appear.`,
            notice: 'undecryptable', noticeFor: env.senderId,
          };
          await d.upsert([m]);
          dispatch({ type: 'UPSERT_MESSAGE', message: m, now: now() });
        }
        void recover(env, code).catch((err) => log?.warn('e2ee_recover_failed', { errorCode: (err as Error).message }));
      }
    }
    if (p && p.chatId !== env.chatId) {
      log?.warn('e2ee_chat_mismatch'); // the server tried to move a message to another chat: drop it
      p = null;
    }
    if (p) await applyPayload(env, p);
    await d.markSeen(env.id);
    ackLater(env.id);
  }
  /** A message I couldn't decrypt: drop the broken session and send a "resync" that rebuilds it (and re-asks for
   *  the group key). */
  async function recover(env: RelayMessageDTO, code: string) {
    if (code === 'bad_envelope') return;
    const k = `${env.chatId}|${env.senderId}`;
    if (now() - (lastResync.get(k) ?? 0) < 10 * 60_000) return;
    lastResync.set(k, now());
    // a group message whose group key I just don't have: our pairwise session is fine
    const pairwiseBroken = env.type !== 'group' || !['unknown_sender_key', 'bad_signature', 'too_many_skipped'].includes(code);
    if (pairwiseBroken) await (await ready()).e2ee.resetSession(env.senderId);
    await control(env.chatId, env.senderId, { t: 'resync', chatId: env.chatId });
  }

  const receive = (env: RelayMessageDTO) => {
    queue = queue.then(() => handleEnvelope(env)).catch((e) => log?.warn('e2ee_receive_failed', { errorCode: (e as Error).message }));
    queue = queue.then(() => (receipts.size ? flushReceipts() : undefined)).catch(() => {});
    return queue;
  };

  /** Everything that waited on the server while this phone was offline (one drain at a time). */
  function drainPending(): Promise<void> {
    draining ??= drainOnce().finally(() => { draining = undefined; });
    return draining;
  }
  async function drainOnce() {
    await ready();
    let after: number | undefined;
    for (let page = 0; page < 50; page++) {
      const r = await ctx.api.request<{ messages: RelayMessageDTO[]; hasMore: boolean }>('/relay/pending', { query: { limit: 200, ...(after ? { after } : {}) } });
      for (const env of r.messages) void receive(env);
      await queue;
      if (!r.hasMore || !r.messages.length) break;
      after = r.messages[r.messages.length - 1].seq;
    }
    await flushAcks();
  }

  /* ------------------------------ socket ------------------------------ */
  function attach(listen: (event: string, fn: (...args: never[]) => void) => void) {
    listen('relay:message', (env: RelayMessageDTO) => void receive(env));
    listen('keys:changed', (p: { userId: string }) => void ready().then(({ e2ee: x }) => x.refreshIdentity(p.userId)).catch(() => {}));
    listen('keys:low', () => void ready().then(({ e2ee: x }) => x.ensureKeys()).catch(() => {}));
  }

  async function onConnect() {
    const { e2ee: x } = await ready();
    await x.ensureKeys().catch((e) => log?.warn('e2ee_keys_failed', e instanceof ApiError ? { status: e.status, errorCode: e.code } : { errorCode: (e as Error).message }));
    await drainPending().catch((e) => log?.warn('e2ee_drain_failed', { errorCode: (e as Error).message }));
    await flushControls().catch(() => {});
    await flushAcks();
  }

  /** After the chat list loads: local unread counts, previews, lock labels, identity checks. */
  async function overlayChats() {
    const { e2ee: x, db: d } = await ready();
    const unread = await d.unreadMap();
    const latest = new Map((await d.latestPerChat()).map((m) => [m.chatId, m]));
    const s = getState();
    for (const c of s.chats) {
      const patch: Partial<Chat> = {};
      if (unread[c.id] !== undefined && unread[c.id] !== c.unread) patch.unread = unread[c.id];
      // the server never sees end-to-end encrypted (or self) messages' times: sort by what's on this phone
      const local = latest.get(c.id);
      if (local && local.createdAt > (c.lastActivity ?? 0)) patch.lastActivity = local.createdAt;
      if (!c.isSelf && !c.e2ee && (c.type === 'direct' ? await x.hasSession(c.avatarId) : latest.has(c.id))) patch.e2ee = true;
      if (Object.keys(patch).length) dispatch({ type: 'UPDATE_CHAT', chatId: c.id, patch });
      const last = latest.get(c.id);
      if (last && !s.messages[c.id]?.length) dispatch({ type: 'SET_MESSAGES', chatId: c.id, messages: [last], now: now() });
    }
    // everyone I share a chat or group with: catches reinstalls that happened while I was offline
    const peers = [...new Set(s.chats.filter((c) => !c.isSelf).flatMap((c) => (c.type === 'direct' ? [c.avatarId] : c.memberIds)))].filter((u) => u && u !== 'me' && u !== 'system');
    for (let i = 0; i < peers.length; i += 500) void x.checkIdentities(peers.slice(i, i + 500)).catch(() => {});
  }

  /* ------------------------------ commands ------------------------------ */
  return {
    start,
    attach,
    onConnect,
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
    cancel: (m: Message) => void cancelled.add(m.clientId ?? m.id),

    async loadMessages(chatId: ChatId) {
      const { db: d } = await ready();
      const r = await d.page(chatId, { limit: 100 });
      dispatch({ type: 'SET_MESSAGES', chatId, messages: r.messages, now: now() });
      dispatch({ type: 'SET_HISTORY', chatId, hasMore: r.hasMore, loading: false });
      for (const m of r.messages) if (m.senderId !== 'me' && m.media?.enc && !m.deleted) fetchMedia(m);
      // a self note whose tick animation was interrupted (app closed) finishes as read
      if (chatOf(chatId)?.isSelf) {
        for (const m of r.messages) if (m.senderId === 'me' && (m.status === 'sent' || m.status === 'delivered') && !selfTicks.has(m.id)) dispatch({ type: 'SET_STATUS', chatId, id: m.id, status: 'read' });
      }
    },
    /** Disappearing messages: delete expired rows and their media files from this phone, hide them, and bring each
     *  affected chat's preview back to the newest message that's still here. Returns how many went. */
    async purgeExpired(): Promise<number> {
      const { db: d } = await ready();
      const gone = await d.purgeExpired();
      dispatch({ type: 'EXPIRE', now: now() });
      if (!gone.length) return 0;
      const files = gone.filter((g) => g.hadMedia);
      if (files.length) await ctx.store?.removeForMessages?.(files).catch(() => 0);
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
      let before: number | undefined;
      for (let i = 0; i < 200; i++) { // up to 100 000 messages
        const r = await d.page(chatId, { before, limit: 500 });
        out.unshift(...r.messages);
        if (!r.hasMore || !r.messages.length) break;
        before = r.messages[0].createdAt;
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
      const { db: d } = await ready();
      const r = await d.page(chatId, { before: oldest.createdAt, limit: 100 });
      dispatch({ type: 'PREPEND_MESSAGES', chatId, messages: r.messages, now: now() });
      dispatch({ type: 'SET_HISTORY', chatId, hasMore: r.hasMore, loading: false });
    },

    /** Read receipts go to each sender, encrypted (only when read receipts are on). */
    markRead(chatId: ChatId, lastReadAt: Map<ChatId, number>) {
      const chat = chatOf(chatId);
      if (!chat || chat.isSelf) return;
      const since = lastReadAt.get(chatId) ?? 0;
      const fresh = (getState().messages[chatId] ?? []).filter((m) => m.server && m.senderId !== 'me' && m.kind !== 'system' && !m.deleted && m.createdAt > since);
      if (!fresh.length) return;
      lastReadAt.set(chatId, Math.max(...fresh.map((m) => m.createdAt)));
      // read receipts off: none for 1-to-1 chats; groups always get them (WhatsApp)
      if (!sendsReadReceipt(getState().settings.readReceipts, chat.type)) return;
      const bySender = new Map<UserId, MessageId[]>();
      for (const m of fresh) bySender.set(m.senderId, [...(bySender.get(m.senderId) ?? []), m.id]);
      for (const [to, ids] of bySender) void control(chatId, real(to), { t: 'receipt', chatId, ids: ids.slice(-500), status: 'read' });
    },
    react: (chatId: ChatId, id: MessageId, emoji: string, mine: string | undefined) => control(chatId, 'chat', { t: 'reaction', chatId, id, emoji: mine === emoji ? null : emoji }),
    edit: (chatId: ChatId, id: MessageId, text: string) => control(chatId, 'chat', { t: 'edit', chatId, id, text }),
    async deleteMessage(chatId: ChatId, m: Message, forEveryone: boolean) {
      if (!m.server) {
        cancelled.add(m.clientId ?? m.id); // never sent: it simply never leaves the phone
        return;
      }
      if (forEveryone && m.senderId === 'me' && !chatOf(chatId)?.isSelf) await control(chatId, 'chat', { t: 'delete', chatId, id: m.id });
      void ctx.store?.removeForMessage(m.id).catch(() => {});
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
            forwarded: true, createdAt: now(), status: 'pending', local: true,
          };
          dispatch({ type: 'ADD_MESSAGE', message: copy });
          void send(copy);
          sent++;
        }
      }
      if (!sent) ctx.toast('These files are no longer on this phone, so they can’t be forwarded');
      return sent > 0;
    },

    ackDownloaded(messageId: string) {
      let key = mediaKeys.get(messageId);
      if (!key) {
        // downloaded by the chat screen rather than on arrival: find the message
        for (const list of Object.values(getState().messages)) {
          const m = list.find((x) => x.id === messageId);
          if (m?.media?.enc && m.media.key) { key = m.media.key; break; }
        }
      }
      if (!key) return;
      mediaKeys.delete(messageId);
      void ctx.emitWithAck('relay:media-downloaded', { keys: [key] }).catch(() => {});
    },

    /* security codes */
    safetyNumber: async (userId: UserId) => (await ready()).e2ee.safetyNumberWith(userId),
    isVerified: async (userId: UserId) => (await ready()).e2ee.isVerified(userId),
    setVerified: async (userId: UserId, v: boolean) => (await ready()).e2ee.setVerified(userId, v),
    /** Starred messages screen: every starred message on this phone, not only the chats loaded right now */
    starred: async (): Promise<Message[]> => (await ready()).db.starred(),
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
      if (ackTimer) clearTimeout(ackTimer);
      ackTimer = undefined;
    },
  };
}
export type SecureCtxIncoming = NonNullable<Ctx['onIncoming']>;
