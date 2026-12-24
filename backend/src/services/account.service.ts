import { verify } from '@node-rs/argon2';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { callEvents, chatMembers, chats, crashReports, messages, relayMedia, scheduledStatuses, statuses, users, type Status, type User } from '../db/schema.js';
import { AppError, badRequest, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { consumeOtp, consumeOtpForUser, requestOtpForUser } from './auth.service.js';
import { leaveAllCommunities } from './community.service.js';
import { exitGroup } from './group.service.js';
import { deleteOwnedObject, ENC_MIME, keyFromMediaUrl } from './media.service.js';
import { statusFiles } from './status.service.js';

/** Account deletion (Google Play User Data policy + DPDP Act right to erasure). */

export interface DeleteProof { password?: string; code?: string }

/** Email a 6-digit "confirm deletion" code to the account's registered address. */
/** Returns whether a code went out (false inside the resend cooldown: the last one is still valid). */
export async function requestDeletionCode(ctx: AppContext, userId: string): Promise<boolean> {
  const [u] = await ctx.db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u) throw notFound('User');
  return requestOtpForUser(ctx, u, 'delete');
}

/** Re-authentication before an irreversible delete: the account password, or (for Google-only accounts, or anyone
 *  who forgot it) a code emailed to the registered address. */
async function checkProof(ctx: AppContext, user: User, proof: DeleteProof) {
  if (proof.password) {
    const ok = user.passwordHash ? await verify(user.passwordHash, proof.password).catch(() => false) : false;
    if (!ok) {
      logger.security('account_delete_denied', { userId: user.id });
      // 403, not 401: the session is fine, only the re-authentication failed
      throw new AppError(403, 'invalid_password', 'That password is wrong');
    }
    return;
  }
  if (proof.code) {
    // counted per signed-in account: wrong codes typed on the public web page can't block the owner here
    await consumeOtpForUser(ctx, user, 'delete', proof.code).catch((e: unknown) => {
      throw e instanceof AppError && e.status === 401 ? new AppError(403, e.code, e.message, e.details) : e;
    });
    return;
  }
  throw badRequest('proof_required', user.passwordHash ? 'Enter your password to delete your account' : 'Enter the code we emailed you to delete your account');
}

export async function deleteAccountWithProof(ctx: AppContext, userId: string, proof: DeleteProof) {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw notFound('User');
  await checkProof(ctx, user, proof);
  return deleteAccount(ctx, user.id, 'app');
}

/** Web deletion page: the emailed code alone proves ownership of the account. */
export async function deleteAccountByEmailCode(ctx: AppContext, email: string, code: string, ip?: string) {
  const user = await consumeOtp(ctx, email, 'delete', code, ip);
  return deleteAccount(ctx, user.id, 'web');
}

/** The erase itself. Idempotent-ish: a second call for a gone user is a 404. */
export async function deleteAccount(ctx: AppContext, userId: string, via: 'app' | 'web') {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw notFound('User');

  // 1. leave every community, then every group, properly (system message, admin hand-over) while the account still exists
  const communitiesLeft = await leaveAllCommunities(ctx, userId);
  const groups = await ctx.db
    .select({ id: chatMembers.chatId })
    .from(chatMembers)
    .innerJoin(chats, and(eq(chats.id, chatMembers.chatId), eq(chats.type, 'group')))
    .where(and(eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)));
  for (const g of groups) {
    await exitGroup(ctx, userId, g.id).catch((e) => logger.warn('account delete: group exit failed', { chatId: g.id, err: (e as Error).message }));
  }

  // 2. the files this account uploaded that are still in cloud storage
  const files: { key: string; mime: string }[] = [];
  const avatarKey = keyFromMediaUrl(user.avatarUrl);
  if (avatarKey) files.push({ key: avatarKey, mime: 'image/jpeg' });
  // every file behind a status: photo / video / voice, song and sticker layer
  const statusRows = await ctx.db.select({ media: statuses.media, music: statuses.music, overlay: statuses.overlay }).from(statuses).where(eq(statuses.userId, userId));
  for (const r of statusRows) for (const f of statusFiles(r)) files.push({ key: f.key, mime: f.mimeType });
  // scheduled statuses cascade away with the user, so their uploads are collected here; a reshare's file stays with its owner
  const scheduled = await ctx.db.select({ payload: scheduledStatuses.payload }).from(scheduledStatuses).where(eq(scheduledStatuses.userId, userId));
  for (const { payload: p } of scheduled as { payload: Partial<Pick<Status, 'media' | 'music' | 'overlay'>> }[]) {
    for (const f of statusFiles({ media: p.media ?? null, music: p.music ?? null, overlay: p.overlay ?? null }, userId)) {
      if (f.owner === userId) files.push({ key: f.key, mime: f.mimeType });
    }
  }
  // cover photos of calls they scheduled (built-in "preset:" covers have no file)
  const covers = await ctx.db.select({ cover: callEvents.cover }).from(callEvents).where(eq(callEvents.hostId, userId));
  for (const c of covers) {
    const key = keyFromMediaUrl(c.cover);
    if (key) files.push({ key, mime: 'image/jpeg' });
  }
  const blobs = await ctx.db.select({ key: relayMedia.key }).from(relayMedia).where(and(eq(relayMedia.uploaderId, userId), isNull(relayMedia.purgedAt)));
  for (const b of blobs) files.push({ key: b.key, mime: ENC_MIME });
  // legacy plaintext chat files (pre-E2EE mode) that weren't purged yet
  const legacy = await ctx.db
    .select({ key: sql<string | null>`${messages.media}->>'key'`, mime: sql<string | null>`${messages.media}->>'mimeType'` })
    .from(messages)
    .where(and(eq(messages.senderId, userId), isNotNull(messages.media), isNull(messages.mediaPurgedAt)));
  for (const r of legacy) if (r.key && r.mime) files.push({ key: r.key, mime: r.mime });

  const results = await Promise.allSettled(files.map((f) => deleteOwnedObject(ctx, userId, f.key, f.mime)));
  const failed = results.filter((r) => r.status === 'rejected' || r.value === false).length;

  // opt-in crash reports (also cascade; explicit so it never depends on the foreign key)
  await ctx.db.delete(crashReports).where(eq(crashReports.userId, userId));
  // 3. one statement: everything keyed on the user cascades (see the doc comment above)
  await ctx.db.delete(users).where(eq(users.id, userId));

  // 4. kick every live socket; the sessions are already gone, so tokens stop working at once
  ctx.realtime.disconnectUser(userId, 'account_deleted');
  // pseudonymous id only — no email, name or number in the log
  logger.security('account_deleted', { userId, via, files: files.length, filesFailed: failed, groupsLeft: groups.length, communitiesLeft });
  return { deleted: true as const, filesDeleted: files.length - failed };
}
