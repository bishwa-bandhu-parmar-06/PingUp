import { verify } from '@node-rs/argon2';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { callEvents, chatMembers, chats, messages, relayMedia, statuses, users, type User } from '../db/schema.js';
import { AppError, badRequest, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { consumeOtp, requestOtpForUser } from './auth.service.js';
import { exitGroup } from './group.service.js';
import { deleteOwnedObject, ENC_MIME, keyFromMediaUrl } from './media.service.js';
import { statusFiles } from './status.service.js';

/**
 * Account deletion (Google Play User Data policy + DPDP Act right to erasure).
 *
 * What is erased: profile (name, username, email, mobile + its hash, photo, About history), password
 * hash, Google link, every device session and push token, public encryption keys and one-time pre-keys,
 * queued ciphertext to or from the account, call history, status updates, block lists, reactions,
 * receipts, stars, poll votes and consent records — all by `ON DELETE CASCADE` from `users` — plus the
 * user's uploaded files in cloud storage (avatar, status media, undelivered encrypted chat blobs).
 *
 * What is not ours to erase: copies of messages already delivered to other people's phones (E2EE: we
 * never had them). Groups the user was in keep working; if they were the last admin, the longest-standing
 * member becomes admin. Abuse reports they filed or that name them are kept (links nulled) for the
 * grievance / legal-hold period.
 */

export interface DeleteProof { password?: string; code?: string }

/** Email a 6-digit "confirm deletion" code to the account's registered address. */
/** Returns whether a code went out (false inside the resend cooldown: the last one is still valid). */
export async function requestDeletionCode(ctx: AppContext, userId: string): Promise<boolean> {
  const [u] = await ctx.db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u) throw notFound('User');
  return requestOtpForUser(ctx, u, 'delete');
}

/**
 * Re-authentication before an irreversible delete: the account password, or (for Google-only accounts,
 * or anyone who forgot it) a code emailed to the registered address.
 */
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
    const owner = await consumeOtp(ctx, user.email, 'delete', proof.code).catch((e: unknown) => {
      throw e instanceof AppError && e.status === 401 ? new AppError(403, e.code, e.message, e.details) : e;
    });
    if (owner.id !== user.id) throw new AppError(403, 'invalid_code', 'That code is wrong or has expired');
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
export async function deleteAccountByEmailCode(ctx: AppContext, email: string, code: string) {
  const user = await consumeOtp(ctx, email, 'delete', code);
  return deleteAccount(ctx, user.id, 'web');
}

/** The erase itself. Idempotent-ish: a second call for a gone user is a 404. */
export async function deleteAccount(ctx: AppContext, userId: string, via: 'app' | 'web') {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw notFound('User');

  // 1. leave every group properly (system message, admin hand-over) while the account still exists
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

  // 3. one statement: everything keyed on the user cascades (see the doc comment above)
  await ctx.db.delete(users).where(eq(users.id, userId));

  // 4. kick every live socket; the sessions are already gone, so tokens stop working at once
  ctx.realtime.disconnectUser(userId, 'account_deleted');
  // pseudonymous id only — no email, name or number in the log
  logger.security('account_deleted', { userId, via, files: files.length, filesFailed: failed, groupsLeft: groups.length });
  return { deleted: true as const, filesDeleted: files.length - failed };
}
