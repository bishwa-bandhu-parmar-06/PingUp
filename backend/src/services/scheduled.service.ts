import { and, asc, eq, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import type { Q } from '../db/index.js';
import { blocks, chatMembers, chats, scheduledMessages, users } from '../db/schema.js';
import { AppError, badRequest, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { deleteStoredObject } from './media.service.js';
import { isOpaqueEnvelope, purgedMediaKeys, relaySend, type RelaySendInput } from './relay.service.js';

/** Scheduled messages: the phone encrypts at schedule time, the server keeps the ciphertext and relays it at
 *  `sendAt` exactly like relay:send. It never sees content, only who, which chat and when. */

export const MAX_SCHEDULED = 100;
/** 1 minute to 30 days ahead (what the error says), with a little slack for clocks and slow networks */
const MIN_LEAD_MS = 45_000;
const MAX_LEAD_MS = 30 * 86_400_000 + 5 * 60_000;
/** a claim older than this is taken to be a crashed sender */
const STUCK_CLAIM_MS = 5 * 60_000;
/** finished rows (sent / failed / cancelled) stay this long for the phone to pick up the outcome */
const KEEP_FINISHED_MS = 30 * 86_400_000;
const MAX_FANOUT_CHARS = 32 * 1024 * 1024;

export type ScheduledInput = Omit<RelaySendInput, 'control'> & { sendAt: string };
type Row = typeof scheduledMessages.$inferSelect;
type Stored = Omit<RelaySendInput, 'chatId' | 'messageId' | 'control'>;

export interface ScheduledDTO {
  id: string; chatId: string; messageId: string; sendAt: string;
  state: Row['state']; error: string | null; releasedAt: string | null; createdAt: string;
}
const dto = (r: Row): ScheduledDTO => ({
  id: r.id, chatId: r.chatId, messageId: r.messageId, sendAt: r.sendAt.toISOString(), state: r.state, error: r.error,
  releasedAt: r.releasedAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(),
});

/** Refuse anything that isn't ciphertext before it is stored (relaySend checks again at release). */
function checkOpaque(input: Stored) {
  let g: unknown;
  if (input.group !== undefined) {
    try {
      g = JSON.parse(input.group);
    } catch {
      throw badRequest('not_encrypted', 'Messages must be end-to-end encrypted');
    }
    if (input.group.length * input.envelopes.length > MAX_FANOUT_CHARS) throw new AppError(413, 'message_too_large', 'This message is too large for this group');
  }
  for (const e of input.envelopes) {
    let body = e.body;
    if (g !== undefined) {
      if (e.type !== 'group') throw badRequest('bad_envelope', 'Only group envelopes can share a ciphertext');
      try {
        const b = JSON.parse(e.body) as Record<string, unknown>;
        if (!b || typeof b !== 'object' || 'g' in b) throw new Error('bad');
        body = JSON.stringify({ ...b, g });
      } catch {
        throw badRequest('bad_envelope', 'Invalid group envelope');
      }
    }
    if (!isOpaqueEnvelope(e.type, body)) throw badRequest('not_encrypted', 'Messages must be end-to-end encrypted');
  }
}

/** Did `me` block anyone of `others`? (Their blocks of me stay hidden, as in relaySend.) */
async function iBlockedAny(db: Q, me: string, others: string[]): Promise<boolean> {
  if (!others.length) return false;
  const [hit] = await db.select({ id: blocks.blockedId }).from(blocks).where(and(eq(blocks.blockerId, me), inArray(blocks.blockedId, others))).limit(1);
  return !!hit;
}

const ownMediaKeys = (me: string, keys: string[] | undefined) => (keys ?? []).filter((k) => k.startsWith(`message/${me}/`) && k.endsWith('.enc'));

/** Store one message to be relayed at `sendAt` (1 minute to 30 days ahead, with a little clock slack). */
export async function scheduleMessage(ctx: AppContext, me: string, input: ScheduledInput): Promise<ScheduledDTO> {
  const [earlier] = await ctx.db.select().from(scheduledMessages).where(and(eq(scheduledMessages.senderId, me), eq(scheduledMessages.messageId, input.messageId))).limit(1);
  if (earlier) return dto(earlier);
  const at = new Date(input.sendAt);
  const lead = at.getTime() - Date.now();
  if (!Number.isFinite(lead) || lead < MIN_LEAD_MS || lead > MAX_LEAD_MS) throw badRequest('invalid_send_at', 'Pick a time between 1 minute and 30 days from now');
  const [row] = await ctx.db
    .select({ chat: chats, leftAt: chatMembers.leftAt })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(and(eq(chatMembers.chatId, input.chatId), eq(chatMembers.userId, me)))
    .limit(1);
  if (!row) throw notFound('Chat');
  if (row.leftAt) throw forbidden('not_a_participant', 'You’re no longer a participant in this group');
  if (row.chat.isSelf) throw badRequest('self_chat_local', '“Message yourself” stays on this phone');
  if (row.chat.type === 'direct') {
    const others = (await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, input.chatId), ne(chatMembers.userId, me)))).map((r) => r.id);
    // only my own block refuses; theirs is accepted and never delivered, like a normal send
    if (await iBlockedAny(ctx.db, me, others)) throw forbidden('you_blocked', 'Unblock this contact to send a message');
  } else if (input.group === undefined && input.envelopes.some((e) => e.type === 'group')) {
    // a group message is always sent with its shared ciphertext
    throw badRequest('bad_envelope', 'Invalid group envelope');
  }
  const stored: Stored = { envelopes: input.envelopes, ...(input.group ? { group: input.group } : {}), ...(input.mediaKeys?.length ? { mediaKeys: input.mediaKeys } : {}), ...(input.notify ? { notify: input.notify } : {}) };
  checkOpaque(stored);
  if ((await purgedMediaKeys(ctx, ownMediaKeys(me, stored.mediaKeys))).length) throw badRequest('media_expired', 'This file is no longer available — attach it again');
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(scheduledMessages).where(and(eq(scheduledMessages.senderId, me), eq(scheduledMessages.state, 'scheduled')));
  if (n >= MAX_SCHEDULED) throw badRequest('too_many_scheduled', `You can have up to ${MAX_SCHEDULED} scheduled messages`);
  const [saved] = await ctx.db.insert(scheduledMessages).values({ senderId: me, chatId: input.chatId, messageId: input.messageId, sendAt: at, input: stored }).onConflictDoNothing().returning();
  const out = saved ?? (await ctx.db.select().from(scheduledMessages).where(and(eq(scheduledMessages.senderId, me), eq(scheduledMessages.messageId, input.messageId))).limit(1))[0];
  void armScheduledMessages(ctx);
  return dto(out);
}

export async function listScheduledMessages(ctx: AppContext, me: string, chatId?: string): Promise<ScheduledDTO[]> {
  const rows = await ctx.db.select().from(scheduledMessages)
    .where(and(eq(scheduledMessages.senderId, me), chatId ? eq(scheduledMessages.chatId, chatId) : undefined))
    .orderBy(asc(scheduledMessages.sendAt)).limit(500);
  return rows.map(dto);
}

/** Its own uploaded blobs (never relayed, so nobody else will ever need them). */
async function dropBlobs(ctx: AppContext, r: Row) {
  const keys = ((r.input as Stored).mediaKeys ?? []).filter((k) => k.startsWith(`message/${r.senderId}/`) && k.endsWith('.enc'));
  for (const k of keys) await deleteStoredObject(ctx, k, 'application/octet-stream').catch(() => false);
}

/** Cancel one still waiting (its files go), or forget a failed / cancelled one. A message that went out (or is going
 *  out) is never deleted here: 409 already_sent / already_sending with its message id. */
export async function cancelScheduledMessage(ctx: AppContext, me: string, id: string): Promise<{ cancelled: boolean }> {
  const [row] = await ctx.db.delete(scheduledMessages)
    .where(and(eq(scheduledMessages.id, id), eq(scheduledMessages.senderId, me), inArray(scheduledMessages.state, ['scheduled', 'failed', 'cancelled']))).returning();
  if (!row) {
    const [busy] = await ctx.db.select({ id: scheduledMessages.id, state: scheduledMessages.state, messageId: scheduledMessages.messageId, releasedAt: scheduledMessages.releasedAt })
      .from(scheduledMessages).where(and(eq(scheduledMessages.id, id), eq(scheduledMessages.senderId, me))).limit(1);
    if (busy?.state === 'sent') throw new AppError(409, 'already_sent', 'This message was already sent', { id: busy.id, messageId: busy.messageId, at: busy.releasedAt?.toISOString() ?? null });
    if (busy) throw new AppError(409, 'already_sending', 'This message is being sent', { id: busy.id, messageId: busy.messageId });
    throw notFound('Scheduled message');
  }
  if (row.state === 'scheduled') await dropBlobs(ctx, row);
  return { cancelled: row.state === 'scheduled' };
}

/** Send now: released straight away, as if its time had come. */
export async function sendScheduledNow(ctx: AppContext, me: string, id: string): Promise<ScheduledDTO> {
  const [row] = await ctx.db.select().from(scheduledMessages).where(and(eq(scheduledMessages.id, id), eq(scheduledMessages.senderId, me))).limit(1);
  if (!row) throw notFound('Scheduled message');
  if (row.state !== 'scheduled') return dto(row);
  return dto(await release(ctx, row));
}

/** Cancel these waiting rows (chat deleted, blocked): their files go too, and the sender hears why. */
async function cancelRows(ctx: AppContext, rows: Row[], reason: string) {
  for (const r of rows) {
    const [done] = await ctx.db.update(scheduledMessages).set({ state: 'cancelled', error: reason, input: {}, releasedAt: new Date() })
      .where(and(eq(scheduledMessages.id, r.id), eq(scheduledMessages.state, r.state))).returning({ id: scheduledMessages.id });
    if (!done) continue;
    await dropBlobs(ctx, r);
    ctx.realtime.toUser(r.senderId, 'scheduled:failed', { id: r.id, chatId: r.chatId, messageId: r.messageId, error: reason });
  }
}

/** `blocker` blocked `b`: the blocker's own waiting messages in their direct chat are cancelled. b's stay and are
 *  accepted but never delivered when due, so b can't learn about the block. */
export async function cancelScheduledForBlock(ctx: AppContext, blocker: string, b: string): Promise<void> {
  const a = blocker;
  const rows = await ctx.db.select().from(scheduledMessages)
    .innerJoin(chats, and(eq(chats.id, scheduledMessages.chatId), eq(chats.type, 'direct')))
    .where(and(eq(scheduledMessages.senderId, a), eq(scheduledMessages.state, 'scheduled'),
      sql`${scheduledMessages.chatId} in (select chat_id from chat_members where user_id = ${a}) and ${scheduledMessages.chatId} in (select chat_id from chat_members where user_id = ${b})`));
  await cancelRows(ctx, rows.map((r) => r.scheduled_messages), 'user_unavailable');
}

/** Chat deleted for me: my waiting messages there are cancelled. */
export async function cancelScheduledForChat(ctx: AppContext, me: string, chatId: string): Promise<void> {
  const rows = await ctx.db.select().from(scheduledMessages)
    .where(and(eq(scheduledMessages.senderId, me), eq(scheduledMessages.chatId, chatId), eq(scheduledMessages.state, 'scheduled')));
  await cancelRows(ctx, rows, 'chat_deleted');
}

const CANCELLED_CODES = new Set(['chat_deleted', 'user_unavailable', 'not_a_participant', 'you_blocked']);
/** The chat's name as the sender sees it on the server: group title or the other person's name. */
async function chatNameFor(ctx: AppContext, chatId: string, me: string): Promise<string | undefined> {
  try {
    const [c] = await ctx.db.select({ type: chats.type, title: chats.title }).from(chats).where(eq(chats.id, chatId)).limit(1);
    if (!c) return undefined;
    if (c.type === 'group') return c.title ?? undefined;
    const [o] = await ctx.db.select({ name: users.name }).from(chatMembers).innerJoin(users, eq(users.id, chatMembers.userId))
      .where(and(eq(chatMembers.chatId, chatId), ne(chatMembers.userId, me))).limit(1);
    return o?.name ?? undefined;
  } catch {
    return undefined;
  }
}

const current = async (ctx: AppContext, row: Row) => (await ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, row.id)).limit(1))[0] ?? row;

/** Release one row through relaySend. Claims it first (with the claim time), and the envelopes are stored in the
 *  same transaction that marks it sent under that claim, so a row is never delivered twice. */
async function release(ctx: AppContext, row: Row): Promise<Row> {
  const claimAt = new Date();
  const [claimed] = await ctx.db.update(scheduledMessages).set({ state: 'sending', claimedAt: claimAt })
    .where(and(eq(scheduledMessages.id, row.id), eq(scheduledMessages.state, 'scheduled'))).returning();
  if (!claimed) return current(ctx, row);
  const ours = and(eq(scheduledMessages.id, row.id), eq(scheduledMessages.state, 'sending'), eq(scheduledMessages.claimedAt, claimAt));
  const fail = async (code: string) => {
    const [r] = await ctx.db.update(scheduledMessages).set({ state: CANCELLED_CODES.has(code) ? 'cancelled' : 'failed', error: code.slice(0, 40), input: {}, releasedAt: new Date() })
      .where(ours).returning();
    if (!r) return current(ctx, row);
    await dropBlobs(ctx, claimed);
    ctx.realtime.toUser(row.senderId, 'scheduled:failed', { id: row.id, chatId: row.chatId, messageId: row.messageId, error: code });
    // the phone builds the text in its language; chatName is hidden there for a locked chat
    if (code !== 'chat_deleted') {
      void chatNameFor(ctx, row.chatId, row.senderId).then((chatName) => ctx.push.sendToUser(row.senderId, {
        title: 'PingUp', body: 'A scheduled message couldn’t be sent',
        data: { type: 'scheduled_failed', chatId: row.chatId, ...(chatName ? { chatName: chatName.slice(0, 80) } : {}) },
      }));
    }
    return r ?? claimed;
  };
  try {
    // the chat may have changed since: deleted for me, left, or a block either way
    const [mine] = await ctx.db.select({ leftAt: chatMembers.leftAt, deletedAt: chatMembers.deletedAt, type: chats.type })
      .from(chatMembers).innerJoin(chats, eq(chats.id, chatMembers.chatId))
      .where(and(eq(chatMembers.chatId, row.chatId), eq(chatMembers.userId, row.senderId))).limit(1);
    if (!mine) return await fail('chat_deleted');
    if (mine.leftAt) return await fail('not_a_participant');
    if (mine.deletedAt && mine.deletedAt > row.createdAt) return await fail('chat_deleted');
    if (mine.type === 'direct') {
      // my own block cancels it; theirs is handled by relaySend (accepted, never delivered)
      const others = (await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, row.chatId), ne(chatMembers.userId, row.senderId)))).map((r) => r.id);
      if (await iBlockedAny(ctx.db, row.senderId, others)) return await fail('user_unavailable');
    }
    // a file the TTL sweep already deleted can't be sent
    if ((await purgedMediaKeys(ctx, ownMediaKeys(row.senderId, (claimed.input as Stored).mediaKeys))).length) return await fail('media_expired');
    let sent: Row | undefined;
    const r = await relaySend(ctx, row.senderId, { chatId: row.chatId, messageId: row.messageId, ...(claimed.input as Stored) }, {
      claim: async (tx) => {
        [sent] = await tx.update(scheduledMessages).set({ state: 'sent', input: {}, releasedAt: new Date() }).where(ours).returning();
        return !!sent;
      },
    });
    ctx.realtime.toUser(row.senderId, 'scheduled:sent', { id: row.id, chatId: row.chatId, messageId: row.messageId, at: r.at, rejected: r.rejected });
    return sent ?? claimed;
  } catch (e) {
    // another run re-claimed and sent it meanwhile
    if (e instanceof AppError && e.code === 'already_released') return current(ctx, row);
    if (e instanceof AppError && e.code === 'slow_mode') {
      // group slow mode: it waits its turn
      const wait = Number((e.details as { retryAfter?: number } | undefined)?.retryAfter) || 10;
      const [r] = await ctx.db.update(scheduledMessages).set({ state: 'scheduled', claimedAt: null, sendAt: new Date(Date.now() + wait * 1000) }).where(ours).returning();
      return r ?? current(ctx, row);
    }
    if (e instanceof AppError && e.status >= 400 && e.status < 500) return fail(e.code);
    // a database / network problem: try again later
    logger.warn('scheduled message release failed', { err: (e as Error).message });
    const [r] = await ctx.db.update(scheduledMessages).set({ state: 'scheduled', claimedAt: null }).where(ours).returning();
    return r ?? current(ctx, row);
  }
}

/** Relay everything due. Rows stuck in 'sending' (a crash mid-way) are retried 5 minutes after they were claimed. */
export async function releaseDueMessages(ctx: AppContext, now = new Date()): Promise<number> {
  const stale = new Date(now.getTime() - STUCK_CLAIM_MS);
  await ctx.db.update(scheduledMessages).set({ state: 'scheduled', claimedAt: null })
    .where(and(eq(scheduledMessages.state, 'sending'), or(lt(scheduledMessages.claimedAt, stale), and(isNull(scheduledMessages.claimedAt), lt(scheduledMessages.sendAt, stale)))));
  const due = await ctx.db.select().from(scheduledMessages)
    .where(and(eq(scheduledMessages.state, 'scheduled'), lte(scheduledMessages.sendAt, new Date(now.getTime() + 1000))))
    .orderBy(asc(scheduledMessages.sendAt)).limit(100);
  let sent = 0;
  for (const row of due) if ((await release(ctx, row)).state === 'sent') sent++;
  return sent;
}

/** Finished rows the phone never picked up. */
export async function purgeScheduledMessages(ctx: AppContext, now = new Date()): Promise<number> {
  const gone = await ctx.db.delete(scheduledMessages)
    .where(and(inArray(scheduledMessages.state, ['sent', 'failed', 'cancelled']), lt(scheduledMessages.releasedAt, new Date(now.getTime() - KEEP_FINISHED_MS))))
    .returning({ id: scheduledMessages.id });
  return gone.length;
}

/** One timer per server, set for the next due message, so the database can sleep in between. */
const timers = new WeakMap<AppContext, ReturnType<typeof setTimeout>>();
const MAX_WAIT_MS = 6 * 3_600_000;

export async function armScheduledMessages(ctx: AppContext, opts: { retry?: boolean } = {}): Promise<void> {
  try {
    const [next] = await ctx.db.select({ at: scheduledMessages.sendAt }).from(scheduledMessages)
      .where(eq(scheduledMessages.state, 'scheduled')).orderBy(asc(scheduledMessages.sendAt)).limit(1);
    stopScheduledMessages(ctx);
    if (!next) return;
    const left = next.at.getTime() - Date.now();
    const wait = left <= 0 ? (opts.retry ? 60_000 : 250) : Math.min(left, MAX_WAIT_MS);
    const t = setTimeout(() => {
      timers.delete(ctx);
      void releaseDueMessages(ctx)
        .catch((e) => logger.warn('scheduled messages failed', { err: (e as Error).message }))
        .finally(() => void armScheduledMessages(ctx, { retry: true }));
    }, wait);
    t.unref();
    timers.set(ctx, t);
  } catch (e) {
    logger.warn('message scheduler failed', { err: (e as Error).message });
  }
}

export function stopScheduledMessages(ctx: AppContext) {
  const t = timers.get(ctx);
  if (t) clearTimeout(t);
  timers.delete(ctx);
}
