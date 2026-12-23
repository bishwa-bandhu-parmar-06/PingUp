import { and, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { statusAudienceList, statusCloseFriends, statusMutes, statusViews, statuses, users, type Status } from '../db/schema.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { MAX_VOICE_STATUS_SEC } from '../validators/status.js';
import { getOrCreateDirect } from './chat.service.js';
import { deleteOwnedObject, isOwnMediaUrl, keyFromMediaUrl } from './media.service.js';
import { sendMessage } from './message.service.js';
import { blockedBetween, contactIdsOf, ownersWithContact, publicProfiles } from './user.service.js';

export const STATUS_TTL_MS = 24 * 3_600_000;
const live = () => gt(statuses.expiresAt, new Date());

/**
 * `viewer` decides what the mention list says: the owner sees who they mentioned; anyone else only
 * learns whether they were mentioned themselves (never who else was).
 */
const toDto = (s: Status, viewer: string) => ({
  id: s.id,
  userId: s.userId,
  kind: s.kind,
  text: s.text,
  caption: s.caption,
  media: s.media,
  background: s.background,
  font: s.font,
  music: s.music ?? null,
  overlay: s.overlay ?? null,
  allowShare: s.allowShare,
  audience: s.audience,
  ...(viewer === s.userId ? { mentions: s.mentions ?? [] } : { mentionedMe: !!s.mentions?.includes(viewer) }),
  createdAt: s.createdAt.toISOString(),
  expiresAt: s.expiresAt.toISOString(),
});

/** May `viewer` see `owner`'s statuses? contacts / my contacts except … / only share with … — and no blocks. */
async function canView(ctx: AppContext, viewer: string, owner: string): Promise<boolean> {
  if (viewer === owner) return true;
  if ((await blockedBetween(ctx.db, viewer, [owner])).has(owner)) return false;
  const [o] = await ctx.db.select({ audience: users.statusAudience }).from(users).where(eq(users.id, owner));
  if (!o) return false;
  if (o.audience === 'contacts') return (await contactIdsOf(ctx.db, owner, [viewer])).has(viewer);
  const [listed] = await ctx.db.select({ one: sql`1` }).from(statusAudienceList).where(and(eq(statusAudienceList.ownerId, owner), eq(statusAudienceList.userId, viewer), eq(statusAudienceList.kind, o.audience))).limit(1);
  if (o.audience === 'only') return !!listed;
  const isContact = (await contactIdsOf(ctx.db, owner, [viewer])).has(viewer);
  return isContact && !(o.audience === 'except' && listed);
}

/** Is `viewer` one of `owner`'s close friends? */
async function isCloseFriend(ctx: AppContext, owner: string, viewer: string) {
  const [r] = await ctx.db.select({ one: sql`1` }).from(statusCloseFriends).where(and(eq(statusCloseFriends.ownerId, owner), eq(statusCloseFriends.userId, viewer))).limit(1);
  return !!r;
}

/**
 * May `viewer` see this one status? Statuses posted since migration 0019 carry `viewers`, the audience
 * worked out when it was posted: privacy changes afterwards don't affect it (as the app promises), only
 * a block does. Older rows: the owner's current setting; close-friends statuses: only my close friends
 * who are my contacts.
 */
async function canSee(ctx: AppContext, viewer: string, s: Pick<Status, 'userId' | 'audience'> & { viewers?: string[] | null }): Promise<boolean> {
  if (viewer === s.userId) return true;
  if (s.viewers) return s.viewers.includes(viewer) && !(await blockedBetween(ctx.db, viewer, [s.userId])).has(s.userId);
  if (s.audience !== 'close_friends') return canView(ctx, viewer, s.userId);
  if ((await blockedBetween(ctx.db, viewer, [s.userId])).has(s.userId)) return false;
  return (await isCloseFriend(ctx, s.userId, viewer)) && (await contactIdsOf(ctx.db, s.userId, [viewer])).has(viewer);
}

export async function postStatus(ctx: AppContext, me: string, input: { kind: 'text' | 'image' | 'video' | 'voice'; text?: string; caption?: string; media?: Status['media']; background?: string; font?: string; audience?: 'contacts' | 'close_friends'; mentions?: string[]; music?: Status['music']; overlay?: Status['overlay']; allowShare?: boolean }) {
  if (input.kind === 'text' && !input.text) throw badRequest('empty_status', 'Type something for your status');
  if (input.kind !== 'text' && !input.media) throw badRequest('media_required', 'Upload the photo, video or voice note first');
  if (input.media && !isOwnMediaUrl(ctx, input.media.url)) throw badRequest('invalid_media_url', 'Media must be uploaded through PingUp');
  const prefix = { image: 'image/', video: 'video/', voice: 'audio/', text: '' }[input.kind];
  if (input.media && (input.kind === 'text' || !input.media.mimeType.startsWith(prefix))) throw badRequest('media_mismatch', 'File type doesn’t match the status type');
  if (input.kind === 'voice' && (input.media?.durationSec ?? 0) > MAX_VOICE_STATUS_SEC + 1) throw badRequest('voice_too_long', `Voice status can be up to ${MAX_VOICE_STATUS_SEC} seconds`);
  if (input.music && input.kind === 'voice') throw badRequest('music_not_allowed', 'Music can be added to photo, video and text statuses');
  if (input.overlay && input.kind !== 'video') throw badRequest('overlay_not_allowed', 'Only video statuses carry a sticker layer');
  if (input.overlay && !isOwnMediaUrl(ctx, input.overlay.url)) throw badRequest('invalid_media_url', 'Media must be uploaded through PingUp');
  if (input.music && !isOwnMediaUrl(ctx, input.music.url)) throw badRequest('invalid_media_url', 'Media must be uploaded through PingUp');
  const audienceKind = input.audience ?? 'contacts';
  // who will be able to see it — mentions must come from these people
  const audience = [...(await contactIdsOf(ctx.db, me))];
  const allowed: string[] = [];
  for (const id of audience) if (await canSee(ctx, id, { userId: me, audience: audienceKind })) allowed.push(id);
  const mentions = [...new Set(input.mentions ?? [])].filter((id) => id !== me);
  const allowedSet = new Set(allowed);
  if (mentions.some((id) => !allowedSet.has(id))) {
    throw badRequest('mention_not_allowed', audienceKind === 'close_friends' ? 'You can only mention your close friends in this status' : 'You can only mention people who can see your status');
  }
  const now = new Date();
  const [row] = await ctx.db
    .insert(statuses)
    .values({ userId: me, kind: input.kind, text: input.text || null, caption: input.caption || null, media: input.media ?? null, background: input.kind === 'text' || input.kind === 'voice' ? input.background ?? null : null, font: input.kind === 'text' ? input.font ?? null : null, audience: audienceKind, viewers: allowed, mentions: mentions.length ? mentions : null, music: input.music ?? null, overlay: input.overlay ?? null, allowShare: !!input.allowShare, createdAt: now, expiresAt: new Date(now.getTime() + STATUS_TTL_MS) })
    .returning();
  ctx.realtime.toUsers(allowed, 'status:new', { userId: me, statusId: row.id });
  if (mentions.length) {
    // the phone also sends each of them a chat message (end-to-end encrypted) — this is the live nudge
    ctx.realtime.toUsers(mentions, 'status:mention', { userId: me, statusId: row.id });
    const [owner] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, me));
    for (const id of mentions) {
      if (!ctx.presence.isOnline(id)) void ctx.push.sendToUser(id, { title: owner?.name ?? 'PingUp', body: 'Mentioned you in their status', data: { type: 'status_mention', statusId: row.id } });
    }
  }
  return toDto(row, me);
}

export async function deleteStatus(ctx: AppContext, me: string, id: string) {
  const r = await ctx.db.delete(statuses).where(and(eq(statuses.id, id), eq(statuses.userId, me))).returning();
  if (!r.length) throw notFound('Status');
  // the photo / video / voice / song / sticker layer goes from storage too
  void releaseStatusFiles(ctx, r).catch((e) => logger.warn('status media cleanup failed', { err: (e as Error).message }));
}

/** The stored files behind a status (media, song, video sticker layer), with their owner-folder keys. */
export function statusFiles(s: Pick<Status, 'media' | 'music' | 'overlay'>): { key: string; mimeType: string }[] {
  const out: { key: string; mimeType: string }[] = [];
  for (const f of [s.media, s.music, s.overlay] as ({ url?: string; key?: string; mimeType?: string } | null | undefined)[]) {
    if (!f) continue;
    const key = f.key ?? keyFromMediaUrl(f.url);
    if (key?.startsWith('status/')) out.push({ key, mimeType: f.mimeType ?? 'application/octet-stream' });
  }
  return out;
}

/**
 * Delete the stored files of statuses that are gone (deleted or expired). A file another status still
 * uses (a reshare pointing at the same upload) is kept. Only keys in the owner's own folder are touched.
 */
export async function releaseStatusFiles(ctx: AppContext, gone: Status[]): Promise<number> {
  let deleted = 0;
  for (const st of gone) {
    for (const f of statusFiles(st)) {
      const like = `%${f.key}%`;
      const [still] = await ctx.db
        .select({ one: sql`1` })
        .from(statuses)
        .where(sql`(${statuses.media}::text like ${like} or coalesce(${statuses.music}::text, '') like ${like} or coalesce(${statuses.overlay}::text, '') like ${like})`)
        .limit(1);
      if (still) continue;
      if (await deleteOwnedObject(ctx, st.userId, f.key, f.mimeType)) deleted++;
    }
  }
  return deleted;
}

/**
 * The Updates tab: my statuses (with view/like counts) + everyone whose statuses I may see, split into
 * recent / viewed / muted, newest first.
 */
export async function feed(ctx: AppContext, me: string) {
  // the people who have me as a contact: it's the owner's choice who sees a status
  const contacts = [...(await ownersWithContact(ctx.db, me))];
  // older statuses (no `viewers` snapshot) follow the owner's current setting; newer ones only their own audience
  const blocked = contacts.length ? await blockedBetween(ctx.db, me, contacts) : new Set<string>();
  const candidates = contacts.filter((id) => !blocked.has(id));
  const currentlyAllowed = new Set<string>();
  for (const id of candidates) if (await canView(ctx, me, id)) currentlyAllowed.add(id);
  const [mine, othersAll, muted] = await Promise.all([
    ctx.db.select().from(statuses).where(and(eq(statuses.userId, me), live())).orderBy(asc(statuses.createdAt)),
    candidates.length ? ctx.db.select().from(statuses).where(and(inArray(statuses.userId, candidates), live())).orderBy(asc(statuses.createdAt)) : Promise.resolve([] as Status[]),
    ctx.db.select({ id: statusMutes.mutedUserId }).from(statusMutes).where(eq(statusMutes.userId, me)),
  ]);
  // close-friends statuses only from people who put me on their list
  const cfOf = new Set((await ctx.db.select({ owner: statusCloseFriends.ownerId }).from(statusCloseFriends).where(eq(statusCloseFriends.userId, me))).map((r) => r.owner));
  const others = othersAll.filter((s) =>
    s.viewers ? s.viewers.includes(me) : currentlyAllowed.has(s.userId) && (s.audience !== 'close_friends' || cfOf.has(s.userId)));
  const ids = [...mine, ...others].map((s) => s.id);
  const views = ids.length ? await ctx.db.select().from(statusViews).where(inArray(statusViews.statusId, ids)) : [];
  const profiles = await publicProfiles(ctx, me, [...new Set(others.map((s) => s.userId))]);
  const mutedSet = new Set(muted.map((m) => m.id));

  const byOwner = new Map<string, Status[]>();
  for (const s of others) byOwner.set(s.userId, [...(byOwner.get(s.userId) ?? []), s]);
  const updates = [...byOwner].map(([userId, list]) => {
    const seen = (s: Status) => views.some((v) => v.statusId === s.id && v.viewerId === me);
    return {
      user: profiles.get(userId)!,
      muted: mutedSet.has(userId),
      allViewed: list.every(seen),
      lastAt: list[list.length - 1].createdAt.toISOString(),
      statuses: list.map((s) => ({ ...toDto(s, me), viewed: seen(s), myReaction: views.find((v) => v.statusId === s.id && v.viewerId === me)?.reaction ?? null })),
    };
  });
  updates.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  return {
    mine: mine.map((s) => {
      const vs = views.filter((v) => v.statusId === s.id);
      return { ...toDto(s, me), viewCount: vs.length, reactionCount: vs.filter((v) => v.reaction).length };
    }),
    updates,
  };
}

export async function viewStatus(ctx: AppContext, me: string, statusId: string) {
  const [s] = await ctx.db.select().from(statuses).where(and(eq(statuses.id, statusId), live())).limit(1);
  if (!s || !(await canSee(ctx, me, s))) throw notFound('Status');
  if (s.userId === me) return;
  const inserted = await ctx.db.insert(statusViews).values({ statusId, viewerId: me }).onConflictDoNothing().returning({ id: statusViews.statusId });
  if (inserted.length) ctx.realtime.toUser(s.userId, 'status:viewed', { statusId, viewerId: me });
}

/**
 * Like (❤️) or react with any emoji; `null` removes it. Saved on the view row (so "Who viewed my status"
 * shows it), pushed to the owner in real time, and — like WhatsApp — delivered to their chat as a
 * reply quoting the status.
 */
export async function reactToStatus(ctx: AppContext, me: string, statusId: string, emoji: string | null) {
  const [s] = await ctx.db.select().from(statuses).where(and(eq(statuses.id, statusId), live())).limit(1);
  if (!s || !(await canSee(ctx, me, s))) throw notFound('Status');
  if (s.userId === me) throw badRequest('own_status', 'You can’t react to your own status');
  const now = new Date();
  const [prev] = await ctx.db.select({ reaction: statusViews.reaction }).from(statusViews).where(and(eq(statusViews.statusId, statusId), eq(statusViews.viewerId, me)));
  await ctx.db
    .insert(statusViews)
    .values({ statusId, viewerId: me, reaction: emoji, reactedAt: emoji ? now : null })
    .onConflictDoUpdate({ target: [statusViews.statusId, statusViews.viewerId], set: { reaction: emoji, reactedAt: emoji ? now : null } });

  let message = null;
  if (emoji && emoji !== prev?.reaction) {
    // the reaction also lands in their chat — only in legacy plaintext mode (with E2EE the phone sends
    // that chat message itself, encrypted)
    if (ctx.config.e2ee.allowPlaintext) {
      const chatId = await getOrCreateDirect(ctx, me, s.userId);
      ({ message } = await sendMessage(ctx, me, { chatId, clientMessageId: `st_${statusId.replace(/-/g, '')}_${now.getTime()}`, kind: 'text', text: emoji, replyToStatusId: statusId }));
    }
    // the live "❤️ N new" badge and the push fire in both modes: the server already keeps the emoji on
    // the view row (the owner's viewers list shows it), so this reveals nothing new
    const [viewer] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, me));
    ctx.realtime.toUser(s.userId, 'status:reaction', { statusId, userId: me, name: viewer?.name, emoji, at: now.toISOString() });
    if (!ctx.presence.isOnline(s.userId)) {
      void ctx.push.sendToUser(s.userId, { title: viewer?.name ?? 'PingUp', body: `Reacted ${emoji} to your status`, data: { type: 'status_reaction', statusId } });
    }
  } else if (!emoji && prev?.reaction) {
    ctx.realtime.toUser(s.userId, 'status:reaction', { statusId, userId: me, emoji: null, at: now.toISOString() });
  }
  return { emoji, message };
}

/** Reply to a status: a message in the owner's 1-to-1 chat that quotes the status (like WhatsApp). */
export async function replyToStatus(ctx: AppContext, me: string, statusId: string, input: { text: string; clientMessageId: string }) {
  const [s] = await ctx.db.select().from(statuses).where(and(eq(statuses.id, statusId), live())).limit(1);
  if (!s || !(await canSee(ctx, me, s))) throw notFound('Status');
  if (s.userId === me) throw badRequest('own_status', 'You can’t reply to your own status');
  const chatId = await getOrCreateDirect(ctx, me, s.userId);
  const { message } = await sendMessage(ctx, me, { chatId, clientMessageId: input.clientMessageId, kind: 'text', text: input.text, replyToStatusId: statusId });
  return { chatId, message };
}

/** "Who viewed my status" — owner only, newest first, with likes/reactions. */
export async function viewers(ctx: AppContext, me: string, statusId: string) {
  const [s] = await ctx.db.select().from(statuses).where(eq(statuses.id, statusId)).limit(1);
  if (!s) throw notFound('Status');
  if (s.userId !== me) throw forbidden('not_owner', 'Only the owner can see who viewed a status');
  const rows = await ctx.db.select().from(statusViews).where(eq(statusViews.statusId, statusId)).orderBy(desc(statusViews.viewedAt));
  const profiles = await publicProfiles(ctx, me, rows.map((r) => r.viewerId));
  return rows.map((r) => ({ user: profiles.get(r.viewerId)!, viewedAt: r.viewedAt.toISOString(), reaction: r.reaction, reactedAt: r.reactedAt?.toISOString() ?? null }));
}

export async function setStatusMute(ctx: AppContext, me: string, ownerId: string, muted: boolean) {
  if (ownerId === me) throw badRequest('invalid_target', 'You can’t mute your own status');
  if (muted) await ctx.db.insert(statusMutes).values({ userId: me, mutedUserId: ownerId }).onConflictDoNothing();
  else await ctx.db.delete(statusMutes).where(and(eq(statusMutes.userId, me), eq(statusMutes.mutedUserId, ownerId)));
  return { muted };
}

/** My status privacy: who sees my statuses, and both lists ("except…" and "only share with…"). */
export async function getAudience(ctx: AppContext, me: string) {
  const [u] = await ctx.db.select({ audience: users.statusAudience }).from(users).where(eq(users.id, me));
  const rows = await ctx.db.select({ userId: statusAudienceList.userId, kind: statusAudienceList.kind }).from(statusAudienceList).where(eq(statusAudienceList.ownerId, me));
  const except = rows.filter((r) => r.kind === 'except').map((r) => r.userId);
  const only = rows.filter((r) => r.kind === 'only').map((r) => r.userId);
  const audience = (u?.audience ?? 'contacts') as 'contacts' | 'except' | 'only';
  return { audience, except, only, userIds: audience === 'except' ? except : audience === 'only' ? only : [] };
}

/** Choose who sees my statuses; a list given here replaces that list (the other one is kept). */
export async function setAudience(ctx: AppContext, me: string, audience: 'contacts' | 'except' | 'only', lists: { except?: string[]; only?: string[] } = {}) {
  // only real accounts: an id of someone who has since deleted their account would fail the whole save
  const wanted = [...new Set([...(lists.except ?? []), ...(lists.only ?? [])])].filter((id) => id !== me);
  const real = new Set(wanted.length ? (await ctx.db.select({ id: users.id }).from(users).where(inArray(users.id, wanted))).map((r) => r.id) : []);
  await ctx.db.transaction(async (tx) => {
    await tx.update(users).set({ statusAudience: audience }).where(eq(users.id, me));
    for (const kind of ['except', 'only'] as const) {
      const ids = lists[kind];
      if (!ids) continue;
      await tx.delete(statusAudienceList).where(and(eq(statusAudienceList.ownerId, me), eq(statusAudienceList.kind, kind)));
      const list = [...new Set(ids)].filter((id) => id !== me && real.has(id));
      if (list.length) await tx.insert(statusAudienceList).values(list.map((userId) => ({ ownerId: me, userId, kind })));
    }
  });
  return getAudience(ctx, me);
}

export async function purgeExpiredStatuses(ctx: AppContext) {
  // keep an hour of slack so in-flight viewers don't 404 mid-view
  const r = await ctx.db.delete(statuses).where(lt(statuses.expiresAt, new Date(Date.now() - 3_600_000))).returning();
  // "gone after 24 hours" includes the files, not just the row
  await releaseStatusFiles(ctx, r).catch((e) => logger.warn('status media cleanup failed', { err: (e as Error).message }));
  return r.length;
}

/** My close friends list (who sees statuses I post to "Close friends"). */
export async function getCloseFriends(ctx: AppContext, me: string) {
  const rows = await ctx.db.select({ id: statusCloseFriends.userId }).from(statusCloseFriends).where(eq(statusCloseFriends.ownerId, me));
  return { userIds: rows.map((r) => r.id) };
}

/** Replace my close friends list — only my contacts can be on it. */
export async function setCloseFriends(ctx: AppContext, me: string, userIds: string[]) {
  const wanted = [...new Set(userIds)].filter((id) => id !== me);
  const contacts = wanted.length ? await contactIdsOf(ctx.db, me, wanted) : new Set<string>();
  const list = wanted.filter((id) => contacts.has(id));
  await ctx.db.transaction(async (tx) => {
    await tx.delete(statusCloseFriends).where(eq(statusCloseFriends.ownerId, me));
    if (list.length) await tx.insert(statusCloseFriends).values(list.map((userId) => ({ ownerId: me, userId })));
  });
  return { userIds: list };
}
