import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { and, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import type { Tx } from '../db/index.js';
import { sessions, users, type User } from '../db/schema.js';
import { hmacHex, randomToken } from '../utils/crypto.js';

/** Stored form of a refresh token: HMAC with JWT_REFRESH_SECRET (never the token itself). */
const refreshHash = (ctx: { config: { jwtRefreshSecret: string } }, token: string) => hmacHex(ctx.config.jwtRefreshSecret, token);
import { unauthorized } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { FORCE_LOGOUT_MESSAGES, type ForceLogoutReason } from './realtime.js';

const ISSUER = 'pingup';
const AUDIENCE = 'pingup-app';
/** Two refreshes of the same token within this window (app resumed twice, flaky network retry) are not treated as theft. */
export const REFRESH_REUSE_GRACE_MS = 30_000;

export interface Device { name?: string; platform?: 'ios' | 'android' | 'web' | 'other' }
export interface AccessClaims { sub: string; did: string; tv: number }
export interface TokenPair { accessToken: string; refreshToken: string; expiresIn: number; deviceId: string }

/** Access token: short-lived JWT (default 30 min) carrying user id, device id and token version. */
export function signAccess(ctx: AppContext, userId: string, deviceId: string, tokenVersion: number) {
  return jwt.sign({ did: deviceId, tv: tokenVersion } satisfies Omit<AccessClaims, 'sub'>, ctx.config.jwt.accessSecret, {
    algorithm: 'HS256',
    subject: userId,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: ctx.config.jwt.accessTtlSeconds,
  });
}

export function verifyAccess(ctx: AppContext, token: string): AccessClaims {
  try {
    const p = jwt.verify(token, ctx.config.jwt.accessSecret, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE }) as jwt.JwtPayload;
    if (typeof p.sub !== 'string' || typeof p.did !== 'string' || typeof p.tv !== 'number') throw new Error('claims');
    return { sub: p.sub, did: p.did, tv: p.tv };
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw unauthorized('token_expired', 'Access token expired — refresh it');
    throw unauthorized('invalid_token', 'Invalid access token');
  }
}

/** The device (refresh family) still has a live token and the user's token version matches. */
export async function isAccessLive(ctx: AppContext, claims: AccessClaims): Promise<boolean> {
  const [row] = await ctx.db
    .select({ tv: users.tokenVersion })
    .from(users)
    .where(
      and(
        eq(users.id, claims.sub),
        sql`exists (select 1 from ${sessions} s where s.family_id = ${claims.did} and s.user_id = ${users.id} and s.revoked_at is null and s.expires_at > now())`,
      ),
    )
    .limit(1);
  return !!row && row.tv === claims.tv;
}

const refreshExpiry = (ctx: AppContext) => new Date(Date.now() + ctx.config.jwt.refreshTtlDays * 86_400_000);

/** Every change to someone's sessions takes this lock first, so a refresh or login can't slip past a sign-out. */
async function lockUser(tx: Tx, userId: string) {
  const [u] = await tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, userId)).limit(1).for('no key update');
  return u;
}

/** New device login → new refresh family. */
export async function issueSession(ctx: AppContext, user: Pick<User, 'id' | 'tokenVersion'>, device?: Device): Promise<TokenPair> {
  const refreshToken = randomToken();
  const familyId = randomUUID();
  const replaced = await ctx.db.transaction(async (tx) => {
    // the password was reset while this login was being checked: the reset wins
    if ((await lockUser(tx, user.id))?.tokenVersion !== user.tokenVersion) throw unauthorized('invalid_credentials', 'Your account was just changed — please log in again');
    await tx.insert(sessions).values({
      userId: user.id,
      familyId,
      tokenHash: refreshHash(ctx, refreshToken),
      deviceName: device?.name?.slice(0, 80),
      platform: device?.platform,
      expiresAt: refreshExpiry(ctx),
    });
    return ctx.config.login.singleDevice ? revokeOthersIn(tx, user.id, familyId, 'signed_in_elsewhere') : [];
  });
  logger.security('session_created', { userId: user.id, sessionId: familyId, platform: device?.platform ?? null });
  announceSignOut(ctx, user.id, familyId, replaced, 'signed_in_elsewhere');
  return { accessToken: signAccess(ctx, user.id, familyId, user.tokenVersion), refreshToken, expiresIn: ctx.config.jwt.accessTtlSeconds, deviceId: familyId };
}

const REUSED = 'Session is no longer valid — please log in again';

/** Rotate a refresh token. The old one keeps working until its replacement is used (the reply may have been lost)
 *  or for a short grace window; any later reuse revokes the whole device. */
export async function rotateRefresh(ctx: AppContext, rawToken: string): Promise<TokenPair & { userId: string }> {
  const byToken = eq(sessions.tokenHash, refreshHash(ctx, rawToken));
  const [seen] = await ctx.db.select({ userId: sessions.userId }).from(sessions).where(byToken).limit(1);
  if (!seen) throw unauthorized('invalid_refresh', 'Session not found — please log in again');
  const refreshToken = randomToken();

  const out = await ctx.db.transaction(async (tx) => {
    const user = await lockUser(tx, seen.userId);
    if (!user) throw unauthorized('invalid_refresh', 'Account no longer exists');
    const [row] = await tx.select().from(sessions).where(byToken).limit(1);
    if (!row) throw unauthorized('invalid_refresh', 'Session not found — please log in again');
    if (row.expiresAt.getTime() <= Date.now()) throw unauthorized('refresh_expired', 'Session expired — please log in again');
    // single-device login replaced this phone: say so (not a theft signal, nothing more to revoke)
    if (row.revokedAt && row.revokeReason === 'signed_in_elsewhere') throw unauthorized('signed_in_elsewhere', FORCE_LOGOUT_MESSAGES.signed_in_elsewhere);

    // A replacement's lastUsedAt equals its parent's rotatedAt: that links them, so times must never repeat.
    const at = new Date(Math.max(Date.now(), row.lastUsedAt.getTime() + 1, (row.rotatedAt?.getTime() ?? 0) + 1));
    const family = eq(sessions.familyId, row.familyId);
    let { pushToken } = row;
    if (row.revokedAt) {
      if (!row.rotatedAt) return { row, user: null };
      const live = await tx.select({ id: sessions.id }).from(sessions).where(and(family, isNull(sessions.revokedAt))).limit(1);
      const next = await tx.select().from(sessions).where(and(family, eq(sessions.lastUsedAt, row.rotatedAt), ne(sessions.id, row.id)));
      const unused = next.some((n) => !n.revokedAt) && next.every((n) => !n.rotatedAt);
      const inGrace = Date.now() - row.rotatedAt.getTime() < REFRESH_REUSE_GRACE_MS;
      if (inGrace && !live.length) throw unauthorized('refresh_reused', REUSED);
      if (!live.length || !(unused || inGrace)) return { row, user: null };
      pushToken = next.find((n) => n.pushToken)?.pushToken ?? pushToken;
      if (unused) {
        await tx.update(sessions).set({ rotatedAt: at }).where(eq(sessions.id, row.id));
        await tx.update(sessions).set({ lastUsedAt: at }).where(inArray(sessions.id, next.map((n) => n.id)));
      }
    } else {
      await tx.update(sessions).set({ revokedAt: at, rotatedAt: at }).where(eq(sessions.id, row.id));
      // the phone kept this token, so other replacements made for the same lost reply end here
      await tx.update(sessions).set({ revokedAt: at }).where(and(family, eq(sessions.lastUsedAt, row.lastUsedAt), ne(sessions.id, row.id), isNull(sessions.revokedAt)));
    }
    await tx.insert(sessions).values({
      userId: row.userId,
      familyId: row.familyId,
      tokenHash: refreshHash(ctx, refreshToken),
      deviceName: row.deviceName,
      platform: row.platform,
      pushToken,
      createdAt: row.createdAt,
      lastUsedAt: at,
      expiresAt: refreshExpiry(ctx), // rolling: every refresh extends the session
    });
    return { row, user };
  });

  const { familyId, userId } = out.row;
  if (!out.user) {
    await revokeFamily(ctx, familyId); // token theft / replay → kill the device session
    logger.security('refresh_token_reuse', { userId, sessionId: familyId });
    throw unauthorized('refresh_reused', REUSED);
  }
  return {
    userId,
    accessToken: signAccess(ctx, userId, familyId, out.user.tokenVersion),
    refreshToken,
    expiresIn: ctx.config.jwt.accessTtlSeconds,
    deviceId: familyId,
  };
}

/** Single-device login: sign out every other device of this account, in the database first (their refresh tokens
 *  stop working at once) and then live (`force_logout` over their sockets). */
export async function revokeOtherDevices(ctx: AppContext, userId: string, keepFamilyId: string, reason: ForceLogoutReason) {
  const families = await ctx.db.transaction(async (tx) => {
    await lockUser(tx, userId);
    return revokeOthersIn(tx, userId, keepFamilyId, reason);
  });
  announceSignOut(ctx, userId, keepFamilyId, families, reason);
  return families.length;
}

async function revokeOthersIn(tx: Tx, userId: string, keepFamilyId: string, reason: ForceLogoutReason): Promise<string[]> {
  const rows = await tx
    .update(sessions)
    .set({ revokedAt: new Date(), revokeReason: reason })
    .where(and(eq(sessions.userId, userId), ne(sessions.familyId, keepFamilyId), isNull(sessions.revokedAt)))
    .returning({ familyId: sessions.familyId });
  const families = [...new Set(rows.map((r) => r.familyId))];
  // rotated (already revoked) rows of those devices carry the reason too, so a late refresh with an
  // older token of theirs is answered the same way
  if (families.length) await tx.update(sessions).set({ revokeReason: reason }).where(and(inArray(sessions.familyId, families), isNull(sessions.revokeReason)));
  return families;
}

function announceSignOut(ctx: AppContext, userId: string, keepFamilyId: string, families: string[], reason: ForceLogoutReason) {
  if (!families.length) return;
  for (const f of families) ctx.realtime.forceLogout(f, reason);
  logger.security('other_devices_signed_out', { userId, sessionId: keepFamilyId, count: families.length, reason });
}

export async function revokeFamily(ctx: AppContext, familyId: string) {
  const [owner] = await ctx.db.select({ userId: sessions.userId }).from(sessions).where(eq(sessions.familyId, familyId)).limit(1);
  if (owner) {
    await ctx.db.transaction(async (tx) => {
      await lockUser(tx, owner.userId);
      await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
    });
  }
  ctx.realtime.disconnectSession(familyId);
}

/** Logout by refresh token (works even when the access token has expired). */
export async function revokeByRefreshToken(ctx: AppContext, rawToken: string) {
  const [row] = await ctx.db.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.tokenHash, refreshHash(ctx, rawToken))).limit(1);
  if (row) await revokeFamily(ctx, row.familyId);
}

export async function revokeAllForUser(ctx: AppContext, userId: string) {
  await ctx.db.transaction(async (tx) => {
    await lockUser(tx, userId);
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  });
}

/** Active devices for the "Linked devices" screen. */
export async function listDevices(ctx: AppContext, userId: string) {
  return ctx.db
    .select({ id: sessions.familyId, name: sessions.deviceName, platform: sessions.platform, createdAt: sessions.createdAt, lastUsedAt: sessions.lastUsedAt })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())));
}

/** Short-lived token proving an OTP was verified for a password reset. */
export function signResetToken(ctx: AppContext, userId: string, tokenVersion: number) {
  return jwt.sign({ purpose: 'pwreset', tv: tokenVersion }, ctx.config.jwt.accessSecret, {
    algorithm: 'HS256', subject: userId, issuer: ISSUER, audience: 'pingup-reset', expiresIn: 15 * 60,
  });
}
export function verifyResetToken(ctx: AppContext, token: string): { sub: string; tv: number } {
  try {
    const p = jwt.verify(token, ctx.config.jwt.accessSecret, { algorithms: ['HS256'], issuer: ISSUER, audience: 'pingup-reset' }) as jwt.JwtPayload;
    if (p.purpose !== 'pwreset' || typeof p.sub !== 'string' || typeof p.tv !== 'number') throw new Error('claims');
    return { sub: p.sub, tv: p.tv };
  } catch {
    throw unauthorized('invalid_reset_token', 'This reset link has expired — request a new code');
  }
}
