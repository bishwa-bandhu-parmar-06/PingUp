import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { identityKeys, oneTimePreKeys } from '../db/schema.js';
import { notFound, tooMany } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { blockedBetween, isBlockedEitherWay, relatedUserIds } from './user.service.js';

/**
 * Public-key directory for end-to-end encryption (X3DH pre-key bundles). The server only ever stores
 * PUBLIC keys: an identity key, a signed pre-key (+ its signature) and a pool of one-time pre-keys.
 * Private keys never leave the phone.
 */

export const MAX_ONE_TIME_KEYS = 200;

export interface BundleUpload {
  registrationId: number;
  identityKey: string;
  signedPreKey: { keyId: number; publicKey: string; signature: string };
  oneTimePreKeys: { keyId: number; publicKey: string }[];
  /** reinstall / new phone: drop every old one-time key first */
  replace?: boolean;
}

export interface PreKeyBundleDTO {
  userId: string;
  registrationId: number;
  identityKey: string;
  signedPreKey: { keyId: number; publicKey: string; signature: string };
  oneTimePreKey: { keyId: number; publicKey: string } | null;
}

/**
 * Upload my bundle. A different identity key than before means the app was reinstalled (or the data
 * cleared): the old one-time keys are useless and are dropped, and everyone I chat with is told so
 * their phones reset the session and show "Your security code with … changed".
 */
export async function uploadBundle(ctx: AppContext, me: string, b: BundleUpload): Promise<{ count: number; identityChanged: boolean }> {
  const [prev] = await ctx.db.select({ identityKey: identityKeys.identityKey }).from(identityKeys).where(eq(identityKeys.userId, me)).limit(1);
  const identityChanged = !!prev && prev.identityKey !== b.identityKey;
  const now = new Date();
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(identityKeys)
      .values({
        userId: me, registrationId: b.registrationId, identityKey: b.identityKey,
        signedPreKeyId: b.signedPreKey.keyId, signedPreKey: b.signedPreKey.publicKey, signedPreKeySig: b.signedPreKey.signature, updatedAt: now,
      })
      .onConflictDoUpdate({
        target: identityKeys.userId,
        set: {
          registrationId: b.registrationId, identityKey: b.identityKey,
          signedPreKeyId: b.signedPreKey.keyId, signedPreKey: b.signedPreKey.publicKey, signedPreKeySig: b.signedPreKey.signature, updatedAt: now,
        },
      });
    if (identityChanged || b.replace) await tx.delete(oneTimePreKeys).where(eq(oneTimePreKeys.userId, me));
    if (b.oneTimePreKeys.length) {
      await tx.insert(oneTimePreKeys).values(b.oneTimePreKeys.map((k) => ({ userId: me, keyId: k.keyId, publicKey: k.publicKey }))).onConflictDoNothing();
    }
    // never more than MAX_ONE_TIME_KEYS waiting (oldest go first)
    await tx.execute(sql`delete from one_time_pre_keys where user_id = ${me} and key_id in (
      select key_id from one_time_pre_keys where user_id = ${me} order by created_at desc, key_id desc offset ${MAX_ONE_TIME_KEYS})`);
  });
  if (identityChanged) {
    const audience = await relatedUserIds(ctx.db, me);
    ctx.realtime.toUsers(audience, 'keys:changed', { userId: me });
    logger.info('identity key changed', { audience: audience.length });
  }
  return { count: await countKeys(ctx, me), identityChanged };
}

export async function countKeys(ctx: AppContext, me: string): Promise<number> {
  const [r] = await ctx.db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(oneTimePreKeys).where(eq(oneTimePreKeys.userId, me));
  return r?.n ?? 0;
}

/** For the phone's "do I need to upload / replenish?" check. */
export async function keyStatus(ctx: AppContext, me: string) {
  const [id] = await ctx.db.select().from(identityKeys).where(eq(identityKeys.userId, me)).limit(1);
  return { count: await countKeys(ctx, me), identityKey: id?.identityKey ?? null, signedPreKeyId: id?.signedPreKeyId ?? null };
}

/**
 * Someone's bundle, popping ONE one-time pre-key atomically (DELETE … RETURNING on a row locked with
 * SKIP LOCKED: two phones fetching at once never get the same key). When the pool is empty the bundle
 * has no one-time key — X3DH still works (with slightly weaker replay protection) until they refill.
 */
export async function fetchBundle(ctx: AppContext, me: string, userId: string): Promise<PreKeyBundleDTO> {
  if (userId !== me && (await isBlockedEitherWay(ctx.db, me, userId))) throw notFound('Keys');
  const [id] = await ctx.db.select().from(identityKeys).where(eq(identityKeys.userId, userId)).limit(1);
  if (!id) throw notFound('Keys');
  // anti-draining: one person can't burn someone's one-time keys by fetching over and over (a real
  // phone needs one per new session). Past the allowance the bundle comes without one — still secure.
  if (!takeOtkAllowance(me, userId)) return bundleOf(userId, id, null);
  const popped = await ctx.db.execute(sql`
    delete from one_time_pre_keys
    where (user_id, key_id) = (
      select user_id, key_id from one_time_pre_keys where user_id = ${userId}
      order by created_at, key_id limit 1 for update skip locked)
    returning key_id, public_key`);
  const rows = (popped as unknown as { rows: { key_id: number; public_key: string }[] }).rows ?? [];
  const otk = rows[0];
  if (otk) {
    const left = await countKeys(ctx, userId);
    // tell the owner to top up (their phone also checks on every connect)
    if (left < 20) ctx.realtime.toUser(userId, 'keys:low', { count: left });
  }
  return bundleOf(userId, id, otk ? { keyId: Number(otk.key_id), publicKey: otk.public_key } : null);
}

const bundleOf = (userId: string, id: typeof identityKeys.$inferSelect, oneTimePreKey: PreKeyBundleDTO['oneTimePreKey']): PreKeyBundleDTO => ({
  userId,
  registrationId: id.registrationId,
  identityKey: id.identityKey,
  signedPreKey: { keyId: id.signedPreKeyId, publicKey: id.signedPreKey, signature: id.signedPreKeySig },
  oneTimePreKey,
});

/** Per requester→target: at most OTK_PER_HOUR one-time keys an hour (in memory; one instance). */
export const OTK_PER_HOUR = 5;
const otkTaken = new Map<string, number[]>();
function takeOtkAllowance(me: string, target: string, now = Date.now()): boolean {
  if (otkTaken.size > 50_000) otkTaken.clear(); // bounded memory
  const k = `${me}>${target}`;
  const recent = (otkTaken.get(k) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= OTK_PER_HOUR) {
    otkTaken.set(k, recent);
    return false;
  }
  recent.push(now);
  otkTaken.set(k, recent);
  return true;
}
/** Tests: forget the allowance bookkeeping. */
export const resetOtkAllowance = () => { otkTaken.clear(); identityTaken.clear(); };

/** Current identity keys (no one-time key popped) — for security codes and reinstall detection. */
export async function identities(ctx: AppContext, me: string, userIds: string[]): Promise<Record<string, string | null>> {
  // a budget of ids looked up per hour: enough for a phone re-checking all its chats, too little to
  // sweep the directory for "who has keys"
  if (!takeIdentityAllowance(me, userIds.length)) throw tooMany('Too many key lookups — try again later');
  // a block either way hides the keys, like fetchBundle does
  const hidden = await blockedBetween(ctx.db, me, userIds.filter((u) => u !== me));
  const asked = userIds.filter((u) => !hidden.has(u));
  const rows = asked.length
    ? await ctx.db.select({ userId: identityKeys.userId, identityKey: identityKeys.identityKey }).from(identityKeys).where(inArray(identityKeys.userId, asked))
    : [];
  const map = new Map(rows.map((r) => [r.userId, r.identityKey]));
  return Object.fromEntries(userIds.map((u) => [u, map.get(u) ?? null]));
}

/** Identity lookups per requester per hour (in memory, like the HTTP rate limits — see middleware/rateLimit.ts). */
export const IDENTITY_LOOKUPS_PER_HOUR = 20_000;
const identityTaken = new Map<string, { at: number; n: number }[]>();
function takeIdentityAllowance(me: string, n: number, now = Date.now()): boolean {
  if (identityTaken.size > 50_000) identityTaken.clear(); // bounded memory
  const recent = (identityTaken.get(me) ?? []).filter((x) => now - x.at < 3_600_000);
  const used = recent.reduce((s, x) => s + x.n, 0);
  if (used + n > IDENTITY_LOOKUPS_PER_HOUR) {
    identityTaken.set(me, recent);
    return false;
  }
  recent.push({ at: now, n });
  identityTaken.set(me, recent);
  return true;
}

/** Test / admin helper: how many one-time keys someone has left. */
export const oneTimeKeyIds = async (ctx: AppContext, userId: string) =>
  (await ctx.db.select({ keyId: oneTimePreKeys.keyId }).from(oneTimePreKeys).where(and(eq(oneTimePreKeys.userId, userId)))).map((r) => r.keyId);
