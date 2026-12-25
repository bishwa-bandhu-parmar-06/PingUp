import { and, asc, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { callEventGuests, callEvents, callLinks, users } from '../db/schema.js';
import { randomCode } from '../utils/crypto.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { releasePhoto } from './media.service.js';
import { blockedBetween, isOwnAvatarUrl, publicProfiles } from './user.service.js';
import { MAX_CALL_PARTICIPANTS } from './groupcall.service.js';

type Media = 'voice' | 'video';
export interface EventInput {
  title: string;
  description?: string | null;
  cover?: string | null;
  startsAt: string;
  endsAt: string;
  media: Media;
  requireApproval: boolean;
  reminderMinutes: number | null;
  guestIds: string[];
}

/* ---------------- call links (Calls tab → "New call link") ---------------- */
export async function createCallLink(ctx: AppContext, me: string, media: Media, requireApproval: boolean) {
  const code = randomCode(10);
  await ctx.db.insert(callLinks).values({ code, creatorId: me, media, requireApproval });
  return { code, media, requireApproval };
}

export async function updateCallLink(ctx: AppContext, me: string, code: string, patch: { media?: Media; requireApproval?: boolean; revoke?: boolean }) {
  const [l] = await ctx.db.select().from(callLinks).where(eq(callLinks.code, code)).limit(1);
  if (!l || l.revokedAt) throw notFound('Call link');
  if (l.creatorId !== me) throw forbidden('not_yours', 'Only the person who made this link can change it');
  await ctx.db.update(callLinks).set({
    ...(patch.media ? { media: patch.media } : {}),
    ...(patch.requireApproval !== undefined ? { requireApproval: patch.requireApproval } : {}),
    ...(patch.revoke ? { revokedAt: new Date() } : {}),
  }).where(eq(callLinks.code, code));
  return { code, media: patch.media ?? l.media, requireApproval: patch.requireApproval ?? l.requireApproval, revoked: !!patch.revoke };
}

/* ---------------- scheduled calls / events ---------------- */
function check(input: EventInput) {
  const s = Date.parse(input.startsAt);
  const e = Date.parse(input.endsAt);
  if (!Number.isFinite(s) || !Number.isFinite(e)) throw badRequest('invalid_time', 'Pick a start and end time');
  if (e <= s) throw badRequest('invalid_time', 'The end time must be after the start time');
  if (e < Date.now()) throw badRequest('invalid_time', 'This time has already passed');
  if (e - s > 24 * 3600_000) throw badRequest('invalid_time', 'Calls can be scheduled for up to 24 hours');
  if (input.guestIds.length > MAX_CALL_PARTICIPANTS - 1) throw badRequest('too_many_guests', `Invite up to ${MAX_CALL_PARTICIPANTS - 1} people`);
  return { s: new Date(s), e: new Date(e) };
}

/** A built-in cover (`preset:party`) or a photo I uploaded: any other address would show guests' internet addresses. */
function checkCover(ctx: AppContext, me: string, cover: string | null | undefined, current?: string | null) {
  if (!cover || cover === current || /^preset:[a-z]{1,24}$/.test(cover) || isOwnAvatarUrl(ctx, me, cover)) return;
  throw badRequest('invalid_cover', 'Upload the photo with PingUp first');
}

/** The uploaded photo an event no longer shows goes from storage (kept while anything else uses it). */
function releaseCover(ctx: AppContext, me: string, cover: string | null) {
  if (cover && isOwnAvatarUrl(ctx, me, cover)) void releasePhoto(ctx, cover).catch((e) => logger.warn('old event cover not deleted', { err: (e as Error).message }));
}

/** The guests who can be invited: real accounts (one may have been deleted since), no block either way. */
async function reachableGuests(ctx: AppContext, me: string, ids: string[]) {
  const wanted = [...new Set(ids)].filter((id) => id !== me);
  if (!wanted.length) return [];
  const [found, blocked] = await Promise.all([
    ctx.db.select({ id: users.id }).from(users).where(inArray(users.id, wanted)),
    blockedBetween(ctx.db, me, wanted),
  ]);
  return found.map((u) => u.id).filter((id) => !blocked.has(id));
}

/** My own phone plans its reminders again after I change something (no banner: `self`). */
const tellMyself = (ctx: AppContext, me: string, eventId: string) => ctx.realtime.toUser(me, 'call-event:changed', { eventId, kind: 'updated', self: true });

async function view(ctx: AppContext, me: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await ctx.db.select({ ev: callEvents, link: callLinks }).from(callEvents).innerJoin(callLinks, eq(callLinks.code, callEvents.linkCode)).where(inArray(callEvents.id, ids));
  const guests = await ctx.db.select().from(callEventGuests).where(inArray(callEventGuests.eventId, ids));
  const people = await publicProfiles(ctx, me, [...new Set([...rows.map((r) => r.ev.hostId), ...guests.map((g) => g.userId)])]);
  return rows
    .map(({ ev, link }) => {
      const gs = guests.filter((g) => g.eventId === ev.id);
      const mine = gs.find((g) => g.userId === me);
      return {
        id: ev.id,
        title: ev.title,
        description: ev.description,
        cover: ev.cover,
        startsAt: ev.startsAt.toISOString(),
        endsAt: ev.endsAt.toISOString(),
        media: link.media,
        requireApproval: link.requireApproval,
        linkCode: ev.linkCode,
        reminderMinutes: ev.reminderMinutes,
        cancelled: !!ev.cancelledAt,
        host: people.get(ev.hostId) ?? null,
        isHost: ev.hostId === me,
        going: ev.hostId === me ? true : (mine?.going ?? null),
        guests: gs.map((g) => ({ user: people.get(g.userId) ?? null, going: g.going })).filter((g) => g.user),
      };
    })
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

const PUSH_TEXT = {
  invited: 'Invited you to a call',
  updated: 'Changed a scheduled call',
  cancelled: 'Cancelled a scheduled call',
  removed: 'Removed you from a scheduled call',
};

/** `startsAt`: a closed app moves the reminder it saved */
async function notifyGuests(ctx: AppContext, hostId: string, eventId: string, startsAt: Date, ids: string[], kind: keyof typeof PUSH_TEXT) {
  if (!ids.length) return;
  ctx.realtime.toUsers(ids, 'call-event:changed', { eventId, kind });
  const [host] = [...(await publicProfiles(ctx, ids[0], [hostId])).values()];
  for (const id of ids) {
    // an app in the background may be paused: it needs the push too
    if (!ctx.presence.isForeground(id)) void ctx.push.sendToUser(id, { title: host?.name ?? 'PingUp', body: PUSH_TEXT[kind], data: { type: 'call_event', eventId, kind, startsAt: String(startsAt.getTime()) } });
  }
}

export async function createCallEvent(ctx: AppContext, me: string, input: EventInput) {
  const { s, e } = check(input);
  checkCover(ctx, me, input.cover);
  const guests = await reachableGuests(ctx, me, input.guestIds);
  const code = randomCode(10);
  // all or nothing: a failed save must not leave a half-made event behind
  const ev = await ctx.db.transaction(async (tx) => {
    await tx.insert(callLinks).values({ code, creatorId: me, media: input.media, requireApproval: input.requireApproval });
    const [row] = await tx.insert(callEvents).values({
      hostId: me, title: input.title, description: input.description || null, cover: input.cover || null,
      startsAt: s, endsAt: e, linkCode: code, reminderMinutes: input.reminderMinutes,
    }).returning();
    if (guests.length) await tx.insert(callEventGuests).values(guests.map((userId) => ({ eventId: row.id, userId })));
    return row;
  });
  tellMyself(ctx, me, ev.id);
  await notifyGuests(ctx, me, ev.id, s, guests, 'invited');
  return (await view(ctx, me, [ev.id]))[0];
}

async function hosted(ctx: AppContext, me: string, id: string) {
  const [ev] = await ctx.db.select().from(callEvents).where(eq(callEvents.id, id)).limit(1);
  if (!ev) throw notFound('Event');
  if (ev.hostId !== me) throw forbidden('host_only', 'Only the host can change this event');
  return ev;
}

export async function updateCallEvent(ctx: AppContext, me: string, id: string, input: EventInput) {
  const ev = await hosted(ctx, me, id);
  const { s, e } = check(input);
  checkCover(ctx, me, input.cover, ev.cover);
  const before = (await ctx.db.select({ id: callEventGuests.userId }).from(callEventGuests).where(eq(callEventGuests.eventId, id))).map((g) => g.id);
  const next = await reachableGuests(ctx, me, input.guestIds);
  const gone = before.filter((g) => !next.includes(g));
  const added = next.filter((g) => !before.includes(g));
  await ctx.db.transaction(async (tx) => {
    await tx.update(callEvents).set({ title: input.title, description: input.description || null, cover: input.cover || null, startsAt: s, endsAt: e, reminderMinutes: input.reminderMinutes }).where(eq(callEvents.id, id));
    await tx.update(callLinks).set({ media: input.media, requireApproval: input.requireApproval }).where(eq(callLinks.code, ev.linkCode));
    if (gone.length) await tx.delete(callEventGuests).where(and(eq(callEventGuests.eventId, id), inArray(callEventGuests.userId, gone)));
    if (added.length) await tx.insert(callEventGuests).values(added.map((userId) => ({ eventId: id, userId })));
  });
  if ((input.cover || null) !== ev.cover) releaseCover(ctx, me, ev.cover);
  tellMyself(ctx, me, id);
  await notifyGuests(ctx, me, id, s, added, 'invited');
  await notifyGuests(ctx, me, id, s, next.filter((g) => !added.includes(g)), 'updated');
  await notifyGuests(ctx, me, id, s, gone, 'removed');
  return (await view(ctx, me, [id]))[0];
}

export async function cancelCallEvent(ctx: AppContext, me: string, id: string) {
  const ev = await hosted(ctx, me, id);
  await ctx.db.update(callEvents).set({ cancelledAt: new Date(), cover: null }).where(eq(callEvents.id, id));
  releaseCover(ctx, me, ev.cover);
  await ctx.db.update(callLinks).set({ revokedAt: new Date() }).where(eq(callLinks.code, ev.linkCode));
  const guests = (await ctx.db.select({ id: callEventGuests.userId }).from(callEventGuests).where(eq(callEventGuests.eventId, id))).map((g) => g.id);
  tellMyself(ctx, me, id);
  await notifyGuests(ctx, me, id, ev.startsAt, guests, 'cancelled');
}

export async function rsvpCallEvent(ctx: AppContext, me: string, id: string, going: boolean) {
  const [g] = await ctx.db.select().from(callEventGuests).where(and(eq(callEventGuests.eventId, id), eq(callEventGuests.userId, me))).limit(1);
  if (!g) throw notFound('Event');
  await ctx.db.update(callEventGuests).set({ going }).where(and(eq(callEventGuests.eventId, id), eq(callEventGuests.userId, me)));
  const [ev] = await ctx.db.select({ hostId: callEvents.hostId }).from(callEvents).where(eq(callEvents.id, id));
  if (ev) ctx.realtime.toUser(ev.hostId, 'call-event:changed', { eventId: id, kind: 'rsvp' });
  tellMyself(ctx, me, id);
  return (await view(ctx, me, [id]))[0];
}

/** Events I host or am invited to; `past` = ended ones (newest first), otherwise upcoming / in progress. */
export async function listCallEvents(ctx: AppContext, me: string, past = false) {
  const now = new Date();
  const invited = (await ctx.db.select({ id: callEventGuests.eventId }).from(callEventGuests).where(eq(callEventGuests.userId, me))).map((r) => r.id);
  const who = invited.length ? or(eq(callEvents.hostId, me), inArray(callEvents.id, invited)) : eq(callEvents.hostId, me);
  const when = past ? and(isNull(callEvents.cancelledAt), gt(callEvents.startsAt, new Date(0))) : and(gt(callEvents.endsAt, now), isNull(callEvents.cancelledAt));
  const rows = await ctx.db.select({ id: callEvents.id, endsAt: callEvents.endsAt }).from(callEvents).where(and(who, when)).orderBy(past ? desc(callEvents.startsAt) : asc(callEvents.startsAt)).limit(100);
  const ids = rows.filter((r) => (past ? r.endsAt <= now : true)).map((r) => r.id);
  return view(ctx, me, ids);
}

export async function getCallEvent(ctx: AppContext, me: string, id: string) {
  const [ev] = await view(ctx, me, [id]);
  if (!ev || (!ev.isHost && !ev.guests.some((g) => g.user?.id === me))) throw notFound('Event');
  return ev;
}
