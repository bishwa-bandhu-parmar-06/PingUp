import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { chatMembers, chats, identityKeys, oneTimePreKeys } from '../db/schema.js';
import { notFound, tooMany } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { blockedBetween, relatedUserIds } from './user.service.js';

/** Public-key directory for end-to-end encryption (X3DH pre-key bundles). Private keys never leave the phone. */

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

/** Upload my bundle. */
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

/** Someone's bundle (see `bundlesFor`). */
export async function fetchBundle(ctx: AppContext, me: string, userId: string): Promise<PreKeyBundleDTO> {
  const [bundle] = await bundlesFor(ctx, me, [userId]);
  if (!bundle) throw notFound('Keys');
  return bundle;
}

/** Many bundles at once (a group's first message). Anyone without keys or out of reach is `missing`, never an error. */
export async function fetchBundles(ctx: AppContext, me: string, userIds: string[]): Promise<{ bundles: PreKeyBundleDTO[]; missing: string[] }> {
  if (!takeBundleAllowance(me, userIds.length)) throw tooMany('Too many key lookups — try again later');
  const bundles = await bundlesFor(ctx, me, userIds);
  const got = new Set(bundles.map((b) => b.userId));
  return { bundles, missing: userIds.filter((id) => !got.has(id)) };
}

/** Bundles with ONE one-time pre-key popped for each person (DELETE … RETURNING on rows locked with SKIP LOCKED:
 *  two phones fetching at once never get the same key). */
async function bundlesFor(ctx: AppContext, me: string, userIds: string[]): Promise<PreKeyBundleDTO[]> {
  const blocked = await blockedBetween(ctx.db, me, userIds.filter((u) => u !== me));
  // a block hides the keys, except between two members of the same group: group messages still reach both
  const shared = blocked.size ? await inMyGroups(ctx, me, [...blocked]) : new Set<string>();
  const asked = userIds.filter((u) => !blocked.has(u) || shared.has(u));
  const ids = asked.length ? await ctx.db.select().from(identityKeys).where(inArray(identityKeys.userId, asked)) : [];
  // anti-draining: one person can't burn someone's one-time keys by fetching over and over (a real
  // phone needs one per new session). Past the allowance the bundle comes without one — still secure.
  const popFor = ids.map((i) => i.userId).filter((u) => takeOtkAllowance(me, u));
  const otks = new Map<string, NonNullable<PreKeyBundleDTO['oneTimePreKey']>>();
  if (popFor.length) {
    const popped = await ctx.db.execute(sql`
      with picked as materialized (
        select k.user_id, k.key_id
        from (values ${sql.join(popFor.map((u) => sql`(${u}::uuid)`), sql`, `)}) as u(id)
        cross join lateral (
          select user_id, key_id from one_time_pre_keys where user_id = u.id
          order by created_at, key_id limit 1 for update skip locked) k)
      delete from one_time_pre_keys o using picked
      where o.user_id = picked.user_id and o.key_id = picked.key_id
      returning o.user_id, o.key_id, o.public_key`);
    const rows = (popped as unknown as { rows: { user_id: string; key_id: number; public_key: string }[] }).rows ?? [];
    for (const r of rows) otks.set(r.user_id, { keyId: Number(r.key_id), publicKey: r.public_key });
  }
  if (otks.size) {
    const counts = await ctx.db
      .select({ userId: oneTimePreKeys.userId, n: sql<number>`count(*)`.mapWith(Number) })
      .from(oneTimePreKeys)
      .where(inArray(oneTimePreKeys.userId, [...otks.keys()]))
      .groupBy(oneTimePreKeys.userId);
    const left = new Map(counts.map((c) => [c.userId, c.n]));
    // tell the owner to top up (their phone also checks on every connect)
    for (const u of otks.keys()) if ((left.get(u) ?? 0) < 20) ctx.realtime.toUser(u, 'keys:low', { count: left.get(u) ?? 0 });
  }
  return ids.map((id) => bundleOf(id.userId, id, otks.get(id.userId) ?? null));
}

/** Which of `ids` are in a group I'm in right now. */
async function inMyGroups(ctx: AppContext, me: string, ids: string[]): Promise<Set<string>> {
  const rows = await ctx.db
    .selectDistinct({ id: chatMembers.userId })
    .from(chatMembers)
    .innerJoin(chats, and(eq(chats.id, chatMembers.chatId), eq(chats.type, 'group')))
    .where(and(inArray(chatMembers.userId, ids), isNull(chatMembers.leftAt), sql`${chatMembers.chatId} in (select chat_id from chat_members where user_id = ${me} and left_at is null)`));
  return new Set(rows.map((r) => r.id));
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

/** Current identity keys (no one-time key popped) — for security codes and reinstall detection. */
export async function identities(ctx: AppContext, me: string, userIds: string[]): Promise<Record<string, string | null>> {
  // a budget of ids looked up per hour: enough for a phone re-checking all its chats, too little to
  // sweep the directory for "who has keys"
  if (!takeIdentityAllowance(me, userIds.length)) throw tooMany('Too many key lookups — try again later');
  // a block either way hides the keys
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
/** People asked for through POST /keys/bundles per requester per hour: many full groups after a reinstall. */
export const BUNDLE_LOOKUPS_PER_HOUR = 5_000;
function hourlyAllowance(max: number) {
  const taken = new Map<string, { at: number; n: number }[]>();
  return (me: string, n: number, now = Date.now()): boolean => {
    if (taken.size > 50_000) taken.clear(); // bounded memory
    const recent = (taken.get(me) ?? []).filter((x) => now - x.at < 3_600_000);
    const ok = recent.reduce((s, x) => s + x.n, 0) + n <= max;
    if (ok) recent.push({ at: now, n });
    taken.set(me, recent);
    return ok;
  };
}
const takeIdentityAllowance = hourlyAllowance(IDENTITY_LOOKUPS_PER_HOUR);
const takeBundleAllowance = hourlyAllowance(BUNDLE_LOOKUPS_PER_HOUR);
