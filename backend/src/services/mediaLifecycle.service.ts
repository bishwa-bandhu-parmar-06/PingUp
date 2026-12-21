import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { chatMembers, chats, mediaDownloads, messages } from '../db/schema.js';
import { logger } from '../utils/logger.js';
import { deleteStoredObject } from './media.service.js';

/**
 * Media lifecycle — PingUp keeps the cloud copy only as long as it's needed for delivery:
 *  1. Phones save every file in their private PingUp/ folder and ACK the download ("media:downloaded").
 *  2. Once every recipient of every message that uses a file has it, the cloud copy is deleted.
 *  3. Files nobody fetched are deleted after MEDIA_TTL_DAYS (counted from the newest message using it).
 *  4. "Delete for everyone" deletes the cloud copy at once (unless a forwarded copy still uses it).
 * "Message yourself" files can be kept as a cloud backup (MEDIA_KEEP_SELF_CHAT). Forwarded messages
 * share one stored file, so a file is only deleted when *all* messages using it qualify.
 */

const running = new WeakMap<AppContext, Set<string>>();

/** Record "this device saved the file" for messages I can see that have media I didn't send. */
export async function markMediaDownloaded(ctx: AppContext, me: string, messageIds: string[]): Promise<{ acked: number }> {
  const ids = [...new Set(messageIds)];
  if (!ids.length) return { acked: 0 };
  const rows = await ctx.db
    .select({ id: messages.id, key: sql<string | null>`${messages.media}->>'key'`, mime: sql<string | null>`${messages.media}->>'mimeType'` })
    .from(messages)
    .innerJoin(chatMembers, and(eq(chatMembers.chatId, messages.chatId), eq(chatMembers.userId, me)))
    .where(and(inArray(messages.id, ids), sql`${messages.media} is not null`, sql`${messages.senderId} is distinct from ${me}`));
  if (!rows.length) return { acked: 0 };
  await ctx.db.insert(mediaDownloads).values(rows.map((r) => ({ messageId: r.id, userId: me }))).onConflictDoNothing();
  if (ctx.config.mediaRetention.deleteAfterDownload) {
    const keys = rows.filter((r) => r.key && r.mime).map((r) => ({ key: r.key!, mimeType: r.mime! }));
    void cleanupMedia(ctx, { keys }).catch((e) => logger.warn('media cleanup failed', { err: (e as Error).message }));
  }
  return { acked: rows.length };
}

export interface MediaRef { id: string; createdAt: Date; deleted: boolean; isSelf: boolean; missing: number }

/** Can this stored file go? Pure — unit-tested. */
export function mediaDeletable(refs: MediaRef[], opts: { now: Date; ttlDays: number; deleteAfterDownload: boolean; keepSelfChat: boolean }): 'downloaded' | 'ttl' | 'deleted' | null {
  const live = refs.filter((r) => !r.deleted);
  if (!live.length) return 'deleted';
  if (opts.keepSelfChat && live.some((r) => r.isSelf)) return null;
  if (opts.deleteAfterDownload && live.every((r) => !r.isSelf && r.missing === 0)) return 'downloaded';
  if (opts.ttlDays > 0) {
    const newest = Math.max(...live.map((r) => r.createdAt.getTime()));
    if (newest < opts.now.getTime() - opts.ttlDays * 86_400_000) return 'ttl';
  }
  return null;
}

/**
 * Sweep: with `keys`, just those files (after a download ACK / delete for everyone); without, up to
 * `limit` files that are old enough to hit the TTL. Returns how many files were deleted.
 */
export async function cleanupMedia(ctx: AppContext, opts: { keys?: { key: string; mimeType: string }[]; now?: Date; limit?: number } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const retention = ctx.config.mediaRetention;
  let candidates = opts.keys;
  if (!candidates) {
    if (retention.ttlDays <= 0) return 0;
    const cutoff = new Date(now.getTime() - retention.ttlDays * 86_400_000);
    const rows = await ctx.db
      .selectDistinct({ key: sql<string>`${messages.media}->>'key'`, mimeType: sql<string>`${messages.media}->>'mimeType'` })
      .from(messages)
      .where(and(sql`${messages.media} is not null`, isNull(messages.mediaPurgedAt), sql`${messages.createdAt} < ${cutoff}`, sql`${messages.media}->>'key' like 'message/%'`))
      .limit(opts.limit ?? 50);
    candidates = rows;
  }
  const busy = running.get(ctx) ?? new Set<string>();
  running.set(ctx, busy);
  let purged = 0;
  for (const { key, mimeType } of candidates) {
    if (!key?.startsWith('message/') || busy.has(key)) continue;
    busy.add(key);
    try {
      const refs = await ctx.db
        .select({
          id: messages.id,
          createdAt: messages.createdAt,
          deleted: sql<boolean>`${messages.deletedForEveryoneAt} is not null`,
          purged: sql<boolean>`${messages.mediaPurgedAt} is not null`,
          isSelf: chats.isSelf,
          // recipients (members when it was sent, not the sender, not hidden from) who haven't ACKed
          missing: sql<number>`(select count(*) from chat_members cm
              where cm.chat_id = ${messages.chatId} and cm.user_id is distinct from ${messages.senderId}
                and cm.joined_at <= ${messages.createdAt} and (cm.left_at is null or cm.left_at >= ${messages.createdAt})
                and not exists (select 1 from message_hides h where h.message_id = ${messages.id} and h.user_id = cm.user_id)
                and not exists (select 1 from media_downloads d where d.message_id = ${messages.id} and d.user_id = cm.user_id))`.mapWith(Number),
        })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(sql`${messages.media}->>'key' = ${key}`);
      if (refs.some((r) => r.purged)) continue;
      const why = mediaDeletable(refs, { now, ...retention });
      if (!why) continue;
      if (!(await deleteStoredObject(ctx, key, mimeType))) continue;
      if (refs.length) await ctx.db.update(messages).set({ mediaPurgedAt: now }).where(sql`${messages.media}->>'key' = ${key}`);
      purged++;
      logger.info('media purged', { why, refs: refs.length });
    } finally {
      busy.delete(key);
    }
  }
  return purged;
}
