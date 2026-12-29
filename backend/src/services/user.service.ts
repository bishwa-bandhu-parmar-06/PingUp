import { and, eq, inArray, like, ne, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { cancelScheduledForBlock } from './scheduled.service.js';
import type { Q } from '../db/index.js';
import { DEFAULT_ABOUT, aboutHistory, blocks, chatMembers, chats, privacyExceptions, sessions, users, type PrivacyLevel, type PrivacyListKey, type User } from '../db/schema.js';
import { AppError, badRequest, notFound } from '../utils/errors.js';
import { normalizeMobile } from '../utils/identity.js';
import { logger } from '../utils/logger.js';
import { TERMS_VERSION } from '../legal.js';
import { releasePhoto } from './media.service.js';

type Level = PrivacyLevel;
export const PRIVACY_LISTS: PrivacyListKey[] = ['lastSeen', 'avatar', 'about', 'groups'];
/** WhatsApp rule: everyone · my contacts · my contacts except (the excluded) · nobody */
export const visible = (level: Level, isContact: boolean, excluded = false) =>
  level === 'everyone' || ((level === 'contacts' || level === 'except') && isContact && !(level === 'except' && excluded));

/** For each owner: the settings whose "My contacts except…" list contains `viewer`. */
export async function exclusionsFor(db: Q, viewer: string, owners: string[]): Promise<Map<string, Set<PrivacyListKey>>> {
  const out = new Map<string, Set<PrivacyListKey>>();
  if (!owners.length) return out;
  const rows = await db
    .select({ owner: privacyExceptions.ownerId, setting: privacyExceptions.setting })
    .from(privacyExceptions)
    .where(and(eq(privacyExceptions.userId, viewer), inArray(privacyExceptions.ownerId, owners)));
  for (const r of rows) {
    if (!out.has(r.owner)) out.set(r.owner, new Set());
    out.get(r.owner)!.add(r.setting);
  }
  return out;
}

async function exclusionListOf(db: Q, owner: string, setting: PrivacyListKey): Promise<Set<string>> {
  const rows = await db.select({ id: privacyExceptions.userId }).from(privacyExceptions).where(and(eq(privacyExceptions.ownerId, owner), eq(privacyExceptions.setting, setting)));
  return new Set(rows.map((r) => r.id));
}

/** Of `ids`, who set their own last seen to Nobody (WhatsApp: then they can't see anyone else's either). */
async function hidesOwnLastSeen(db: Q, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.privacyLastSeen, 'nobody')));
  return new Set(rows.map((r) => r.id));
}

/** Of `viewers`, who may see `owner`'s last seen and who may see when they're online. */
async function presenceAudience(db: Q, owner: User, viewers: string[]) {
  const [contacts, blocked, excl] = await Promise.all([contactIdsOf(db, owner.id, viewers), blockedBetween(db, owner.id, viewers), exclusionListOf(db, owner.id, 'lastSeen')]);
  const seen = viewers.filter((id) => !blocked.has(id) && visible(owner.privacyLastSeen, contacts.has(id), excl.has(id)));
  const online = owner.privacyOnline === 'everyone' ? viewers.filter((id) => !blocked.has(id)) : seen;
  // reciprocity: a viewer who hides their own last seen from everyone doesn't see anyone else's
  const hidesOwn = await hidesOwnLastSeen(db, seen);
  return { seen: new Set(seen.filter((id) => !hidesOwn.has(id))), online: new Set(online) };
}

/** Which of `targets` `adder` may add to a group directly (the rest get an invite) — Settings › Privacy › Groups. */
export async function canAddToGroup(db: Q, adder: string, targets: Pick<User, 'id' | 'privacyGroups'>[]): Promise<Set<string>> {
  const ok = new Set<string>();
  const strict = targets.filter((t) => t.privacyGroups !== 'everyone');
  for (const t of targets) if (t.privacyGroups === 'everyone') ok.add(t.id);
  if (!strict.length) return ok;
  const [hasAdder, excl] = await Promise.all([
    ownersWithContact(db, adder, strict.map((t) => t.id)),
    exclusionsFor(db, adder, strict.map((t) => t.id)),
  ]);
  for (const t of strict) {
    if (visible(t.privacyGroups, hasAdder.has(t.id), !!excl.get(t.id)?.has('groups'))) ok.add(t.id);
  }
  return ok;
}

/** My own account (includes private fields and settings). */
export function toMe(u: User) {
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    email: u.email,
    /** the owner proved the address (emailed code, or Google) */
    emailVerified: !!u.emailVerifiedAt,
    mobile: u.mobile,
    about: u.about,
    avatarUrl: u.avatarUrl,
    /** signed in with Google and hasn't added a mobile number yet */
    needsMobileSetup: !u.mobile,
    hasPassword: !!u.passwordHash,
    googleLinked: !!u.googleId,
    settings: {
      privacy: { lastSeen: u.privacyLastSeen, online: u.privacyOnline, avatar: u.privacyAvatar, about: u.privacyAbout, groups: u.privacyGroups },
      readReceipts: u.readReceipts,
      statusAudience: u.statusAudience,
      keepArchived: u.keepArchived,
      defaultDisappearingSeconds: u.defaultDisappearingSeconds,
    },
    /** DPDP consent record; needsConsent = accepted an older version (or none) → the app asks again */
    consent: {
      termsVersion: u.termsVersion,
      acceptedAt: u.termsAcceptedAt?.toISOString() ?? null,
      ageConfirmed: !!u.ageConfirmedAt,
      currentVersion: TERMS_VERSION,
      needsConsent: u.termsVersion !== TERMS_VERSION || !u.ageConfirmedAt,
    },
    createdAt: u.createdAt.toISOString(),
  };
}

/** Records (or renews) consent to the current Terms / Privacy Policy and the age confirmation. */
export async function recordConsent(ctx: AppContext, userId: string, termsVersion: string) {
  // Consent is proof of *which* text was accepted: only the version the server currently serves counts
  // (an outdated app accepting old terms would otherwise be recorded as accepting text it never showed).
  if (termsVersion !== TERMS_VERSION) {
    throw new AppError(409, 'terms_outdated', 'Our Terms and Privacy Policy were updated — update Vaanio to review and accept the latest version.', { currentVersion: TERMS_VERSION });
  }
  const now = new Date();
  const [u] = await ctx.db.update(users).set({ termsVersion, termsAcceptedAt: now, ageConfirmedAt: now }).where(eq(users.id, userId)).returning();
  if (!u) throw notFound('User');
  return toMe(u);
}

export type PublicUser = ReturnType<typeof toPublic>;
/** Someone else as `viewer` may see them — avatar/about/last-seen follow their privacy settings and blocks. */
export function toPublic(u: User, rel: { isContact: boolean; blocked: boolean; online?: boolean; excluded?: Set<PrivacyListKey>; viewerHidesLastSeen?: boolean }) {
  const hide = rel.blocked;
  const ex = (k: PrivacyListKey) => !!rel.excluded?.has(k);
  const showSeen = !hide && visible(u.privacyLastSeen, rel.isContact, ex('lastSeen'));
  // "Who can see when I'm online": everyone (even with my last seen hidden), or the same people as last seen
  const showOnline = !hide && (u.privacyOnline === 'everyone' || showSeen);
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    // never the mobile number: people who have it find each other by its hash (contact sync)
    // the standard line says nothing personal: on the default setting, people who aren't contacts yet see it too
    about: !hide && (visible(u.privacyAbout, rel.isContact, ex('about')) || (u.privacyAbout === 'contacts' && u.about === DEFAULT_ABOUT)) ? u.about : null,
    avatarUrl: !hide && visible(u.privacyAvatar, rel.isContact, ex('avatar')) ? u.avatarUrl : null,
    online: showOnline ? !!rel.online : null,
    // reciprocity: with my own last seen on Nobody I don't see anyone else's (online still follows their choice)
    lastSeenAt: showSeen && !rel.viewerHidesLastSeen && !rel.online ? (u.lastSeenAt?.toISOString() ?? null) : null,
  };
}

/** `userId`'s contacts = people they share a 1-to-1 chat with, once `userId` opened that chat or wrote in it (the
 *  address book itself never leaves the phone). Someone who only wrote to them is not their contact. */
export async function contactIdsOf(db: Q, userId: string, among?: string[]): Promise<Set<string>> {
  if (among && !among.length) return new Set();
  const rows = await db
    .select({ id: chatMembers.userId })
    .from(chatMembers)
    .innerJoin(chats, and(eq(chats.id, chatMembers.chatId), eq(chats.type, 'direct')))
    .where(
      and(
        ne(chatMembers.userId, userId),
        sql`${chatMembers.chatId} in (select chat_id from chat_members where user_id = ${userId} and engaged_at is not null)`,
        among ? inArray(chatMembers.userId, among) : undefined,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** The other direction: which of `owners` have `userId` as their contact (whose "My contacts" includes them). */
export async function ownersWithContact(db: Q, userId: string, owners?: string[]): Promise<Set<string>> {
  if (owners && !owners.length) return new Set();
  const rows = await db
    .select({ id: chatMembers.userId })
    .from(chatMembers)
    .innerJoin(chats, and(eq(chats.id, chatMembers.chatId), eq(chats.type, 'direct')))
    .where(
      and(
        ne(chatMembers.userId, userId),
        owners ? inArray(chatMembers.userId, owners) : undefined,
        sql`${chatMembers.engagedAt} is not null`,
        sql`${chatMembers.chatId} in (select chat_id from chat_members where user_id = ${userId})`,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** Like ownersWithContact, with when each owner made `userId` a contact (their first message / accept there). */
export async function contactSince(db: Q, userId: string, owners: string[]): Promise<Map<string, Date>> {
  if (!owners.length) return new Map();
  const rows = await db
    .select({ id: chatMembers.userId, at: chatMembers.engagedAt })
    .from(chatMembers)
    .innerJoin(chats, and(eq(chats.id, chatMembers.chatId), eq(chats.type, 'direct')))
    .where(
      and(
        ne(chatMembers.userId, userId),
        inArray(chatMembers.userId, owners),
        sql`${chatMembers.engagedAt} is not null`,
        sql`${chatMembers.chatId} in (select chat_id from chat_members where user_id = ${userId})`,
      ),
    );
  return new Map(rows.filter((r) => r.at).map((r) => [r.id, r.at as Date]));
}

/** Every user I share any chat with (who should hear about my presence). */
export async function relatedUserIds(db: Q, userId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: chatMembers.userId })
    .from(chatMembers)
    .where(
      and(
        ne(chatMembers.userId, userId),
        sql`${chatMembers.leftAt} is null`,
        sql`${chatMembers.chatId} in (select chat_id from chat_members where user_id = ${userId} and left_at is null)`,
      ),
    );
  return rows.map((r) => r.id);
}

/** Pairs (either direction) with a block between `userId` and any of `others`. */
export async function blockedBetween(db: Q, userId: string, others: string[]): Promise<Set<string>> {
  if (!others.length) return new Set();
  const rows = await db
    .select({ a: blocks.blockerId, b: blocks.blockedId })
    .from(blocks)
    .where(or(and(eq(blocks.blockerId, userId), inArray(blocks.blockedId, others)), and(eq(blocks.blockedId, userId), inArray(blocks.blockerId, others))));
  return new Set(rows.map((r) => (r.a === userId ? r.b : r.a)));
}

export async function isBlockedEitherWay(db: Q, a: string, b: string) {
  return (await blockedBetween(db, a, [b])).has(b);
}

/** Batch → public profiles as seen by `viewerId`. */
export async function publicProfiles(ctx: AppContext, viewerId: string, ids: string[]): Promise<Map<string, PublicUser>> {
  const uniq = [...new Set(ids)].filter(Boolean);
  if (!uniq.length) return new Map();
  const [rows, contacts, blocked, excluded, hidesOwn] = await Promise.all([
    ctx.db.select().from(users).where(inArray(users.id, uniq)),
    ownersWithContact(ctx.db, viewerId, uniq),
    blockedBetween(ctx.db, viewerId, uniq),
    exclusionsFor(ctx.db, viewerId, uniq),
    hidesOwnLastSeen(ctx.db, [viewerId]),
  ]);
  const viewerHidesLastSeen = hidesOwn.has(viewerId);
  return new Map(
    rows.map((u) => [
      u.id,
      u.id === viewerId
        ? { ...toPublic(u, { isContact: true, blocked: false, online: true }), about: u.about, avatarUrl: u.avatarUrl }
        : toPublic(u, { isContact: contacts.has(u.id), blocked: blocked.has(u.id), online: ctx.presence.isOnline(u.id), excluded: excluded.get(u.id), viewerHidesLastSeen }),
    ]),
  );
}

export async function getMe(ctx: AppContext, userId: string) {
  const [u] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u) throw notFound('User');
  return toMe(u);
}

export async function getProfile(ctx: AppContext, viewerId: string, userId: string) {
  const p = (await publicProfiles(ctx, viewerId, [userId])).get(userId);
  if (!p) throw notFound('User');
  const [{ blockedByMe }] = await ctx.db
    .select({ blockedByMe: sql<boolean>`exists (select 1 from ${blocks} where blocker_id = ${viewerId} and blocked_id = ${userId})` })
    .from(sql`(select 1) as one`);
  return { ...p, blockedByMe };
}

/** How many past About texts are kept per user (oldest dropped first). */
export const ABOUT_HISTORY_MAX = 100;

/** A profile photo URL is accepted only if it is a file this user uploaded as an avatar to our storage (no tracking
 *  pixels or someone else's picture). */
export function isOwnAvatarUrl(ctx: AppContext, userId: string, url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  const path = u.pathname;
  if (ctx.config.storage.provider === 'local') return /^https?:$/.test(u.protocol) && path.startsWith(`/media/avatar/${userId}/`);
  const c = ctx.config.cloudinary;
  return !!c && u.protocol === 'https:' && u.host === 'res.cloudinary.com' && path.startsWith(`/${c.cloudName}/image/upload/avatar/${userId}/`);
}

export async function updateProfile(ctx: AppContext, userId: string, patch: { name?: string; about?: string; avatarUrl?: string | null }) {
  if (patch.avatarUrl && !isOwnAvatarUrl(ctx, userId, patch.avatarUrl)) throw badRequest('invalid_avatar', 'Upload the photo with Vaanio first');
  const now = new Date();
  const [u, oldAvatar] = await ctx.db.transaction(async (tx) => {
    const [before] = await tx.select({ avatarUrl: users.avatarUrl }).from(users).where(eq(users.id, userId)).for('no key update');
    const [after] = await tx.update(users).set({ ...patch, ...(patch.about !== undefined ? { about: patch.about.trim() || DEFAULT_ABOUT } : {}), updatedAt: now }).where(eq(users.id, userId)).returning();
    return [after, before?.avatarUrl] as const;
  });
  if (u.avatarUrl !== oldAvatar) void releasePhoto(ctx, oldAvatar).catch((e: unknown) => logger.warn('old avatar not deleted', { userId, err: (e as Error).message }));
  if (patch.about?.trim()) await rememberAbout(ctx, userId, patch.about.trim(), now);
  const related = await relatedUserIds(ctx.db, userId);
  // contacts refetch the profile (privacy-checked) when something they may see changed
  ctx.realtime.toUsers(related, 'user:updated', {
    userId, name: u.name, ...(patch.avatarUrl !== undefined ? { avatarChanged: true } : {}), ...(patch.about !== undefined ? { aboutChanged: true } : {}),
  });
  return toMe(u);
}

async function rememberAbout(ctx: AppContext, userId: string, text: string, at: Date) {
  await ctx.db
    .insert(aboutHistory)
    .values({ userId, text, usedAt: at })
    .onConflictDoUpdate({ target: [aboutHistory.userId, aboutHistory.text], set: { usedAt: at } });
  // keep the newest ABOUT_HISTORY_MAX
  await ctx.db.execute(sql`
    DELETE FROM ${aboutHistory} WHERE ${aboutHistory.userId} = ${userId} AND ${aboutHistory.id} NOT IN (
      SELECT ${aboutHistory.id} FROM ${aboutHistory} WHERE ${aboutHistory.userId} = ${userId} ORDER BY ${aboutHistory.usedAt} DESC LIMIT ${ABOUT_HISTORY_MAX}
    )`);
}

/** My past About texts, newest first. */
export async function listAboutHistory(ctx: AppContext, userId: string) {
  const rows = await ctx.db
    .select({ id: aboutHistory.id, text: aboutHistory.text, usedAt: aboutHistory.usedAt })
    .from(aboutHistory)
    .where(eq(aboutHistory.userId, userId))
    .orderBy(sql`${aboutHistory.usedAt} DESC`)
    .limit(ABOUT_HISTORY_MAX);
  return rows.map((r) => ({ id: r.id, text: r.text, usedAt: r.usedAt.toISOString() }));
}

/** Forget one entry (only my own; someone else's id is simply not found). */
export async function deleteAboutHistory(ctx: AppContext, userId: string, id: string) {
  const r = await ctx.db.delete(aboutHistory).where(and(eq(aboutHistory.userId, userId), eq(aboutHistory.id, id))).returning({ id: aboutHistory.id });
  if (!r.length) throw notFound('About');
}

export async function clearAboutHistory(ctx: AppContext, userId: string) {
  await ctx.db.delete(aboutHistory).where(eq(aboutHistory.userId, userId));
}

export async function updateSettings(
  ctx: AppContext,
  userId: string,
  s: {
    privacy?: { lastSeen?: Level; avatar?: Level; about?: Level; online?: 'everyone' | 'same'; groups?: 'everyone' | 'contacts' | 'except' };
    /** replaces that setting's "My contacts except…" list */
    exceptions?: Partial<Record<PrivacyListKey, string[]>>;
    readReceipts?: boolean;
    keepArchived?: boolean;
    defaultDisappearingSeconds?: number;
    statusAudience?: 'contacts' | 'except' | 'only';
  },
) {
  const [u] = await ctx.db
    .update(users)
    .set({
      privacyLastSeen: s.privacy?.lastSeen,
      privacyAvatar: s.privacy?.avatar,
      privacyAbout: s.privacy?.about,
      privacyOnline: s.privacy?.online,
      privacyGroups: s.privacy?.groups,
      readReceipts: s.readReceipts,
      keepArchived: s.keepArchived,
      defaultDisappearingSeconds: s.defaultDisappearingSeconds,
      statusAudience: s.statusAudience,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId))
    .returning();
  if (s.exceptions) await setExceptions(ctx, userId, s.exceptions);
  if (s.privacy || s.exceptions) {
    // contacts refetch my profile (privacy-checked): a photo / About may have appeared or gone
    const related = await relatedUserIds(ctx.db, userId);
    ctx.realtime.toUsers(related, 'user:updated', { userId, name: u.name, avatarChanged: true, aboutChanged: true });
  }
  return toMe(u);
}

async function setExceptions(ctx: AppContext, owner: string, lists: Partial<Record<PrivacyListKey, string[]>>) {
  for (const key of PRIVACY_LISTS) {
    const ids = lists[key];
    if (!ids) continue;
    const uniq = [...new Set(ids)].filter((id) => id !== owner);
    // only real accounts (unknown ids are dropped)
    const real = uniq.length ? (await ctx.db.select({ id: users.id }).from(users).where(inArray(users.id, uniq))).map((r) => r.id) : [];
    await ctx.db.transaction(async (tx) => {
      await tx.delete(privacyExceptions).where(and(eq(privacyExceptions.ownerId, owner), eq(privacyExceptions.setting, key)));
      if (real.length) await tx.insert(privacyExceptions).values(real.map((userId) => ({ ownerId: owner, setting: key, userId })));
    });
  }
}

/** Settings › Privacy: my choices plus each "My contacts except…" list (as profiles). */
export async function getPrivacy(ctx: AppContext, userId: string) {
  const [u] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u) throw notFound('User');
  const rows = await ctx.db.select({ setting: privacyExceptions.setting, id: privacyExceptions.userId }).from(privacyExceptions).where(eq(privacyExceptions.ownerId, userId));
  const profiles = await publicProfiles(ctx, userId, rows.map((r) => r.id));
  const exceptions = Object.fromEntries(PRIVACY_LISTS.map((k) => [k, rows.filter((r) => r.setting === k).map((r) => profiles.get(r.id)).filter(Boolean)]));
  return { privacy: toMe(u).settings.privacy, readReceipts: u.readReceipts, exceptions };
}

export async function setPushToken(ctx: AppContext, userId: string, deviceId: string, token: string | null) {
  // one phone, one account: the token leaves every other session (e.g. the account used before on this phone)
  if (token) {
    await ctx.db.update(sessions).set({ pushToken: null })
      .where(and(eq(sessions.pushToken, token), sql`not (${sessions.familyId} = ${deviceId} and ${sessions.userId} = ${userId})`));
  }
  const live = and(eq(sessions.familyId, deviceId), eq(sessions.userId, userId), sql`${sessions.revokedAt} is null`);
  const set = await ctx.db.update(sessions).set({ pushToken: token }).where(live).returning({ id: sessions.id });
  // a token refresh committed meanwhile: its new row wasn't visible to that update
  if (!set.length) await ctx.db.update(sessions).set({ pushToken: token }).where(live);
}

/** Find people by email (exact), @username (prefix) or name (contains). People who blocked me
 *  are left out. */
export async function searchUsers(ctx: AppContext, viewerId: string, q: string, limit = 20) {
  const term = q.trim();
  if (term.length < 2) throw badRequest('query_too_short', 'Type at least 2 characters');
  // never by phone number: that is lookupNumber, which has a much lower limit
  // an email address finds its owner only on an exact match (no partial matches to harvest addresses)
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(term) ? term.toLowerCase() : undefined;
  const plain = term.replace(/^@/, '').toLowerCase();
  const esc = plain.replace(/[\\%_]/g, (c) => `\\${c}`);
  const where = email
    ? sql`lower(${users.email}) = ${email}`
    : term.startsWith('@')
      ? like(users.username, `${esc}%`) // usernames are always lower-case (0017), so LIKE can use the index
      : or(like(users.username, `${esc}%`), sql`lower(${users.name}) like ${'%' + esc + '%'}`);
  const rows = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(and(where, ne(users.id, viewerId), sql`not exists (select 1 from ${blocks} b where b.blocker_id = ${users.id} and b.blocked_id = ${viewerId})`))
    .orderBy(sql`(${users.username} = ${plain}) desc`, users.name) // the exact @username is never cut off by the limit
    .limit(limit);
  const profiles = await publicProfiles(ctx, viewerId, rows.map((r) => r.id));
  return rows.map((r) => profiles.get(r.id)!).filter(Boolean);
}

/** New chat search: is this one typed number on Vaanio? Normalised with the same helper as sign-up
 *  (`normalizeMobile`), so "98765 43210", "098765 43210" and "+91 98765 43210" are one number. */
export async function lookupNumber(ctx: AppContext, viewerId: string, input: string) {
  const number = normalizeMobile(input, ctx.config.defaultCountry);
  if (!number) throw badRequest('invalid_mobile', 'That isn’t a valid phone number');
  const [row] = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.mobile, number),
        sql`not exists (select 1 from ${blocks} b where (b.blocker_id = ${users.id} and b.blocked_id = ${viewerId}) or (b.blocker_id = ${viewerId} and b.blocked_id = ${users.id}))`,
      ),
    )
    .limit(1);
  if (!row) return { number, self: false, user: null };
  if (row.id === viewerId) return { number, self: true, user: null };
  const user = (await publicProfiles(ctx, viewerId, [row.id])).get(row.id) ?? null;
  return { number, self: false, user };
}

/** Hashed contact sync: which of these sha256(E.164) hashes belong to Vaanio users? Only matches come back; the
 *  hashes themselves are neither stored nor logged. Me, and anyone blocked either way, never match. */
export async function syncContacts(ctx: AppContext, viewerId: string, hashes: string[]) {
  const uniq = [...new Set(hashes.map((h) => h.toLowerCase()))];
  if (!uniq.length) return [];
  const rows = await ctx.db
    .select({ id: users.id, mobileHash: users.mobileHash })
    .from(users)
    .where(
      and(
        inArray(users.mobileHash, uniq),
        ne(users.id, viewerId),
        sql`not exists (select 1 from ${blocks} b where (b.blocker_id = ${users.id} and b.blocked_id = ${viewerId}) or (b.blocker_id = ${viewerId} and b.blocked_id = ${users.id}))`,
      ),
    );
  const profiles = await publicProfiles(ctx, viewerId, rows.map((r) => r.id));
  return rows.flatMap((r) => {
    const p = profiles.get(r.id);
    return p ? [{ id: p.id, name: p.name, username: p.username, avatarUrl: p.avatarUrl, about: p.about, mobileHash: r.mobileHash! }] : [];
  });
}

export async function block(ctx: AppContext, userId: string, targetId: string) {
  if (userId === targetId) throw badRequest('cannot_block_self', 'You can’t block yourself');
  const [t] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
  if (!t) throw notFound('User');
  await ctx.db.insert(blocks).values({ blockerId: userId, blockedId: targetId }).onConflictDoNothing();
  refreshEachOther(ctx, userId, targetId);
  await cancelScheduledForBlock(ctx, userId, targetId);
}

export async function unblock(ctx: AppContext, userId: string, targetId: string) {
  await ctx.db.delete(blocks).where(and(eq(blocks.blockerId, userId), eq(blocks.blockedId, targetId)));
  refreshEachOther(ctx, userId, targetId);
}

/** Both apps fetch the other's profile again (privacy-checked): photo, About and "online" appear or go at once. */
function refreshEachOther(ctx: AppContext, a: string, b: string) {
  ctx.realtime.toUser(a, 'user:updated', { userId: b, avatarChanged: true, aboutChanged: true });
  ctx.realtime.toUser(b, 'user:updated', { userId: a, avatarChanged: true, aboutChanged: true });
}

export async function listBlocked(ctx: AppContext, userId: string) {
  const rows = await ctx.db.select({ id: blocks.blockedId }).from(blocks).where(eq(blocks.blockerId, userId));
  const profiles = await publicProfiles(ctx, userId, rows.map((r) => r.id));
  return rows.map((r) => profiles.get(r.id)!).filter(Boolean);
}

/** Presence fan-out on connect/disconnect, respecting each subject's last-seen privacy and blocks. */
export async function broadcastPresence(ctx: AppContext, userId: string, online: boolean) {
  const lastSeenAt = online ? null : new Date();
  const [u] = online
    ? await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1)
    : await ctx.db.update(users).set({ lastSeenAt: lastSeenAt! }).where(eq(users.id, userId)).returning();
  if (!u) return;
  const related = await relatedUserIds(ctx.db, userId);
  if (!related.length) return;
  const { seen, online: canSeeOnline } = await presenceAudience(ctx.db, u, related);
  // last seen goes only to who may see it; "online" may reach more people (Who can see when I'm online)
  const withSeen = related.filter((id) => seen.has(id) && canSeeOnline.has(id));
  const onlineOnly = related.filter((id) => canSeeOnline.has(id) && !seen.has(id));
  ctx.realtime.toUsers(withSeen, 'presence', { userId, online, lastSeenAt: lastSeenAt?.toISOString() ?? null });
  ctx.realtime.toUsers(onlineOnly, 'presence', { userId, online, lastSeenAt: null });
}
