import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { chats, pendingMessages } from '../db/schema.js';
import { blockedBetween } from './user.service.js';

/** "Delivered to the phone" (✓✓) from the push itself, while PingUp is closed and can't decrypt yet.
 *  The push carries a signed list of the waiting rows it is about; the phone posts it back, no sign-in needed. */

/** a push names at most this many messages (FCM data must stay under 4 KB) */
export const DELIVERY_MAX_SEQS = 80;
const TOKEN_TTL_S = 7 * 86_400;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const mac = (secret: string, userId: string, exp: number, seqs: string) =>
  createHmac('sha256', `${secret}:push-delivered`).update(`${userId}:${exp}:${seqs}`).digest('base64url');

/** `<exp>.<seq-seq-…>.<mac>`, bound to the recipient. */
export function deliveryToken(secret: string, userId: string, seqs: number[], nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + TOKEN_TTL_S;
  const list = seqs.slice(-DELIVERY_MAX_SEQS).join('-');
  return `${exp}.${list}.${mac(secret, userId, exp, list)}`;
}

/** The seqs a valid, unexpired token names for this user; null otherwise. */
export function verifyDeliveryToken(secret: string, userId: string, token: string, nowMs = Date.now()): number[] | null {
  if (!UUID.test(userId) || typeof token !== 'string' || token.length > 2000) return null;
  const [e, list, got] = token.split('.');
  const exp = Number(e);
  if (!Number.isInteger(exp) || exp * 1000 < nowMs || !list || !got || !/^\d{1,15}(-\d{1,15})*$/.test(list)) return null;
  const want = Buffer.from(mac(secret, userId, exp, list));
  const have = Buffer.from(got);
  if (want.length !== have.length || !timingSafeEqual(want, have)) return null;
  const seqs = list.split('-').map(Number);
  return seqs.length <= DELIVERY_MAX_SEQS ? seqs : null;
}

type Row = { senderId: string; recipientId: string; chatId: string; messageId: string; type: string };

/** Tell each sender, per chat. A 1-to-1 message between people who blocked each other since stays one tick. */
async function announce(ctx: AppContext, rows: Row[]) {
  if (!rows.length) return;
  const chatIds = [...new Set(rows.map((r) => r.chatId))];
  const types = new Map((await ctx.db.select({ id: chats.id, type: chats.type }).from(chats).where(inArray(chats.id, chatIds))).map((c) => [c.id, c.type]));
  const groups = new Map<string, { to: string; chatId: string; by: string; ids: string[] }>();
  const blockCache = new Map<string, Set<string>>();
  for (const r of rows) {
    if (types.get(r.chatId) !== 'group') {
      let blocked = blockCache.get(r.recipientId);
      if (!blocked) blockCache.set(r.recipientId, (blocked = await blockedBetween(ctx.db, r.recipientId, [...new Set(rows.filter((x) => x.recipientId === r.recipientId).map((x) => x.senderId))])));
      if (blocked.has(r.senderId)) continue;
    }
    const k = `${r.senderId}|${r.chatId}|${r.recipientId}`;
    const g = groups.get(k) ?? { to: r.senderId, chatId: r.chatId, by: r.recipientId, ids: [] };
    g.ids.push(r.messageId);
    groups.set(k, g);
  }
  for (const g of groups.values()) ctx.realtime.toUser(g.to, 'relay:delivered', { chatId: g.chatId, userId: g.by, messageIds: g.ids });
}

/** The phone got the push: mark those rows delivered (once) and tell the senders. */
export async function markPushDelivered(ctx: AppContext, userId: string, token: string): Promise<{ delivered: number }> {
  const seqs = verifyDeliveryToken(ctx.config.jwt.accessSecret, userId, token);
  if (!seqs?.length) return { delivered: 0 };
  const rows = await ctx.db
    .update(pendingMessages)
    .set({ deliveredAt: new Date() })
    .where(and(eq(pendingMessages.recipientId, userId), inArray(pendingMessages.seq, seqs), isNull(pendingMessages.deliveredAt)))
    .returning({ senderId: pendingMessages.senderId, recipientId: pendingMessages.recipientId, chatId: pendingMessages.chatId, messageId: pendingMessages.messageId, type: pendingMessages.type });
  await announce(ctx, rows);
  return { delivered: rows.length };
}

/** A sender (re)connects: deliveries that happened while they were away, still waiting for the recipient's app. */
export async function replayDeliveries(ctx: AppContext, senderId: string): Promise<void> {
  const rows = await ctx.db
    .select({ senderId: pendingMessages.senderId, recipientId: pendingMessages.recipientId, chatId: pendingMessages.chatId, messageId: pendingMessages.messageId, type: pendingMessages.type })
    .from(pendingMessages)
    .where(and(eq(pendingMessages.senderId, senderId), isNotNull(pendingMessages.deliveredAt), gt(pendingMessages.createdAt, sql`now() - interval '30 days'`)))
    .orderBy(desc(pendingMessages.deliveredAt))
    .limit(500);
  await announce(ctx, rows);
}
