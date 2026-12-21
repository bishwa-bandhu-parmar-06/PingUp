import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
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

/**
 * Access token: short-lived JWT (default 30 min) carrying user id, device id and token version.
 * Refresh token: 384-bit opaque random string, stored only as SHA-256, rotated on every use with a
 * rolling expiry (default 365 days) — so an app that opens at least once a year never logs out.
 * Each device is a "family" of refresh tokens; logging out revokes the family.
 */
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

/** New device login → new refresh family. */
export async function issueSession(ctx: AppContext, user: Pick<User, 'id' | 'tokenVersion'>, device?: Device): Promise<TokenPair> {
  const refreshToken = randomToken();
  const familyId = randomUUID();
  await ctx.db.insert(sessions).values({
    userId: user.id,
    familyId,
    tokenHash: refreshHash(ctx, refreshToken),
    deviceName: device?.name?.slice(0, 80),
    platform: device?.platform,
    expiresAt: refreshExpiry(ctx),
  });
  logger.security('session_created', { userId: user.id, sessionId: familyId, platform: device?.platform ?? null });
  if (ctx.config.login.singleDevice) await revokeOtherDevices(ctx, user.id, familyId, 'signed_in_elsewhere');
  return { accessToken: signAccess(ctx, user.id, familyId, user.tokenVersion), refreshToken, expiresIn: ctx.config.jwt.accessTtlSeconds, deviceId: familyId };
}

/** Rotate a refresh token. Reuse of an already-rotated token (outside the grace window) revokes the whole device. */
export async function rotateRefresh(ctx: AppContext, rawToken: string): Promise<TokenPair & { userId: string }> {
  const now = new Date();
  const [row] = await ctx.db.select().from(sessions).where(eq(sessions.tokenHash, refreshHash(ctx, rawToken))).limit(1);
  if (!row) throw unauthorized('invalid_refresh', 'Session not found — please log in again');
  if (row.expiresAt <= now) throw unauthorized('refresh_expired', 'Session expired — please log in again');

  if (row.revokedAt && row.revokeReason === 'signed_in_elsewhere') {
    // single-device login replaced this phone: say so (not a theft signal, nothing more to revoke)
    throw unauthorized('signed_in_elsewhere', FORCE_LOGOUT_MESSAGES.signed_in_elsewhere);
  }
  if (row.revokedAt) {
    const benign = row.rotatedAt && now.getTime() - row.rotatedAt.getTime() < REFRESH_REUSE_GRACE_MS;
    // a rotated token whose family is still alive, presented again within the grace window = concurrent refresh
    const familyAlive = benign
      ? (await ctx.db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.familyId, row.familyId), isNull(sessions.revokedAt))).limit(1)).length > 0
      : false;
    if (!familyAlive) {
      if (!benign) {
        await revokeFamily(ctx, row.familyId); // token theft / replay → kill the device session
        logger.security('refresh_token_reuse', { userId: row.userId, sessionId: row.familyId });
      }
      throw unauthorized('refresh_reused', 'Session is no longer valid — please log in again');
    }
  } else {
    // claim the rotation atomically; losing the race falls into the grace path above on the next call
    const claimed = await ctx.db
      .update(sessions)
      .set({ revokedAt: now, rotatedAt: now })
      .where(and(eq(sessions.id, row.id), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    if (!claimed.length) return rotateRefresh(ctx, rawToken);
  }

  const [user] = await ctx.db.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, row.userId)).limit(1);
  if (!user) throw unauthorized('invalid_refresh', 'Account no longer exists');

  const refreshToken = randomToken();
  await ctx.db.insert(sessions).values({
    userId: row.userId,
    familyId: row.familyId,
    tokenHash: refreshHash(ctx, refreshToken),
    deviceName: row.deviceName,
    platform: row.platform,
    pushToken: row.pushToken,
    createdAt: row.createdAt,
    lastUsedAt: now,
    expiresAt: refreshExpiry(ctx), // rolling: every refresh extends the session
  });
  return {
    userId: user.id,
    accessToken: signAccess(ctx, user.id, row.familyId, user.tokenVersion),
    refreshToken,
    expiresIn: ctx.config.jwt.accessTtlSeconds,
    deviceId: row.familyId,
  };
}

/**
 * Single-device login: sign out every other device of this account, in the database first (their
 * refresh tokens stop working at once) and then live (`force_logout` over their sockets).
 */
export async function revokeOtherDevices(ctx: AppContext, userId: string, keepFamilyId: string, reason: ForceLogoutReason) {
  const rows = await ctx.db
    .update(sessions)
    .set({ revokedAt: new Date(), revokeReason: reason })
    .where(and(eq(sessions.userId, userId), ne(sessions.familyId, keepFamilyId), isNull(sessions.revokedAt)))
    .returning({ familyId: sessions.familyId });
  const families = [...new Set(rows.map((r) => r.familyId))];
  if (!families.length) return 0;
  // rotated (already revoked) rows of those devices carry the reason too, so a late refresh with an
  // older token of theirs is answered the same way
  for (const f of families) {
    await ctx.db.update(sessions).set({ revokeReason: reason }).where(and(eq(sessions.familyId, f), isNull(sessions.revokeReason)));
    ctx.realtime.forceLogout(f, reason);
  }
  logger.security('other_devices_signed_out', { userId, sessionId: keepFamilyId, count: families.length, reason });
  return families.length;
}

export async function revokeFamily(ctx: AppContext, familyId: string) {
  await ctx.db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
  ctx.realtime.disconnectSession(familyId);
}

/** Logout by refresh token (works even when the access token has expired). */
export async function revokeByRefreshToken(ctx: AppContext, rawToken: string) {
  const [row] = await ctx.db.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.tokenHash, refreshHash(ctx, rawToken))).limit(1);
  if (row) await revokeFamily(ctx, row.familyId);
}

export async function revokeAllForUser(ctx: AppContext, userId: string) {
  await ctx.db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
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
