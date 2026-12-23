import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { chatMembers, chats, pendingMessages, relayMedia, relayMediaRecipients, users } from '../db/schema.js';
import { AppError, badRequest, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { deleteStoredObject } from './media.service.js';

/**
 * Store-and-forward relay for end-to-end encrypted messages. The server is an untrusted courier:
 *  - it receives one opaque envelope per recipient (ciphertext it can't read) and forwards it at once
 *    over the socket when the recipient is online, otherwise it waits in `pending_messages`
 *  - the recipient's phone decrypts it, saves it in its local database, then ACKs → the row is deleted
 *  - anything never collected is deleted after RELAY_TTL_DAYS (30)
 * Nothing about a message's content is ever stored or logged here.
 */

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
  /** a reaction: notify the message's author (they get "reacted to your message", nothing more) */
  notify?: { kind: 'reaction'; to: string };
}
export interface RelayMessageDTO {
  id: string;
  messageId: string;
  senderId: string;
  chatId: string;
  type: EnvelopeType;
  body: string;
  createdAt: string;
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

/**
 * Structural check that an envelope is ciphertext + public key material only: every field is a known
 * header field or base64. A client that tried to send readable text here would be refused.
 */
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
});

export async function relaySend(ctx: AppContext, me: string, input: RelaySendInput): Promise<{ accepted: number; duplicates: number; rejected: string[]; at: string }> {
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
  // envelopes for people who aren't (or are no longer) members are refused per recipient: the phone
  // learns it and rotates its group key. Dropped (with repeats) before the shared ciphertext is copied
  // into each envelope, so a request can't grow far beyond the group's real size in memory.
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
  // they blocked me: accepted, never delivered (WhatsApp behaviour — one tick)
  const unique = input.envelopes.filter((e) => !active.get(e.to)!.blockedMe);
  const now = new Date();

  const inserted = unique.length
    ? await ctx.db
      .insert(pendingMessages)
      .values(unique.map((e) => ({ messageId: input.messageId, senderId: me, recipientId: e.to, chatId: chat.id, type: e.type, body: e.body, createdAt: now })))
      .onConflictDoNothing()
      .returning()
    : [];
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
    await ctx.db.update(chatMembers).set({ deletedAt: null, markedUnread: false, engagedAt: sql`coalesce(${chatMembers.engagedAt}, now())` }).where(and(eq(chatMembers.chatId, chat.id), eq(chatMembers.userId, me)));
    if (input.mediaKeys?.length) await registerMedia(ctx, me, input.mediaKeys, recipients);
    void pushOffline(ctx, me, chat, recipients, 'message');
  } else if (input.control && input.notify?.kind === 'reaction' && input.notify.to !== me && inserted.some((r) => r.recipientId === input.notify!.to)) {
    void pushOffline(ctx, me, chat, [input.notify.to], 'reaction');
  }
  return { accepted: inserted.length, duplicates: unique.length - inserted.length, rejected, at: now.toISOString() };
}

/**
 * Push to recipients with no live connection who haven't muted the chat. Only who + which chat: the
 * phone shows "Rahul: New message" (it can't be more — the server never sees the content).
 */
async function pushOffline(ctx: AppContext, me: string, chat: typeof chats.$inferSelect, recipients: string[], kind: 'message' | 'reaction') {
  if (!ctx.push.enabled) return;
  try {
    const offline = recipients.filter((id) => !ctx.presence.isOnline(id));
    if (!offline.length) return;
    const unmuted = await ctx.db
      .select({ id: chatMembers.userId })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, chat.id), inArray(chatMembers.userId, offline), or(isNull(chatMembers.mutedUntil), lt(chatMembers.mutedUntil, new Date()))));
    if (!unmuted.length) return;
    const [sender] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, me));
    const name = sender?.name ?? 'Someone';
    const group = chat.type === 'group';
    const what = kind === 'reaction' ? 'Reacted to your message' : 'New message';
    await Promise.all(unmuted.map((u) => ctx.push.sendToUser(u.id, {
      title: group ? chat.title ?? 'Group' : name,
      body: group ? `${name}: ${what}` : what,
      data: { type: kind, chatId: chat.id, senderId: me, group: group ? '1' : '0' },
      collapseKey: kind === 'message' ? `chat:${chat.id}` : undefined,
    })));
  } catch (err) {
    logger.warn('relay push failed', { err: (err as Error).message });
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

/**
 * "Decrypted and saved on my phone": delete those rows now. Only the recipient can ACK, and ACKing
 * twice (or an unknown id) is a harmless no-op.
 */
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
  await ctx.db.insert(relayMedia).values(own.map((key) => ({ key, uploaderId: me }))).onConflictDoNothing();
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

/** TTL sweep: encrypted blobs nobody finished downloading within MEDIA_TTL_DAYS. */
export async function cleanupRelayMedia(ctx: AppContext, now = new Date(), limit = 50): Promise<number> {
  const days = ctx.config.mediaRetention.ttlDays;
  if (days <= 0) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const rows = await ctx.db.select({ key: relayMedia.key }).from(relayMedia).where(and(isNull(relayMedia.purgedAt), lt(relayMedia.createdAt, cutoff))).limit(limit);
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
