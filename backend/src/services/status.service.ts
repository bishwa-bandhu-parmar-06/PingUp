import { and, asc, desc, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { scheduledStatuses, statusAudienceList, statusCloseFriends, statusMutes, statusViews, statuses, users, type ScheduledStatus, type Status, type StatusStyle } from '../db/schema.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { MAX_SCHEDULED_STATUSES, MAX_VOICE_STATUS_SEC } from '../validators/status.js';
import { getOrCreateDirect } from './chat.service.js';
import { deleteOwnedObject, isOwnMediaUrl, keyFromMediaUrl } from './media.service.js';
import { sendMessage } from './message.service.js';
import { blockedBetween, contactIdsOf, contactSince, ownersWithContact, publicProfiles } from './user.service.js';

export const STATUS_TTL_MS = 24 * 3_600_000;
const live = () => gt(statuses.expiresAt, new Date());

/** `viewer` decides what the mention list says: the owner sees who they mentioned; anyone else only learns whether
 *  they were mentioned themselves (never who else was). */
const toDto = (s: Status, viewer: string) => ({
  id: s.id,
  userId: s.userId,
  kind: s.kind,
  text: s.text,
  caption: s.caption,
  media: s.media,
  background: s.background,
  font: s.font,
  style: s.style ?? null,
  music: s.music ?? null,
  overlay: s.overlay ?? null,
  allowShare: s.allowShare,
  audience: s.audience,
  ...(viewer === s.userId ? { mentions: s.mentions ?? [], clientId: s.clientId } : { mentionedMe: !!s.mentions?.includes(viewer) }),
  createdAt: s.createdAt.toISOString(),
  expiresAt: s.expiresAt.toISOString(),
});

/** May `viewer` see `owner`'s statuses? contacts / my contacts except … / only share with … — and no blocks. */
async function canView(ctx: AppContext, viewer: string, owner: string): Promise<boolean> {
  if (viewer === owner) return true;
  if ((await blockedBetween(ctx.db, viewer, [owner])).has(owner)) return false;
  return (await ownersAllowing(ctx, viewer, [owner])).has(owner);
}

/** Which of `owners` let `viewer` see their statuses by their current setting (blocks are checked by the caller). */
async function ownersAllowing(ctx: AppContext, viewer: string, owners: string[]): Promise<Set<string>> {
  if (!owners.length) return new Set();
  const [rows, lists, contactOf] = await Promise.all([
    ctx.db.select({ id: users.id, audience: users.statusAudience }).from(users).where(inArray(users.id, owners)),
    ctx.db.select({ ownerId: statusAudienceList.ownerId, kind: statusAudienceList.kind }).from(statusAudienceList).where(and(inArray(statusAudienceList.ownerId, owners), eq(statusAudienceList.userId, viewer))),
    ownersWithContact(ctx.db, viewer, owners),
  ]);
  const listed = new Set(lists.map((l) => `${l.ownerId}:${l.kind}`));
  return new Set(rows.filter((o) => {
    if (o.audience === 'only') return listed.has(`${o.id}:only`);
    return contactOf.has(o.id) && !(o.audience === 'except' && listed.has(`${o.id}:except`));
  }).map((o) => o.id));
}

/** Which of my contacts will be able to see a status I post now. */
async function viewersOf(ctx: AppContext, me: string, audience: 'contacts' | 'close_friends'): Promise<string[]> {
  const contacts = [...(await contactIdsOf(ctx.db, me))];
  if (!contacts.length) return [];
  const blocked = await blockedBetween(ctx.db, me, contacts);
  const reachable = contacts.filter((id) => !blocked.has(id));
  if (audience === 'close_friends') {
    const close = new Set((await getCloseFriends(ctx, me)).userIds);
    return reachable.filter((id) => close.has(id));
  }
  const mine = await getAudience(ctx, me);
  const listed = new Set(mine.userIds);
  if (mine.audience === 'contacts') return reachable;
  return reachable.filter((id) => listed.has(id) === (mine.audience === 'only'));
}

/** Is `viewer` one of `owner`'s close friends? */
async function isCloseFriend(ctx: AppContext, owner: string, viewer: string) {
  const [r] = await ctx.db.select({ one: sql`1` }).from(statusCloseFriends).where(and(eq(statusCloseFriends.ownerId, owner), eq(statusCloseFriends.userId, viewer))).limit(1);
  return !!r;
}

/** May `viewer` see this one status? Statuses posted since migration 0019 carry `viewers`, the audience worked out
 *  when it was posted: privacy changes afterwards don't affect it (as the app promises), only a block does. */
async function canSee(ctx: AppContext, viewer: string, s: Pick<Status, 'id' | 'userId' | 'audience' | 'createdAt'> & { viewers?: string[] | null }): Promise<boolean> {
  if (viewer === s.userId) return true;
  if (s.viewers) {
    if ((await blockedBetween(ctx.db, viewer, [s.userId])).has(s.userId)) return false;
    return s.viewers.includes(viewer) || (await lateContacts(ctx, viewer, [s])).has(s.id);
  }
  if (s.audience !== 'close_friends') return canView(ctx, viewer, s.userId);
  if ((await blockedBetween(ctx.db, viewer, [s.userId])).has(s.userId)) return false;
  return (await isCloseFriend(ctx, s.userId, viewer)) && (await contactIdsOf(ctx.db, s.userId, [viewer])).has(viewer);
}

/** Statuses with a `viewers` snapshot that `viewer` may see anyway: they became the owner's contact only after it
 *  was posted (so the snapshot couldn't include them) and the owner's current setting allows them. */
async function lateContacts(ctx: AppContext, viewer: string, list: (Pick<Status, 'id' | 'userId' | 'audience' | 'createdAt'> & { viewers?: string[] | null })[]): Promise<Set<string>> {
  const cand = list.filter((s) => s.viewers && s.audience === 'contacts' && !s.viewers.includes(viewer) && s.userId !== viewer);
  if (!cand.length) return new Set();
  const owners = [...new Set(cand.map((s) => s.userId))];
  const [since, allowed] = await Promise.all([contactSince(ctx.db, viewer, owners), ownersAllowing(ctx, viewer, owners)]);
  return new Set(cand.filter((s) => allowed.has(s.userId) && (since.get(s.userId)?.getTime() ?? 0) > s.createdAt.getTime()).map((s) => s.id));
}

async function postedAs(ctx: AppContext, me: string, clientId: string): Promise<Status | undefined> {
  return (await ctx.db.select().from(statuses).where(and(eq(statuses.userId, me), eq(statuses.clientId, clientId))).limit(1))[0];
}

export type StatusInput = { kind: 'text' | 'image' | 'video' | 'voice'; text?: string; caption?: string; media?: Status['media']; background?: string; font?: string; style?: StatusStyle; audience?: 'contacts' | 'close_friends'; mentions?: string[]; music?: Status['music']; overlay?: Status['overlay']; allowShare?: boolean; clientId?: string };

/** Does any status column of `statuses` mention this storage key? */
const usesKey = (key: string) => {
  const like = `%${key}%`;
  return sql`(coalesce(${statuses.media}::text, '') like ${like} or coalesce(${statuses.music}::text, '') like ${like} or coalesce(${statuses.overlay}::text, '') like ${like})`;
};

/** A file in someone else's folder may only be reposted while a live status of theirs with it allows sharing (and
 *  `me` may see that status). Anything else of another account's is refused. */
async function checkForeignFiles(ctx: AppContext, me: string, input: StatusInput) {
  for (const f of [input.media, input.music, input.overlay]) {
    const key = keyFromMediaUrl(f?.url);
    const owner = key?.split('/')[1];
    if (!key || owner === me) continue;
    if (!key.startsWith('status/')) throw badRequest('invalid_media_url', 'Media must be uploaded through Vaanio');
    const shared = await ctx.db.select().from(statuses).where(and(eq(statuses.userId, owner!), eq(statuses.allowShare, true), live(), usesKey(key))).limit(5);
    let ok = false;
    for (const st of shared) if ((ok = await canSee(ctx, me, st))) break;
    if (!ok) throw forbidden('share_not_allowed', 'This status can’t be shared');
  }
}

/** The rules every status must pass (posted now, scheduled, or published from the schedule). */
async function checkStatusInput(ctx: AppContext, me: string, input: StatusInput) {
  checkStatusShape(ctx, input);
  await checkForeignFiles(ctx, me, input);
}

function checkStatusShape(ctx: AppContext, input: StatusInput) {
  if (input.kind === 'text' && !input.text) throw badRequest('empty_status', 'Type something for your status');
  if (input.kind !== 'text' && !input.media) throw badRequest('media_required', 'Upload the photo, video or voice note first');
  if (input.media && !isOwnMediaUrl(ctx, input.media.url)) throw badRequest('invalid_media_url', 'Media must be uploaded through Vaanio');
  const prefix = { image: 'image/', video: 'video/', voice: 'audio/', text: '' }[input.kind];
  if (input.media && (input.kind === 'text' || !input.media.mimeType.startsWith(prefix))) throw badRequest('media_mismatch', 'File type doesn’t match the status type');
  if (input.kind === 'voice' && (input.media?.durationSec ?? 0) > MAX_VOICE_STATUS_SEC + 1) throw badRequest('voice_too_long', `Voice status can be up to ${MAX_VOICE_STATUS_SEC} seconds`);
  if (input.music && input.kind === 'voice') throw badRequest('music_not_allowed', 'Music can be added to photo, video and text statuses');
  if (input.overlay && input.kind !== 'video') throw badRequest('overlay_not_allowed', 'Only video statuses carry a sticker layer');
  if (input.overlay && !isOwnMediaUrl(ctx, input.overlay.url)) throw badRequest('invalid_media_url', 'Media must be uploaded through Vaanio');
  if (input.music && !isOwnMediaUrl(ctx, input.music.url)) throw badRequest('invalid_media_url', 'Media must be uploaded through Vaanio');
}

/** `lenientMentions`: a scheduled status drops mentions of people who can no longer see it instead of failing. */
export async function postStatus(ctx: AppContext, me: string, input: StatusInput, opts: { lenientMentions?: boolean } = {}) {
  const earlier = input.clientId ? await postedAs(ctx, me, input.clientId) : undefined;
  if (earlier) return toDto(earlier, me);
  await checkStatusInput(ctx, me, input);
  const audienceKind = input.audience ?? 'contacts';
  // who will be able to see it — mentions must come from these people
  const allowed = await viewersOf(ctx, me, audienceKind);
  const allowedSet = new Set(allowed);
  const mentions = [...new Set(input.mentions ?? [])].filter((id) => id !== me && (!opts.lenientMentions || allowedSet.has(id)));
  if (mentions.some((id) => !allowedSet.has(id))) {
    throw badRequest('mention_not_allowed', audienceKind === 'close_friends' ? 'You can only mention your close friends in this status' : 'You can only mention people who can see your status');
  }
  const now = new Date();
  const [row] = await ctx.db
    .insert(statuses)
    .values({ userId: me, kind: input.kind, text: input.text || null, caption: input.caption || null, media: input.media ?? null, background: input.kind === 'text' || input.kind === 'voice' ? input.background ?? null : null, font: input.kind === 'text' ? input.font ?? null : null, style: input.kind === 'text' ? input.style ?? null : null, audience: audienceKind, viewers: allowed, mentions: mentions.length ? mentions : null, music: input.music ?? null, overlay: input.overlay ?? null, allowShare: !!input.allowShare, clientId: input.clientId ?? null, createdAt: now, expiresAt: new Date(now.getTime() + STATUS_TTL_MS) })
    .onConflictDoNothing()
    .returning();
  // the same post sent twice at the same moment: the other request saved it
  if (!row) return toDto((await postedAs(ctx, me, input.clientId!))!, me);
  ctx.realtime.toUsers(allowed, 'status:new', { userId: me, statusId: row.id });
  if (mentions.length) {
    // the phone also sends each of them a chat message (end-to-end encrypted) — this is the live nudge
    ctx.realtime.toUsers(mentions, 'status:mention', { userId: me, statusId: row.id });
    const [owner] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, me));
    for (const id of mentions) {
      if (!ctx.presence.isForeground(id)) void ctx.push.sendToUser(id, { title: owner?.name ?? 'Vaanio', body: 'Mentioned you in their status', data: { type: 'status_mention', statusId: row.id } });
    }
  }
  return toDto(row, me);
}

export async function deleteStatus(ctx: AppContext, me: string, id: string) {
  // expired = gone for everyone at once; the row goes when its files are deleted, so a storage error is retried
  const r = await ctx.db.update(statuses).set({ expiresAt: new Date(0) }).where(and(eq(statuses.id, id), eq(statuses.userId, me))).returning();
  if (!r.length) throw notFound('Status');
  const copies = await withdrawCopies(ctx, me, r[0]).catch((e) => { logger.warn('status copies cleanup failed', { err: (e as Error).message }); return [] as Status[]; });
  // phones reload their feed on this event, so the deleted status disappears there too
  for (const x of [r[0], ...copies]) ctx.realtime.toUsers([...(x.viewers ?? []), ...(x.userId === me ? [] : [x.userId])], 'status:new', { userId: x.userId, statusId: x.id });
  void dropStatuses(ctx, r).catch((e) => logger.warn('status cleanup failed', { err: (e as Error).message }));
}

/** The owner deleted a status: other people's reposts of its files end now and their scheduled copies are dropped,
 *  so the files can go too. */
async function withdrawCopies(ctx: AppContext, me: string, st: Status): Promise<Status[]> {
  const ended: Status[] = [];
  for (const f of statusFiles(st, me)) {
    if (f.owner !== me) continue;
    ended.push(...await ctx.db.update(statuses).set({ expiresAt: new Date(0) }).where(and(ne(statuses.userId, me), live(), usesKey(f.key))).returning());
    const gone = await ctx.db.delete(scheduledStatuses)
      .where(and(ne(scheduledStatuses.userId, me), sql`${scheduledStatuses.payload}::text like ${`%${f.key}%`}`))
      .returning({ id: scheduledStatuses.id, userId: scheduledStatuses.userId });
    for (const g of gone) ctx.realtime.toUser(g.userId, 'status:schedule_failed', { scheduledId: g.id });
  }
  return ended;
}

/** The stored files behind a status (media, song, video sticker layer), with their owner-folder keys. */
export function statusFiles(s: Pick<Status, 'media' | 'music' | 'overlay'>, userId = ''): { key: string; mimeType: string; owner: string }[] {
  const out: { key: string; mimeType: string; owner: string }[] = [];
  for (const f of [s.media, s.music, s.overlay] as ({ url?: string; key?: string; mimeType?: string } | null | undefined)[]) {
    if (!f) continue;
    // a reshare shows someone else's upload: only the checked URL may name them, never the app's own `key`
    const fromUrl = keyFromMediaUrl(f.url);
    const key = fromUrl ?? f.key;
    if (key?.startsWith('status/')) out.push({ key, mimeType: f.mimeType ?? 'application/octet-stream', owner: fromUrl?.split('/')[1] ?? userId });
  }
  return out;
}

/** Delete statuses that are over, files first ("gone after 24 hours" includes them): when storage fails for one, only
 *  that status stays (hidden) for the next cleanup. A file another status still uses (a reshare) is kept. */
async function dropStatuses(ctx: AppContext, gone: Status[]): Promise<number> {
  let dropped = 0;
  for (const st of gone) {
    let failed = false;
    for (const f of statusFiles(st, st.userId)) {
      try {
        // only a status still showing counts (copies withdrawn by the owner are already over)
        const [still] = await ctx.db
          .select({ one: sql`1` })
          .from(statuses)
          .where(and(ne(statuses.id, st.id), live(), usesKey(f.key)))
          .limit(1);
        if (!still && !(await scheduledUses(ctx, f.key))) await deleteOwnedObject(ctx, f.owner, f.key, f.mimeType);
      } catch (e) {
        failed = true;
        logger.warn('status media cleanup failed', { err: (e as Error).message });
      }
    }
    if (!failed) dropped += (await ctx.db.delete(statuses).where(eq(statuses.id, st.id)).returning({ id: statuses.id })).length;
  }
  return dropped;
}

/** The Updates tab: my statuses (with view/like counts) + everyone whose statuses I may see, split into recent /
 *  viewed / muted, newest first. */
export async function feed(ctx: AppContext, me: string) {
  // the people who have me as a contact: it's the owner's choice who sees a status
  const contacts = [...(await ownersWithContact(ctx.db, me))];
  // older statuses (no `viewers` snapshot) follow the owner's current setting; newer ones only their own audience
  const blocked = contacts.length ? await blockedBetween(ctx.db, me, contacts) : new Set<string>();
  const candidates = contacts.filter((id) => !blocked.has(id));
  const [mine, othersAll, muted] = await Promise.all([
    ctx.db.select().from(statuses).where(and(eq(statuses.userId, me), live())).orderBy(asc(statuses.createdAt)),
    candidates.length ? ctx.db.select().from(statuses).where(and(inArray(statuses.userId, candidates), live())).orderBy(asc(statuses.createdAt)) : Promise.resolve([] as Status[]),
    ctx.db.select({ id: statusMutes.mutedUserId }).from(statusMutes).where(eq(statusMutes.userId, me)),
  ]);
  const currentlyAllowed = await ownersAllowing(ctx, me, [...new Set(othersAll.filter((s) => !s.viewers).map((s) => s.userId))]);
  // close-friends statuses only from people who put me on their list
  const cfOf = new Set((await ctx.db.select({ owner: statusCloseFriends.ownerId }).from(statusCloseFriends).where(eq(statusCloseFriends.userId, me))).map((r) => r.owner));
  const late = await lateContacts(ctx, me, othersAll);
  const others = othersAll.filter((s) =>
    s.viewers ? s.viewers.includes(me) || late.has(s.id) : currentlyAllowed.has(s.userId) && (s.audience !== 'close_friends' || cfOf.has(s.userId)));
  // everyone's views of my statuses, only my own of other people's
  const [views, seenByMe] = await Promise.all([
    mine.length ? ctx.db.select().from(statusViews).where(inArray(statusViews.statusId, mine.map((s) => s.id))) : [],
    others.length ? ctx.db.select().from(statusViews).where(and(eq(statusViews.viewerId, me), inArray(statusViews.statusId, others.map((s) => s.id)))) : [],
  ]);
  const myView = new Map(seenByMe.map((v) => [v.statusId, v]));
  const profiles = await publicProfiles(ctx, me, [...new Set(others.map((s) => s.userId))]);
  const mutedSet = new Set(muted.map((m) => m.id));

  const byOwner = new Map<string, Status[]>();
  for (const s of others) byOwner.set(s.userId, [...(byOwner.get(s.userId) ?? []), s]);
  const updates = [...byOwner].map(([userId, list]) => {
    const seen = (s: Status) => myView.has(s.id);
    return {
      user: profiles.get(userId)!,
      muted: mutedSet.has(userId),
      allViewed: list.every(seen),
      lastAt: list[list.length - 1].createdAt.toISOString(),
      statuses: list.map((s) => ({ ...toDto(s, me), viewed: seen(s), myReaction: myView.get(s.id)?.reaction ?? null })),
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

/** Like (❤️) or react with any emoji; `null` removes it. */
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
    if (!ctx.presence.isForeground(s.userId)) {
      void ctx.push.sendToUser(s.userId, { title: viewer?.name ?? 'Vaanio', body: `Reacted ${emoji} to your status`, data: { type: 'status_reaction', statusId, emoji } });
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
  const r = await ctx.db.select().from(statuses).where(lt(statuses.expiresAt, new Date(Date.now() - 3_600_000)));
  return dropStatuses(ctx, r);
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

/* ---------- scheduled statuses ---------- */
/** Earliest / latest a status can be scheduled; the phone asks for 5 min, a minute of slack covers clock drift. */
export const SCHEDULE_MIN_MS = 4 * 60_000;
export const SCHEDULE_MAX_MS = 7 * 24 * 3_600_000 + 10 * 60_000;

const scheduledDto = (r: ScheduledStatus) => ({ ...(r.payload as StatusInput), id: r.id, clientId: r.clientId, publishAt: r.publishAt.toISOString(), createdAt: r.createdAt.toISOString() });

function checkPublishAt(at: Date, now = new Date()) {
  const ms = at.getTime() - now.getTime();
  if (!(ms >= SCHEDULE_MIN_MS)) throw badRequest('schedule_too_soon', 'Pick a time at least 5 minutes from now');
  if (ms > SCHEDULE_MAX_MS) throw badRequest('schedule_too_far', 'You can schedule a status up to 7 days ahead');
}

/** Is this stored file still waiting in a scheduled status? */
async function scheduledUses(ctx: AppContext, key: string): Promise<boolean> {
  const [r] = await ctx.db.select({ one: sql`1` }).from(scheduledStatuses).where(sql`${scheduledStatuses.payload}::text like ${`%${key}%`}`).limit(1);
  return !!r;
}

const scheduledByClient = async (ctx: AppContext, me: string, clientId: string) =>
  (await ctx.db.select().from(scheduledStatuses).where(and(eq(scheduledStatuses.userId, me), eq(scheduledStatuses.clientId, clientId))).limit(1))[0];

/** Store a status to be posted at `publishAt`. Who sees it is worked out then (current privacy, close friends, blocks). */
export async function scheduleStatus(ctx: AppContext, me: string, input: StatusInput & { publishAt: string }) {
  const { publishAt, clientId, ...payload } = input;
  const earlier = clientId ? await scheduledByClient(ctx, me, clientId) : undefined;
  if (earlier) return scheduledDto(earlier);
  const at = new Date(publishAt);
  checkPublishAt(at);
  await checkStatusInput(ctx, me, payload);
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(scheduledStatuses).where(eq(scheduledStatuses.userId, me));
  if (n >= MAX_SCHEDULED_STATUSES) throw badRequest('too_many_scheduled', `You can have up to ${MAX_SCHEDULED_STATUSES} scheduled statuses`);
  // mentions are checked now for a clear error, and again when it's posted
  if (payload.mentions?.length) {
    const allowed = new Set(await viewersOf(ctx, me, payload.audience ?? 'contacts'));
    if (payload.mentions.some((id) => id !== me && !allowed.has(id))) throw badRequest('mention_not_allowed', 'You can only mention people who can see your status');
  }
  const [row] = await ctx.db.insert(scheduledStatuses).values({ userId: me, payload, publishAt: at, clientId: clientId ?? null }).onConflictDoNothing().returning();
  const saved = row ?? (await scheduledByClient(ctx, me, clientId!));
  void armStatusScheduler(ctx);
  return scheduledDto(saved);
}

export async function listScheduled(ctx: AppContext, me: string) {
  const rows = await ctx.db.select().from(scheduledStatuses).where(eq(scheduledStatuses.userId, me)).orderBy(asc(scheduledStatuses.publishAt));
  return rows.map(scheduledDto);
}

export async function reschedule(ctx: AppContext, me: string, id: string, publishAt: string) {
  const at = new Date(publishAt);
  checkPublishAt(at);
  const [row] = await ctx.db.update(scheduledStatuses).set({ publishAt: at }).where(and(eq(scheduledStatuses.id, id), eq(scheduledStatuses.userId, me))).returning();
  if (!row) throw notFound('Scheduled status');
  void armStatusScheduler(ctx);
  return scheduledDto(row);
}

/** Cancel: the row goes, and its uploaded files unless a status or another scheduled one uses them. */
export async function cancelScheduled(ctx: AppContext, me: string, id: string) {
  const [row] = await ctx.db.delete(scheduledStatuses).where(and(eq(scheduledStatuses.id, id), eq(scheduledStatuses.userId, me))).returning();
  if (!row) throw notFound('Scheduled status');
  await releaseScheduledFiles(ctx, row).catch((e) => logger.warn('scheduled status cleanup failed', { err: (e as Error).message }));
}

async function releaseScheduledFiles(ctx: AppContext, row: ScheduledStatus) {
  const p = row.payload as StatusInput;
  for (const f of statusFiles({ media: p.media ?? null, music: p.music ?? null, overlay: p.overlay ?? null }, row.userId)) {
    const like = `%${f.key}%`;
    const [inStatus] = await ctx.db.select({ one: sql`1` }).from(statuses)
      .where(sql`(coalesce(${statuses.media}::text, '') like ${like} or coalesce(${statuses.music}::text, '') like ${like} or coalesce(${statuses.overlay}::text, '') like ${like})`).limit(1);
    if (!inStatus && !(await scheduledUses(ctx, f.key))) await deleteOwnedObject(ctx, f.owner, f.key, f.mimeType);
  }
}

/** Post every scheduled status that is due. Idempotent (each keeps its clientId), so a crash mid-way repeats nothing. */
export async function publishDueStatuses(ctx: AppContext, now = new Date()): Promise<number> {
  const due = await ctx.db.select().from(scheduledStatuses).where(lt(scheduledStatuses.publishAt, new Date(now.getTime() + 1000))).orderBy(asc(scheduledStatuses.publishAt)).limit(100);
  let posted = 0;
  for (const row of due) {
    const input = { ...(row.payload as StatusInput), clientId: row.clientId ?? `sch_${row.id}` };
    try {
      const status = await postStatus(ctx, row.userId, input, { lenientMentions: true });
      await ctx.db.delete(scheduledStatuses).where(eq(scheduledStatuses.id, row.id));
      ctx.realtime.toUser(row.userId, 'status:published', { scheduledId: row.id, status });
      posted++;
    } catch (e) {
      // a rule it no longer passes: drop it and tell the owner; anything else (database) is retried
      const code = (e as { status?: number }).status;
      if (code !== 400 && code !== 403) {
        logger.warn('scheduled status publish failed', { err: (e as Error).message });
        continue;
      }
      await ctx.db.delete(scheduledStatuses).where(eq(scheduledStatuses.id, row.id));
      await releaseScheduledFiles(ctx, row).catch(() => undefined);
      ctx.realtime.toUser(row.userId, 'status:schedule_failed', { scheduledId: row.id });
      void ctx.push.sendToUser(row.userId, { title: 'Vaanio', body: 'Your scheduled status couldn’t be posted', data: { type: 'status_schedule_failed' } });
    }
  }
  return posted;
}

/** One timer per server, set for the next due status only, so the database can sleep in between. */
const timers = new WeakMap<AppContext, ReturnType<typeof setTimeout>>();
const MAX_WAIT_MS = 6 * 3_600_000;

/** `retry`: called after a run, so anything still overdue failed and waits a minute. */
export async function armStatusScheduler(ctx: AppContext, opts: { retry?: boolean } = {}): Promise<void> {
  try {
    const [next] = await ctx.db.select({ at: scheduledStatuses.publishAt }).from(scheduledStatuses).orderBy(asc(scheduledStatuses.publishAt)).limit(1);
    stopStatusScheduler(ctx);
    if (!next) return;
    const left = next.at.getTime() - Date.now();
    const wait = left <= 0 ? (opts.retry ? 60_000 : 250) : Math.min(left, MAX_WAIT_MS);
    const t = setTimeout(() => {
      timers.delete(ctx);
      void publishDueStatuses(ctx)
        .catch((e) => logger.warn('scheduled statuses failed', { err: (e as Error).message }))
        .finally(() => void armStatusScheduler(ctx, { retry: true }));
    }, wait);
    t.unref();
    timers.set(ctx, t);
  } catch (e) {
    logger.warn('status scheduler failed', { err: (e as Error).message });
  }
}

export function stopStatusScheduler(ctx: AppContext) {
  const t = timers.get(ctx);
  if (t) clearTimeout(t);
  timers.delete(ctx);
}
