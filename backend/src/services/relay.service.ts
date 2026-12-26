import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { chatMembers, chats, pendingMessages, relayMedia, relayMediaRecipients, scheduledMessages, users } from '../db/schema.js';
import type { Q } from '../db/index.js';
import { AppError, badRequest, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { deleteStoredObject } from './media.service.js';
import { deliveryToken } from './delivery.service.js';
import type { PushOptions } from './push.service.js';
import { blockedBetween } from './user.service.js';

/** Store-and-forward relay for end-to-end encrypted messages. The server is an untrusted courier. */

export type EnvelopeType = 'prekey' | 'msg' | 'group';
export interface RelayEnvelope { to: string; type: EnvelopeType; body: string }
export interface RelaySendInput {
  chatId: string;
  messageId: string;
  envelopes: RelayEnvelope[];
  /** encrypted attachments uploaded for this message (so the blobs can go once everyone has them) */
  mediaKeys?: string[];
  /** receipts / reactions / edits / deletes: don't bump the chat in the list */
  control?: boolean;
  /** group: the sender-key ciphertext (`g`) shared by all envelopes, sent once instead of N times */
  group?: string;
  /** a reaction: notify the message's author (they get "reacted to your message", nothing more);
   *  everyone: an admin's @everyone, pushed even to members who muted the group */
  notify?: { kind: 'reaction'; to: string } | { kind: 'everyone' };
}
export interface RelayMessageDTO {
  id: string;
  messageId: string;
  senderId: string;
  chatId: string;
  type: EnvelopeType;
  body: string;
  createdAt: string;
  /** the server checked it against the group's settings when it was sent; missing on controls */
  checked?: true;
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const b64 = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max && B64.test(v);
const int = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 2 ** 32;

function opaquePairwise(x: unknown): boolean {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  if (Object.keys(o).some((k) => !['v', 'h', 'pk', 'ct'].includes(k)) || o.v !== 1 || !b64(o.ct, 200_000)) return false;
  const h = o.h as Record<string, unknown> | undefined;
  if (!h || Object.keys(h).some((k) => !['dh', 'pn', 'n'].includes(k)) || !b64(h.dh, 64) || !int(h.pn) || !int(h.n)) return false;
  if (o.pk !== undefined) {
    const pk = o.pk as Record<string, unknown>;
    if (!pk || Object.keys(pk).some((k) => !['ik', 'ek', 'spk', 'opk', 'reg'].includes(k))) return false;
    if (!b64(pk.ik, 64) || !b64(pk.ek, 64) || !int(pk.spk) || !int(pk.reg) || (pk.opk !== undefined && !int(pk.opk))) return false;
  }
  return true;
}

/** Structural check that an envelope is ciphertext + public key material only: every field is a known header field
 *  or base64. A client that tried to send readable text here would be refused. */
export function isOpaqueEnvelope(type: EnvelopeType, body: string): boolean {
  let x: unknown;
  try {
    x = JSON.parse(body);
  } catch {
    return false;
  }
  if (type !== 'group') return opaquePairwise(x) && (type === 'prekey') === !!(x as { pk?: unknown }).pk;
  const o = x as Record<string, unknown>;
  if (!o || Object.keys(o).some((k) => !['v', 'd', 'g'].includes(k)) || o.v !== 1) return false;
  if (o.d !== undefined && !opaquePairwise(o.d)) return false;
  const g = o.g as Record<string, unknown> | undefined;
  return !!g && Object.keys(g).every((k) => ['kid', 'it', 'ct', 'sig'].includes(k)) && int(g.kid) && int(g.it) && b64(g.ct, 200_000) && b64(g.sig, 128);
}

/** One message may take at most this much once its shared part is copied into every envelope (32 MB). */
const MAX_FANOUT_CHARS = 32 * 1024 * 1024;

const toDTO = (r: typeof pendingMessages.$inferSelect): RelayMessageDTO => ({
  id: r.id, messageId: r.messageId, senderId: r.senderId, chatId: r.chatId, type: r.type, body: r.body, createdAt: r.createdAt.toISOString(),
  ...(r.checked ? { checked: true as const } : {}),
});

/** Control envelopes (receipts, reactions, edits, deletes, votes) per sender per chat per minute, from config. The
 *  server can't read them, so this caps what a modified app could slip past admin-only groups and slow mode. */
const controlCounts = new Map<string, { n: number; until: number }>();
function takeControlTurn(me: string, chatId: string, limit: number, restricted: boolean) {
  const now = Date.now();
  if (controlCounts.size > 20_000) for (const [k, v] of controlCounts) if (v.until <= now) controlCounts.delete(k);
  const key = `${me}:${chatId}`;
  let e = controlCounts.get(key);
  if (!e || e.until <= now) controlCounts.set(key, (e = { n: 0, until: now + 60_000 }));
  if (++e.n > limit) {
    // once per window, so real usage shows whether the limits need tuning
    if (e.n === limit + 1) logger.warn('control envelope limit hit', { restricted, limit });
    // the phone retries rate_limited later
    throw new AppError(429, 'rate_limited', 'Too many updates — try again in a little while', { retryAfter: Math.ceil((e.until - now) / 1000) });
  }
}

/** `opts.claim` runs in the same transaction as the insert: when it answers false nothing is stored (a scheduled
 *  message someone else already released). */
export async function relaySend(ctx: AppContext, me: string, input: RelaySendInput, opts: { claim?: (tx: Q) => Promise<boolean> } = {}): Promise<{ accepted: number; duplicates: number; rejected: string[]; at: string }> {
  const rows = await ctx.db
    .select({
      chat: chats,
      userId: chatMembers.userId,
      role: chatMembers.role,
      leftAt: chatMembers.leftAt,
      iBlocked: sql<boolean>`exists (select 1 from blocks b where b.blocker_id = ${me} and b.blocked_id = ${chatMembers.userId})`,
      blockedMe: sql<boolean>`exists (select 1 from blocks b where b.blocker_id = ${chatMembers.userId} and b.blocked_id = ${me})`,
    })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(eq(chatMembers.chatId, input.chatId));
  const mine = rows.find((r) => r.userId === me);
  if (!mine) throw notFound('Chat');
  if (mine.leftAt) throw forbidden('not_a_participant', 'You’re no longer a participant in this group');
  const chat = mine.chat;
  if (chat.isSelf) throw badRequest('self_chat_local', '“Message yourself” stays on this phone');
  const active = new Map(rows.filter((r) => r.userId !== me && !r.leftAt).map((r) => [r.userId, r]));
  if (chat.type === 'direct' && [...active.values()].some((p) => p.iBlocked)) throw forbidden('you_blocked', 'Unblock this contact to send a message');
  if (!input.control && chat.type === 'group' && chat.adminOnlyMessages && mine.role !== 'admin') {
    throw forbidden('admins_only', 'Only admins can send messages to this group');
  }
  const restricted = chat.type === 'group' && mine.role !== 'admin' && (chat.adminOnlyMessages || chat.slowModeSeconds > 0);
  const { controlPerMinute, controlPerMinuteRestricted } = ctx.config.e2ee;
  if (input.control) takeControlTurn(me, chat.id, restricted ? controlPerMinuteRestricted : controlPerMinute, restricted);
  // envelopes for people who aren't (or are no longer) members are refused per recipient: the phone learns it and
  // rotates its group key.
  const rejected = [...new Set(input.envelopes.filter((e) => !active.has(e.to)).map((e) => e.to))];
  const seen = new Set<string>();
  const forMembers = input.envelopes.filter((e) => active.has(e.to) && !seen.has(e.to) && seen.add(e.to));
  input = { ...input, envelopes: forMembers };
  if (input.group !== undefined) {
    if (chat.type !== 'group') throw badRequest('bad_envelope', 'Group envelopes are for groups only');
    if (input.group.length * forMembers.length > MAX_FANOUT_CHARS) throw new AppError(413, 'message_too_large', 'This message is too large for this group');
    // re-assemble each recipient's full group envelope: { v, d?, g }
    let g: unknown;
    try {
      g = JSON.parse(input.group);
    } catch {
      throw badRequest('not_encrypted', 'Messages must be end-to-end encrypted');
    }
    input = {
      ...input,
      envelopes: input.envelopes.map((e) => {
        if (e.type !== 'group') throw badRequest('bad_envelope', 'Only group envelopes can share a ciphertext');
        let b: Record<string, unknown>;
        try {
          b = JSON.parse(e.body) as Record<string, unknown>;
        } catch {
          throw badRequest('not_encrypted', 'Messages must be end-to-end encrypted');
        }
        if (!b || typeof b !== 'object' || 'g' in b) throw badRequest('bad_envelope', 'Invalid group envelope');
        return { ...e, body: JSON.stringify({ ...b, g }) };
      }),
    };
  }
  for (const e of input.envelopes) {
    if (!isOpaqueEnvelope(e.type, e.body)) throw badRequest('not_encrypted', 'Messages must be end-to-end encrypted');
    if (e.type === 'group' && chat.type !== 'group') throw badRequest('bad_envelope', 'Group envelopes are for groups only');
  }
  // they blocked me: accepted, never delivered (WhatsApp behaviour — one tick). In a group a block changes nothing.
  const unique = chat.type === 'group' ? input.envelopes : input.envelopes.filter((e) => !active.get(e.to)!.blockedMe);
  const now = new Date();
  const isAdmin = mine.role === 'admin';
  if (!input.control && chat.type === 'group' && chat.slowModeSeconds > 0 && !isAdmin && unique.length) await takeSlowTurn(ctx, me, chat.id, chat.slowModeSeconds, input.messageId, now);
  const everyone = !input.control && chat.type === 'group' && isAdmin && input.notify?.kind === 'everyone';
  const pushKind = (to: string) => {
    if (!input.control) return everyone ? ('everyone' as const) : ('message' as const);
    // a member's control envelope in an admin-only group never notifies (it can't be checked)
    if (chat.type === 'group' && chat.adminOnlyMessages && !isAdmin) return null;
    return input.notify?.kind === 'reaction' && input.notify.to === to ? ('reaction' as const) : null;
  };

  const insert = (db: Q) => (unique.length
    ? db
      .insert(pendingMessages)
      .values(unique.map((e) => ({ messageId: input.messageId, senderId: me, recipientId: e.to, chatId: chat.id, type: e.type, body: e.body, pushKind: pushKind(e.to), checked: !input.control, createdAt: now })))
      .onConflictDoNothing()
      .returning()
    : Promise.resolve([] as (typeof pendingMessages.$inferSelect)[]));
  const claim = opts.claim;
  const inserted = claim
    ? await ctx.db.transaction(async (tx) => {
      if (!(await claim(tx))) throw new AppError(409, 'already_released', 'This message was already sent');
      return insert(tx);
    })
    : await insert(ctx.db);
  for (const r of inserted) ctx.realtime.toUser(r.recipientId, 'relay:message', toDTO(r));

  if (!input.control && inserted.length) {
    await ctx.db.update(chats).set({ lastMessageAt: now }).where(eq(chats.id, chat.id));
    const recipients = inserted.map((r) => r.recipientId);
    // a new message brings a deleted chat back, and pops it out of Archived unless "keep archived" is on
    await ctx.db
      .update(chatMembers)
      .set({
        deletedAt: null,
        archived: sql`case when (select u.keep_archived from users u where u.id = ${chatMembers.userId}) = false then false else ${chatMembers.archived} end`,
      })
      .where(and(eq(chatMembers.chatId, chat.id), inArray(chatMembers.userId, recipients)));
    // replying accepts a message request
    await ctx.db.update(chatMembers).set({ deletedAt: null, markedUnread: false, accepted: true, engagedAt: sql`coalesce(${chatMembers.engagedAt}, now())` }).where(and(eq(chatMembers.chatId, chat.id), eq(chatMembers.userId, me)));
    if (input.mediaKeys?.length) await registerMedia(ctx, me, input.mediaKeys, recipients);
  }
  const owed = [...new Set(inserted.filter((r) => r.pushKind).map((r) => r.recipientId))];
  void pushWaiting(ctx, owed);
  pushIfUnacked(ctx, owed.filter((id) => ctx.presence.isForeground(id)));
  return { accepted: inserted.length, duplicates: unique.length - inserted.length, rejected, at: now.toISOString() };
}

/** Slow mode: one message per interval for non-admins. A resend of the same message id doesn't count again. */
async function takeSlowTurn(ctx: AppContext, me: string, chatId: string, seconds: number, messageId: string, now: Date) {
  const [took] = await ctx.db
    .update(chatMembers)
    .set({ slowSentAt: sql`case when ${chatMembers.slowMessageId} = ${messageId} then ${chatMembers.slowSentAt} else ${now} end`, slowMessageId: messageId })
    .where(and(
      eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me),
      or(isNull(chatMembers.slowSentAt), lte(chatMembers.slowSentAt, new Date(now.getTime() - seconds * 1000)), eq(chatMembers.slowMessageId, messageId)),
    ))
    .returning({ userId: chatMembers.userId });
  if (took) return;
  const [row] = await ctx.db.select({ at: chatMembers.slowSentAt }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me)));
  const retryAfter = Math.max(1, Math.ceil(((row?.at?.getTime() ?? now.getTime()) + seconds * 1000 - now.getTime()) / 1000));
  throw new AppError(429, 'slow_mode', `Slow mode is on. You can send another message in ${retryAfter} s`, { retryAfter });
}

/** How far back the start-up sweep looks, and how many people it handles at most. */
const LEFT_WAITING_MS = 12 * 3_600_000;
const LEFT_WAITING_MAX = 500;

/** Once after a start: messages the previous run sent into connections that were already dead, for people who haven't
 *  come back since. Newer messages are this run's own (pushed when sent, or when the connection drops). */
export async function pushLeftWaiting(ctx: AppContext, startedAt: Date): Promise<void> {
  if (!ctx.push.enabled) return;
  const since = new Date(startedAt.getTime() - LEFT_WAITING_MS);
  const rows = await ctx.db
    .selectDistinct({ id: pendingMessages.recipientId })
    .from(pendingMessages)
    .where(and(isNotNull(pendingMessages.pushKind), gt(pendingMessages.createdAt, since), lt(pendingMessages.createdAt, startedAt)))
    .limit(LEFT_WAITING_MAX);
  await pushWaiting(ctx, rows.map((r) => r.id), since);
}

/** message requests: at most one quiet summary per person in this window */
const REQUEST_PUSH_GAP_MS = 15 * 60_000;
const requestPushAt = new Map<string, number>();

/** Notify these people about everything still waiting, if they have no live connection: one push per chat, none for
 *  muted chats, only who + which chat. An app in the background counts as away. Rows are claimed first, so no
 *  message ever alerts twice.
 *  `force`: also over a connection that is up but never took them (a frozen or dozing app). */
export async function pushWaiting(ctx: AppContext, userIds: string[], since = new Date(0), opts: { force?: boolean; before?: Date } = {}): Promise<void> {
  if (!ctx.push.enabled) return;
  try {
    const offline = opts.force ? [...new Set(userIds)] : userIds.filter((id) => !ctx.presence.isForeground(id));
    if (!offline.length) return;
    const ids = sql.join(offline.map((id) => sql`${id}::uuid`), sql`, `);
    const before = opts.before ? sql` and created_at < ${opts.before.toISOString()}::timestamptz` : sql``;
    // `old` reads the kind before it is cleared (RETURNING alone gives the new value)
    const claimed = await ctx.db.execute(sql`
      with old as materialized (
        select id, push_kind from pending_messages
        where recipient_id in (${ids}) and push_kind is not null and created_at > ${since.toISOString()}::timestamptz${before} for update skip locked)
      update pending_messages p set push_kind = null from old where p.id = old.id
      returning p.recipient_id, p.sender_id, p.chat_id, p.seq, p.message_id, old.push_kind as kind`);
    type Row = { recipient_id: string; sender_id: string; chat_id: string; seq: string | number; message_id: string; kind: 'message' | 'reaction' | 'everyone' };
    const rows = (claimed as unknown as { rows: Row[] }).rows ?? [];
    if (!rows.length) return;
    // the newest message of a chat speaks for it; a reaction only when no message waits
    const rank = (k: Row['kind']) => (k === 'everyone' ? 2 : k === 'message' ? 1 : 0);
    const newer = (a: Row, b: Row) => (a.kind === b.kind ? Number(a.seq) > Number(b.seq) : rank(a.kind) > rank(b.kind));
    const latest = new Map<string, Row>();
    /** per recipient + chat: the messages this push stands for (✓✓ once the phone has it) */
    const seqsOf = new Map<string, number[]>();
    const rowsOf = new Map<string, Row[]>();
    for (const r of rows) {
      const k = `${r.recipient_id}:${r.chat_id}`;
      rowsOf.set(k, [...(rowsOf.get(k) ?? []), r]);
      const best = latest.get(k);
      if (!best || newer(r, best)) latest.set(k, r);
      if (r.kind !== 'reaction') seqsOf.set(k, [...(seqsOf.get(k) ?? []), Number(r.seq)]);
    }
    const ack = (r: Row): Record<string, string> => {
      const seqs = (seqsOf.get(`${r.recipient_id}:${r.chat_id}`) ?? []).sort((a, b) => a - b);
      return seqs.length ? { to: r.recipient_id, dk: deliveryToken(ctx.config.jwt.accessSecret, r.recipient_id, r.chat_id, seqs) } : {};
    };
    // a failed push is tried again while the message still waits; after the last try it is owed again
    const retry = (r: Row): PushOptions => {
      const mine = rowsOf.get(`${r.recipient_id}:${r.chat_id}`) ?? [r];
      const waiting = (list: Row[]) => and(eq(pendingMessages.recipientId, r.recipient_id), inArray(pendingMessages.messageId, list.map((x) => x.message_id)));
      return {
        still: async () => (await ctx.db.select({ id: pendingMessages.id }).from(pendingMessages).where(waiting(mine)).limit(1)).length > 0,
        onFailed: async () => {
          for (const kind of ['message', 'reaction', 'everyone'] as const) {
            const list = mine.filter((x) => x.kind === kind);
            if (list.length) await ctx.db.update(pendingMessages).set({ pushKind: kind }).where(waiting(list));
          }
        },
      };
    };
    const picked = [...latest.values()];
    const [members, senders] = await Promise.all([
      ctx.db
        .select({ userId: chatMembers.userId, chatId: chatMembers.chatId, type: chats.type, title: chats.title, mutedUntil: chatMembers.mutedUntil, accepted: chatMembers.accepted })
        .from(chatMembers)
        .innerJoin(chats, eq(chats.id, chatMembers.chatId))
        .where(and(
          inArray(chatMembers.chatId, [...new Set(picked.map((r) => r.chat_id))]),
          inArray(chatMembers.userId, [...new Set(picked.map((r) => r.recipient_id))]),
        )),
      ctx.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(picked.map((r) => r.sender_id))])),
    ]);
    const memberOf = new Map(members.map((m) => [`${m.userId}:${m.chatId}`, m]));
    const names = new Map(senders.map((u) => [u.id, u.name]));
    /** message requests: one quiet summary per person, no name, no sound */
    const asked = new Set<string>();
    await Promise.all(picked.map(async (r) => {
      const chat = memberOf.get(`${r.recipient_id}:${r.chat_id}`);
      if (!chat) return;
      if (chat.type === 'direct' && !chat.accepted) {
        const last = requestPushAt.get(r.recipient_id) ?? 0;
        if (r.kind === 'reaction' || asked.has(r.recipient_id) || Date.now() - last < REQUEST_PUSH_GAP_MS) return;
        // a blocked sender must not use up the window real requests alert in
        if ((await blockedBetween(ctx.db, r.recipient_id, [r.sender_id])).size) return;
        if (asked.has(r.recipient_id)) return;
        asked.add(r.recipient_id);
        if (requestPushAt.size > 10_000) requestPushAt.clear();
        requestPushAt.set(r.recipient_id, Date.now());
        await ctx.push.sendToUser(r.recipient_id, { title: 'Message requests', body: 'You have a new message request', data: { type: 'message_request' } }, retry(r));
        return;
      }
      const group = chat.type === 'group';
      // blocked after the message was sent
      if (!group && (await blockedBetween(ctx.db, r.recipient_id, [r.sender_id])).size) return;
      // muted: only an admin's @everyone alerts; the phone still confirms delivery, silently
      if (chat.mutedUntil && chat.mutedUntil > new Date() && r.kind !== 'everyone') {
        const a = ack(r);
        if (a.dk) await ctx.push.sendToUser(r.recipient_id, { title: 'Vaanio', body: '', data: { type: 'delivered', chatId: r.chat_id, ...a }, priority: 'normal' }, retry(r));
        return;
      }
      const name = names.get(r.sender_id) ?? 'Someone';
      const what = r.kind === 'reaction' ? 'Reacted to your message' : 'New message';
      await ctx.push.sendToUser(r.recipient_id, {
        title: group ? chat.title ?? 'Group' : name,
        body: group ? `${name}: ${what}` : what,
        data: { type: r.kind === 'reaction' ? 'reaction' : 'message', chatId: r.chat_id, senderId: r.sender_id, group: group ? '1' : '0', mid: r.message_id, ...ack(r) },
      }, retry(r));
    }));
  } catch (err) {
    logger.warn('relay push failed', { err: (err as Error).message });
  }
}

/** A message went into a live connection: if the app hasn't taken it by then, it is pushed anyway. */
export const pushTimings = { unackedMs: 10_000 };
const unackedTimers = new Map<string, { last: number; timer: NodeJS.Timeout }>();
export function pushIfUnacked(ctx: AppContext, userIds: string[], delayMs = pushTimings.unackedMs) {
  if (!ctx.push.enabled || !userIds.length) return;
  // one timer per person, not per message: it handles everything sent at least delayMs ago, then waits for the rest
  const fire = (id: string) => {
    const e = unackedTimers.get(id);
    if (!e) return;
    const now = Date.now();
    const before = new Date(now - delayMs + 1);
    void pushWaiting(ctx, [id], new Date(before.getTime() - 3_600_000), { force: true, before });
    if (e.last + delayMs > now) {
      e.timer = setTimeout(() => fire(id), e.last + delayMs - now);
      e.timer.unref();
    } else unackedTimers.delete(id);
  };
  for (const id of new Set(userIds)) {
    const e = unackedTimers.get(id);
    if (e) { e.last = Date.now(); continue; }
    const timer = setTimeout(() => fire(id), delayMs);
    timer.unref();
    unackedTimers.set(id, { last: Date.now(), timer });
  }
}

/** Everything waiting for me, oldest first (in pages). */
export async function fetchPending(ctx: AppContext, me: string, opts: { afterSeq?: number; limit?: number } = {}): Promise<{ messages: (RelayMessageDTO & { seq: number })[]; hasMore: boolean }> {
  const limit = Math.min(opts.limit ?? 200, 500);
  const rows = await ctx.db
    .select()
    .from(pendingMessages)
    .where(and(eq(pendingMessages.recipientId, me), opts.afterSeq ? gt(pendingMessages.seq, opts.afterSeq) : undefined))
    .orderBy(asc(pendingMessages.seq))
    .limit(limit + 1);
  return { messages: rows.slice(0, limit).map((r) => ({ ...toDTO(r), seq: Number(r.seq) })), hasMore: rows.length > limit };
}

/** "Decrypted and saved on my phone": delete those rows now. Only the recipient can ACK, and ACKing twice (or an
 *  unknown id) is a harmless no-op. */
export async function ackPending(ctx: AppContext, me: string, ids: string[]): Promise<{ deleted: number }> {
  if (!ids.length) return { deleted: 0 };
  const gone = await ctx.db
    .delete(pendingMessages)
    .where(and(eq(pendingMessages.recipientId, me), inArray(pendingMessages.id, ids)))
    .returning({ id: pendingMessages.id });
  return { deleted: gone.length };
}

/** 30-day TTL for envelopes nobody collected (e.g. an uninstalled app). */
export async function purgeRelay(ctx: AppContext, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ctx.config.e2ee.relayTtlDays * 86_400_000);
  const gone = await ctx.db.delete(pendingMessages).where(lt(pendingMessages.createdAt, cutoff)).returning({ id: pendingMessages.id });
  return gone.length;
}

/* ------------------------------ encrypted attachments ------------------------------ */
const ENC_MIME = 'application/octet-stream';

async function registerMedia(ctx: AppContext, me: string, keys: string[], recipients: string[]) {
  // only blobs I uploaded myself (message/<my id>/…)
  const own = [...new Set(keys)].filter((k) => k.startsWith(`message/${me}/`) && k.endsWith('.enc'));
  if (!own.length || !recipients.length) return;
  // the TTL counts from sending (a scheduled message may go out weeks after its upload)
  await ctx.db.insert(relayMedia).values(own.map((key) => ({ key, uploaderId: me })))
    .onConflictDoUpdate({ target: relayMedia.key, set: { createdAt: new Date() }, setWhere: isNull(relayMedia.purgedAt) });
  await ctx.db.insert(relayMediaRecipients).values(own.flatMap((key) => recipients.map((userId) => ({ key, userId })))).onConflictDoNothing();
}

/** A recipient saved (and decrypted) the file → once everyone has, delete the encrypted blob. */
export async function markRelayMediaDownloaded(ctx: AppContext, me: string, keys: string[]): Promise<{ acked: number; purged: number }> {
  if (!keys.length) return { acked: 0, purged: 0 };
  const acked = await ctx.db
    .update(relayMediaRecipients)
    .set({ downloadedAt: new Date() })
    .where(and(eq(relayMediaRecipients.userId, me), inArray(relayMediaRecipients.key, keys), isNull(relayMediaRecipients.downloadedAt)))
    .returning({ key: relayMediaRecipients.key });
  let purged = 0;
  if (ctx.config.mediaRetention.deleteAfterDownload) {
    for (const { key } of acked) {
      const [left] = await ctx.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(relayMediaRecipients)
        .where(and(eq(relayMediaRecipients.key, key), isNull(relayMediaRecipients.downloadedAt)));
      if (left.n === 0 && (await purgeBlob(ctx, key))) purged++;
    }
  }
  return { acked: acked.length, purged };
}

async function purgeBlob(ctx: AppContext, key: string) {
  const [row] = await ctx.db.select().from(relayMedia).where(eq(relayMedia.key, key)).limit(1);
  if (!row || row.purgedAt) return false;
  if (!(await deleteStoredObject(ctx, key, ENC_MIME))) return false;
  await ctx.db.update(relayMedia).set({ purgedAt: new Date() }).where(eq(relayMedia.key, key));
  return true;
}

/** Any of these keys already deleted from storage (by the TTL sweep)? */
export async function purgedMediaKeys(ctx: AppContext, keys: string[]): Promise<string[]> {
  if (!keys.length) return [];
  const rows = await ctx.db.select({ key: relayMedia.key }).from(relayMedia).where(and(inArray(relayMedia.key, keys), isNotNull(relayMedia.purgedAt)));
  return rows.map((r) => r.key);
}

/** a scheduled message still waiting to go out holds on to its files */
const heldBySchedule = sql`exists (select 1 from ${scheduledMessages} s where s.state in ('scheduled', 'sending') and s.input -> 'mediaKeys' @> jsonb_build_array(${relayMedia.key}))`;

/** TTL sweep: encrypted blobs nobody finished downloading within MEDIA_TTL_DAYS. */
export async function cleanupRelayMedia(ctx: AppContext, now = new Date(), limit = 50): Promise<number> {
  const days = ctx.config.mediaRetention.ttlDays;
  // records of files deleted a month ago (their recipient rows go with them)
  await ctx.db.delete(relayMedia).where(lt(relayMedia.purgedAt, new Date(now.getTime() - 30 * 86_400_000)));
  if (days <= 0) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const rows = await ctx.db.select({ key: relayMedia.key }).from(relayMedia)
    .where(and(isNull(relayMedia.purgedAt), lt(relayMedia.createdAt, cutoff), sql`not ${heldBySchedule}`)).limit(limit);
  let n = 0;
  for (const r of rows) {
    try {
      if (await purgeBlob(ctx, r.key)) n++;
    } catch (e) {
      logger.warn('relay media purge failed', { err: (e as Error).message });
    }
  }
  return n;
}
