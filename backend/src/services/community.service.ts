import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import type { Q } from '../db/index.js';
import { chatMembers, chats, communities, groupJoinRequests, type Chat, type Community } from '../db/schema.js';
import { randomCode } from '../utils/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { MAX_COMMUNITY_GROUPS } from '../validators/communities.js';
import { activeMemberIds, getChat } from './chat.service.js';
import { addable, createGroup, joinNames, MAX_GROUP_MEMBERS, nameOf } from './group.service.js';
import { releasePhoto } from './media.service.js';
import { postSystemMessage } from './message.service.js';
import { isOwnAvatarUrl, publicProfiles } from './user.service.js';

/** Communities: server metadata linking groups. Members and admins are the announcement group's own, so its
 *  admin-only sending and the phones' E2EE admin checks work unchanged. */

type Role = 'admin' | 'member';
const REJOIN = { leftAt: null, role: 'member' as const, deletedAt: null, clearedAt: null, archived: false, pinnedAt: null };
const full = () => conflict('community_full', `Communities can have up to ${MAX_GROUP_MEMBERS} members`);

async function insertMembers(db: Q, chatId: string, ids: string[], now: Date) {
  if (!ids.length) return;
  await db.insert(chatMembers).values(ids.map((userId) => ({ chatId, userId, joinedAt: now })))
    .onConflictDoUpdate({ target: [chatMembers.chatId, chatMembers.userId], set: { ...REJOIN, joinedAt: now } });
}

async function activeRole(db: Q, chatId: string, userId: string) {
  const [m] = await db.select({ role: chatMembers.role }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)));
  return m?.role ?? null;
}

/** The community and my role; 404 for outsiders (and former members) so ids can't be probed. */
async function mine(ctx: AppContext, communityId: string, me: string): Promise<{ c: Community; role: Role }> {
  const [c] = await ctx.db.select().from(communities).where(eq(communities.id, communityId)).limit(1);
  const role = c ? await activeRole(ctx.db, c.announcementChatId, me) : null;
  if (!c || !role) throw notFound('Community');
  return { c, role: role === 'admin' ? 'admin' : 'member' };
}

async function requireAdmin(ctx: AppContext, communityId: string, me: string) {
  const x = await mine(ctx, communityId, me);
  if (x.role !== 'admin') throw forbidden('admins_only', 'Only community admins can do that');
  return x;
}

const linkedGroupIds = async (db: Q, c: Community) =>
  (await db.select({ id: chats.id }).from(chats).where(and(eq(chats.communityId, c.id), ne(chats.id, c.announcementChatId)))).map((r) => r.id);

const tellCommunity = async (ctx: AppContext, c: Community, extra: string[] = []) =>
  ctx.realtime.toUsers(new Set([...(await activeMemberIds(ctx.db, c.announcementChatId)), ...extra]), 'community:updated', { communityId: c.id });

/** The community a group belongs to, and whether it is that community's announcement group. */
export async function communityOf(db: Q, chat: Pick<Chat, 'id' | 'communityId'>): Promise<{ community: Community; announcement: boolean } | null> {
  if (!chat.communityId) return null;
  const [c] = await db.select().from(communities).where(eq(communities.id, chat.communityId)).limit(1);
  return c ? { community: c, announcement: c.announcementChatId === chat.id } : null;
}

/** Announcement groups are run from Community info, not with the group endpoints. */
export async function refuseAnnouncement(db: Q, chat: Pick<Chat, 'id' | 'communityId'>) {
  if ((await communityOf(db, chat))?.announcement) throw badRequest('community_announcements', 'Manage the announcement group from Community info');
}

/** Before people join a linked group: the community must have room for those not in it yet. */
export async function checkCommunityRoom(db: Q, chat: Pick<Chat, 'id' | 'communityId'>, userIds: string[]) {
  const of = await communityOf(db, chat);
  if (!of || of.announcement || !userIds.length) return;
  const current = new Set(await activeMemberIds(db, of.community.announcementChatId));
  const fresh = new Set(userIds.filter((id) => !current.has(id)));
  if (fresh.size && current.size + fresh.size > MAX_GROUP_MEMBERS) throw full();
}

/** People who joined a linked group become community members too (WhatsApp rule). */
export async function followIntoCommunity(ctx: AppContext, chat: Pick<Chat, 'id' | 'communityId'>, userIds: string[], actor: string) {
  const of = await communityOf(ctx.db, chat);
  if (!of || of.announcement || !userIds.length) return;
  await addToAnnouncement(ctx, of.community, actor, userIds).catch((e) => logger.warn('community follow-in skipped', { err: (e as Error).message }));
}

async function addToAnnouncement(ctx: AppContext, c: Community, actor: string, ids: string[]): Promise<string[]> {
  const current = new Set(await activeMemberIds(ctx.db, c.announcementChatId));
  const fresh = [...new Set(ids)].filter((id) => !current.has(id));
  if (!fresh.length) return [];
  if (current.size + fresh.length > MAX_GROUP_MEMBERS) throw full();
  const now = new Date();
  await insertMembers(ctx.db, c.announcementChatId, fresh, now);
  const name = await nameOf(ctx, fresh);
  const line = fresh.length === 1 && fresh[0] === actor ? 'joined' : fresh.length > 3 ? `added ${fresh.length} people` : `added ${joinNames(fresh.map(name))}`;
  await postSystemMessage(ctx, c.announcementChatId, actor, line, now);
  ctx.realtime.toUsers(fresh, 'chat:added', { chatId: c.announcementChatId });
  // E2EE: current members hand their sender keys to the newcomers
  ctx.realtime.toUsers([...current], 'chat:member', { chatId: c.announcementChatId, change: 'added' });
  await tellCommunity(ctx, c);
  return fresh;
}

/** Takes someone out of one group: system line, admin hand-over, events (the rest rotate their group keys). */
async function dropFromChat(ctx: AppContext, chatId: string, userId: string, actor: string, line: string) {
  const role = await activeRole(ctx.db, chatId, userId);
  if (!role) return false;
  const now = new Date();
  await postSystemMessage(ctx, chatId, actor, line, now);
  await ctx.db.transaction(async (tx) => {
    await tx.update(chatMembers).set({ leftAt: now, pinnedAt: null, role: 'member' }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
    if (role !== 'admin') return;
    const [still] = await tx.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.role, 'admin'), isNull(chatMembers.leftAt))).limit(1);
    if (still) return;
    // no admin left: the longest-standing member takes over, as when a group's last admin exits
    const [next] = await tx.select({ id: chatMembers.userId }).from(chatMembers)
      .where(and(eq(chatMembers.chatId, chatId), isNull(chatMembers.leftAt))).orderBy(asc(chatMembers.joinedAt)).limit(1);
    if (next) await tx.update(chatMembers).set({ role: 'admin' }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, next.id)));
  });
  const self = actor === userId;
  ctx.realtime.toUser(userId, self ? 'chat:left' : 'chat:removed', { chatId });
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:member', { chatId, change: self ? 'left' : 'removed' });
  return true;
}

/** Out of the announcement group and every linked group (remove from community / leave it). */
async function dropFromCommunity(ctx: AppContext, c: Community, userId: string, actor: string, line: string) {
  const linked = await linkedGroupIds(ctx.db, c);
  for (const id of linked) await dropFromChat(ctx, id, userId, actor, line);
  if (linked.length) await ctx.db.delete(groupJoinRequests).where(and(inArray(groupJoinRequests.chatId, linked), eq(groupJoinRequests.userId, userId)));
  await dropFromChat(ctx, c.announcementChatId, userId, actor, line);
  ctx.realtime.toUser(userId, 'community:removed', { communityId: c.id });
}

/** Groups I can link: groups I admin that aren't in another community and aren't an announcement group. */
async function linkable(ctx: AppContext, me: string, chatIds: string[], communityId: string | null) {
  if (!chatIds.length) return [];
  const rows = await ctx.db
    .select({ chat: chats, role: chatMembers.role })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(and(inArray(chatMembers.chatId, chatIds), eq(chatMembers.userId, me), isNull(chatMembers.leftAt)));
  const byId = new Map(rows.map((r) => [r.chat.id, r]));
  const out: Chat[] = [];
  for (const id of chatIds) {
    const r = byId.get(id);
    if (!r || r.chat.type !== 'group') throw notFound('Group');
    if (r.role !== 'admin') throw forbidden('admins_only', 'You can only add groups you’re an admin of');
    if (r.chat.communityId && r.chat.communityId === communityId) continue;
    if (r.chat.communityId) throw conflict('already_in_community', `“${r.chat.title ?? 'Group'}” is already part of a community`);
    out.push(r.chat);
  }
  return out;
}

async function linkChats(ctx: AppContext, me: string, c: Community, groups: Chat[]) {
  if (!groups.length) return [];
  const linkedCount = (await linkedGroupIds(ctx.db, c)).length;
  if (linkedCount + groups.length > MAX_COMMUNITY_GROUPS) throw conflict('too_many_groups', `A community can have up to ${MAX_COMMUNITY_GROUPS} groups`);
  const ids = groups.map((g) => g.id);
  const members = (await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(inArray(chatMembers.chatId, ids), isNull(chatMembers.leftAt)))).map((r) => r.id);
  // blocks and Settings › Privacy › Groups decide who comes along; the rest stay in their group only
  const { ok } = await addable(ctx, me, members);
  const current = new Set(await activeMemberIds(ctx.db, c.announcementChatId));
  if (current.size + new Set(ok.filter((id) => !current.has(id))).size > MAX_GROUP_MEMBERS) throw full();
  await ctx.db.update(chats).set({ communityId: c.id }).where(inArray(chats.id, ids));
  for (const g of groups) {
    await postSystemMessage(ctx, g.id, me, `added this group to the community “${c.name}”`);
    ctx.realtime.toUsers(await activeMemberIds(ctx.db, g.id), 'chat:settings', { chatId: g.id });
  }
  await addToAnnouncement(ctx, c, me, ok);
  await tellCommunity(ctx, c);
  return ids;
}

export async function createCommunity(ctx: AppContext, me: string, input: { name: string; description?: string; avatarUrl?: string; groupIds?: string[] }) {
  if (input.avatarUrl && !isOwnAvatarUrl(ctx, me, input.avatarUrl)) throw badRequest('invalid_avatar', 'Upload the photo with PingUp first');
  const groups = await linkable(ctx, me, input.groupIds ?? [], null);
  const now = new Date();
  const c = await ctx.db.transaction(async (tx) => {
    // announcement group: admins post, members read and react
    const [ann] = await tx.insert(chats).values({
      type: 'group', title: input.name, named: true, description: input.description || null, avatarUrl: input.avatarUrl ?? null, createdBy: me, inviteCode: null,
      adminOnlyMessages: true, adminOnlyEdit: true, adminOnlyAdd: true, adminOnlyInvite: true, approvalRequired: false, createdAt: now,
    }).returning({ id: chats.id });
    const [row] = await tx.insert(communities).values({
      name: input.name, description: input.description || null, avatarUrl: input.avatarUrl ?? null, createdBy: me, announcementChatId: ann.id, inviteCode: randomCode(12), createdAt: now,
    }).returning();
    await tx.update(chats).set({ communityId: row.id }).where(eq(chats.id, ann.id));
    await tx.insert(chatMembers).values({ chatId: ann.id, userId: me, role: 'admin', joinedAt: now });
    return row;
  });
  await postSystemMessage(ctx, c.announcementChatId, me, `created community “${c.name}”`, now);
  await linkChats(ctx, me, c, groups);
  return communityInfo(ctx, me, c.id);
}

export async function communityInfo(ctx: AppContext, me: string, communityId: string) {
  const { c, role } = await mine(ctx, communityId, me);
  const memberIds = await activeMemberIds(ctx.db, c.announcementChatId);
  const groups = await ctx.db
    .select({
      chat: chats,
      memberCount: sql<number>`(select count(*) from chat_members x where x.chat_id = "chats"."id" and x.left_at is null)`.mapWith(Number),
      joined: sql<boolean>`exists (select 1 from chat_members x where x.chat_id = "chats"."id" and x.user_id = ${me} and x.left_at is null)`,
      requested: sql<boolean>`exists (select 1 from group_join_requests r where r.chat_id = "chats"."id" and r.user_id = ${me})`,
    })
    .from(chats)
    .where(and(eq(chats.communityId, c.id), ne(chats.id, c.announcementChatId)))
    .orderBy(asc(chats.createdAt));
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    avatarUrl: c.avatarUrl,
    createdBy: c.createdBy,
    createdAt: c.createdAt.toISOString(),
    announcementChatId: c.announcementChatId,
    myRole: role,
    memberCount: memberIds.length,
    adminOnlyAddGroups: c.adminOnlyAddGroups,
    canAddGroups: role === 'admin' || !c.adminOnlyAddGroups,
    inviteCode: role === 'admin' ? c.inviteCode : null,
    // name, icon and size only: never a group's members or invite link
    groups: groups.map((g) => ({
      id: g.chat.id, title: g.chat.title ?? 'Group', avatarUrl: g.chat.avatarUrl, memberCount: g.memberCount, approvalRequired: g.chat.approvalRequired,
      joined: !!g.joined, requested: !!g.requested && !g.joined, full: g.memberCount >= MAX_GROUP_MEMBERS,
    })),
  };
}

export async function listMyCommunities(ctx: AppContext, me: string) {
  const rows = await ctx.db
    .select({
      c: communities,
      role: chatMembers.role,
      memberCount: sql<number>`(select count(*) from chat_members x where x.chat_id = "communities"."announcement_chat_id" and x.left_at is null)`.mapWith(Number),
      groupCount: sql<number>`(select count(*) from chats g where g.community_id = "communities"."id" and g.id <> "communities"."announcement_chat_id")`.mapWith(Number),
    })
    .from(communities)
    .innerJoin(chatMembers, and(eq(chatMembers.chatId, communities.announcementChatId), eq(chatMembers.userId, me), isNull(chatMembers.leftAt)))
    .orderBy(asc(communities.createdAt));
  return {
    communities: rows.map((r) => ({
      id: r.c.id, name: r.c.name, avatarUrl: r.c.avatarUrl, announcementChatId: r.c.announcementChatId, myRole: (r.role === 'admin' ? 'admin' : 'member') as Role,
      memberCount: r.memberCount, groupCount: r.groupCount, createdAt: r.c.createdAt.toISOString(),
    })),
  };
}

/** Members with public profiles only (no phone numbers, privacy-checked like Group info). */
export async function communityMembers(ctx: AppContext, me: string, communityId: string) {
  const { c } = await mine(ctx, communityId, me);
  const rows = await ctx.db
    .select({ userId: chatMembers.userId, role: chatMembers.role, joinedAt: chatMembers.joinedAt })
    .from(chatMembers)
    .where(and(eq(chatMembers.chatId, c.announcementChatId), isNull(chatMembers.leftAt)))
    .orderBy(asc(chatMembers.joinedAt));
  const profiles = await publicProfiles(ctx, me, rows.map((r) => r.userId));
  return { members: rows.map((r) => ({ user: profiles.get(r.userId)!, role: (r.role === 'admin' ? 'admin' : 'member') as Role, joinedAt: r.joinedAt.toISOString() })) };
}

export async function updateCommunity(ctx: AppContext, me: string, communityId: string, patch: { name?: string; description?: string; avatarUrl?: string | null; adminOnlyAddGroups?: boolean }) {
  const { c } = await requireAdmin(ctx, communityId, me);
  if (patch.avatarUrl && !isOwnAvatarUrl(ctx, me, patch.avatarUrl)) throw badRequest('invalid_avatar', 'Upload the photo with PingUp first');
  const description = patch.description !== undefined ? patch.description || null : undefined;
  await ctx.db.update(communities).set({ ...patch, ...(description !== undefined ? { description } : {}) }).where(eq(communities.id, c.id));
  // the announcement group mirrors the community's name, description and photo
  const mirror = { ...(patch.name ? { title: patch.name } : {}), ...(description !== undefined ? { description } : {}), ...(patch.avatarUrl !== undefined ? { avatarUrl: patch.avatarUrl } : {}) };
  if (Object.keys(mirror).length) await ctx.db.update(chats).set(mirror).where(eq(chats.id, c.announcementChatId));
  const ann = c.announcementChatId;
  if (patch.name && patch.name !== c.name) await postSystemMessage(ctx, ann, me, `changed the community name to “${patch.name}”`);
  if (description !== undefined && description !== c.description) await postSystemMessage(ctx, ann, me, description ? 'changed the community description' : 'deleted the community description');
  if (patch.avatarUrl !== undefined && patch.avatarUrl !== c.avatarUrl) {
    void releasePhoto(ctx, c.avatarUrl).catch((e) => logger.warn('old community photo not deleted', { err: (e as Error).message }));
    await postSystemMessage(ctx, ann, me, patch.avatarUrl ? 'changed the community icon' : 'deleted the community icon');
  }
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, ann), 'chat:settings', { chatId: ann });
  await tellCommunity(ctx, c);
  return communityInfo(ctx, me, c.id);
}

/** Link groups I admin (community admins, or anyone when "Who can add groups" is Everyone). */
export async function linkGroups(ctx: AppContext, me: string, communityId: string, chatIds: string[]) {
  const { c, role } = await mine(ctx, communityId, me);
  if (c.adminOnlyAddGroups && role !== 'admin') throw forbidden('admins_only', 'Only community admins can add groups');
  return { linked: await linkChats(ctx, me, c, await linkable(ctx, me, chatIds, c.id)) };
}

/** A new group inside the community, created by me (it may start with just me). */
export async function createCommunityGroup(ctx: AppContext, me: string, communityId: string, input: { title: string; description?: string; memberIds?: string[]; approvalRequired?: boolean }) {
  const { c, role } = await mine(ctx, communityId, me);
  if (c.adminOnlyAddGroups && role !== 'admin') throw forbidden('admins_only', 'Only community admins can add groups');
  if ((await linkedGroupIds(ctx.db, c)).length >= MAX_COMMUNITY_GROUPS) throw conflict('too_many_groups', `A community can have up to ${MAX_COMMUNITY_GROUPS} groups`);
  const { ok } = await addable(ctx, me, input.memberIds ?? []);
  const current = new Set(await activeMemberIds(ctx.db, c.announcementChatId));
  if (current.size + ok.filter((id) => !current.has(id)).length > MAX_GROUP_MEMBERS) throw full();
  const made = await createGroup(ctx, me, { title: input.title, description: input.description, memberIds: input.memberIds ?? [], permissions: { approvalRequired: input.approvalRequired ?? false } }, { alone: true });
  await ctx.db.update(chats).set({ communityId: c.id }).where(eq(chats.id, made.chat.id));
  await addToAnnouncement(ctx, c, me, ok);
  await tellCommunity(ctx, c);
  return { ...made, chat: await getChat(ctx, me, made.chat.id) };
}

/** Community admins, or the group's own admins, take a group out (its members stay in the community). */
export async function unlinkGroup(ctx: AppContext, me: string, communityId: string, chatId: string) {
  const { c, role } = await mine(ctx, communityId, me);
  const [g] = await ctx.db.select().from(chats).where(and(eq(chats.id, chatId), eq(chats.communityId, c.id), ne(chats.id, c.announcementChatId))).limit(1);
  if (!g) throw notFound('Group');
  if (role !== 'admin' && (await activeRole(ctx.db, chatId, me)) !== 'admin') throw forbidden('admins_only', 'Only community admins and this group’s admins can remove it');
  await ctx.db.update(chats).set({ communityId: null }).where(eq(chats.id, chatId));
  await postSystemMessage(ctx, chatId, me, `removed this group from the community “${c.name}”`);
  const groupMembers = await activeMemberIds(ctx.db, chatId);
  ctx.realtime.toUsers(groupMembers, 'chat:settings', { chatId });
  await tellCommunity(ctx, c, groupMembers);
  return { unlinked: true };
}

/** A community member joins an open group, or asks to join one that needs admin approval. */
export async function joinCommunityGroup(ctx: AppContext, me: string, communityId: string, chatId: string) {
  const { c } = await mine(ctx, communityId, me);
  const [g] = await ctx.db.select().from(chats).where(and(eq(chats.id, chatId), eq(chats.communityId, c.id), ne(chats.id, c.announcementChatId))).limit(1);
  if (!g) throw notFound('Group');
  if (await activeRole(ctx.db, chatId, me)) return { chatId, alreadyMember: true, pending: false };
  const current = await activeMemberIds(ctx.db, chatId);
  if (current.length >= MAX_GROUP_MEMBERS) throw conflict('group_full', 'This group is full');
  if (g.approvalRequired) {
    await ctx.db.insert(groupJoinRequests).values({ chatId, userId: me }).onConflictDoNothing();
    const staff = await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), inArray(chatMembers.role, ['admin', 'moderator']), isNull(chatMembers.leftAt)));
    ctx.realtime.toUsers(staff.map((s) => s.id), 'chat:settings', { chatId });
    return { chatId, alreadyMember: false, pending: true };
  }
  const now = new Date();
  await insertMembers(ctx.db, chatId, [me], now);
  await ctx.db.delete(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, chatId), eq(groupJoinRequests.userId, me)));
  await postSystemMessage(ctx, chatId, me, 'joined from the community', now);
  ctx.realtime.toUser(me, 'chat:added', { chatId });
  ctx.realtime.toUsers(current, 'chat:member', { chatId, change: 'added' });
  return { chatId, alreadyMember: false, pending: false };
}

/** Community admins add people (blocks and Groups privacy apply; those who only allow invites get the link). */
export async function addCommunityMembers(ctx: AppContext, me: string, communityId: string, userIds: string[]) {
  const { c } = await requireAdmin(ctx, communityId, me);
  const { ok, skipped, needsInvite } = await addable(ctx, me, userIds);
  const current = new Set(await activeMemberIds(ctx.db, c.announcementChatId));
  return { added: await addToAnnouncement(ctx, c, me, ok), skipped, needsInvite: needsInvite.filter((id) => !current.has(id)) };
}

/** Removes someone from the announcement group and every linked group. */
export async function removeCommunityMember(ctx: AppContext, me: string, communityId: string, userId: string) {
  if (userId === me) throw badRequest('use_exit', 'Use “Exit community” to leave');
  const { c } = await requireAdmin(ctx, communityId, me);
  const role = await activeRole(ctx.db, c.announcementChatId, userId);
  if (!role) throw notFound('Member');
  if (userId === c.createdBy && role === 'admin') throw forbidden('community_owner', 'The community’s creator can’t be removed');
  const name = await nameOf(ctx, [userId]);
  await dropFromCommunity(ctx, c, userId, me, `removed ${name(userId)}`);
  await tellCommunity(ctx, c);
}

export async function leaveCommunity(ctx: AppContext, me: string, communityId: string) {
  const { c } = await mine(ctx, communityId, me);
  await dropFromCommunity(ctx, c, me, me, 'left');
  // nobody left: the community goes, its groups stay as normal groups
  if (!(await activeMemberIds(ctx.db, c.announcementChatId)).length) await deactivate(ctx, c, null);
  else await tellCommunity(ctx, c);
  return { left: true };
}

/** Promote / dismiss community admins (they are the announcement group's admins, so they can post there). */
export async function setCommunityAdmin(ctx: AppContext, me: string, communityId: string, userId: string, admin: boolean) {
  const { c } = await requireAdmin(ctx, communityId, me);
  const ann = c.announcementChatId;
  const role = await activeRole(ctx.db, ann, userId);
  if (!role) throw notFound('Member');
  const next: Role = admin ? 'admin' : 'member';
  if ((role === 'admin') === admin) return { role: next };
  if (!admin) {
    if (userId === c.createdBy && userId !== me) throw forbidden('community_owner', 'The community’s creator can’t be dismissed');
    const admins = await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, ann), eq(chatMembers.role, 'admin'), isNull(chatMembers.leftAt)));
    if (admins.length <= 1) throw conflict('last_admin', 'A community needs at least one admin');
  }
  await ctx.db.update(chatMembers).set({ role: next }).where(and(eq(chatMembers.chatId, ann), eq(chatMembers.userId, userId)));
  // phones re-check who may post in the announcement group from this
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, ann), 'chat:member', { chatId: ann, userId, role: next });
  await tellCommunity(ctx, c);
  return { role: next };
}

export async function rotateCommunityInvite(ctx: AppContext, me: string, communityId: string) {
  const { c } = await requireAdmin(ctx, communityId, me);
  const inviteCode = randomCode(12);
  await ctx.db.update(communities).set({ inviteCode }).where(eq(communities.id, c.id));
  return { inviteCode };
}

/** What a community link shows before joining: name, icon, size — never the members or the groups. */
export async function communityInvitePreview(ctx: AppContext, me: string, code: string) {
  const [c] = await ctx.db.select().from(communities).where(eq(communities.inviteCode, code)).limit(1);
  if (!c) throw notFound('Invite link');
  const members = await activeMemberIds(ctx.db, c.announcementChatId);
  const member = members.includes(me);
  return {
    communityId: member ? c.id : null, name: c.name, description: c.description, avatarUrl: c.avatarUrl,
    memberCount: members.length, groupCount: (await linkedGroupIds(ctx.db, c)).length, alreadyMember: member,
  };
}

/** Joining a community adds me to its announcement group only. */
export async function joinCommunityByInvite(ctx: AppContext, me: string, code: string) {
  const [c] = await ctx.db.select().from(communities).where(eq(communities.inviteCode, code)).limit(1);
  if (!c) throw notFound('Invite link');
  if (await activeRole(ctx.db, c.announcementChatId, me)) return { communityId: c.id, announcementChatId: c.announcementChatId, alreadyMember: true };
  await addToAnnouncement(ctx, c, me, [me]);
  return { communityId: c.id, announcementChatId: c.announcementChatId, alreadyMember: false };
}

/** The creator deactivates (any admin once the creator is no longer one). */
export async function deactivateCommunity(ctx: AppContext, me: string, communityId: string) {
  const { c } = await requireAdmin(ctx, communityId, me);
  if (c.createdBy && c.createdBy !== me && (await activeRole(ctx.db, c.announcementChatId, c.createdBy)) === 'admin') {
    throw forbidden('community_owner', 'Only the community’s creator can deactivate it');
  }
  await deactivate(ctx, c, me);
  return { deactivated: true };
}

/** Groups are unlinked (they stay as normal groups); the announcement group and the community are deleted. */
async function deactivate(ctx: AppContext, c: Community, actor: string | null) {
  const linked = await linkedGroupIds(ctx.db, c);
  const members = await activeMemberIds(ctx.db, c.announcementChatId);
  if (actor) for (const id of linked) await postSystemMessage(ctx, id, actor, `deactivated the community “${c.name}”`);
  // the community row cascades with its announcement group; linked groups' community_id goes null
  await ctx.db.delete(chats).where(eq(chats.id, c.announcementChatId));
  void releasePhoto(ctx, c.avatarUrl).catch((e) => logger.warn('community photo not deleted', { err: (e as Error).message }));
  ctx.realtime.toUsers(members, 'chat:deleted', { chatId: c.announcementChatId });
  ctx.realtime.toUsers(members, 'community:deleted', { communityId: c.id });
  for (const id of linked) ctx.realtime.toUsers(await activeMemberIds(ctx.db, id), 'chat:settings', { chatId: id });
}

/** Account deletion: leave every community first (admin hand-over like groups). */
export async function leaveAllCommunities(ctx: AppContext, userId: string) {
  const rows = await ctx.db
    .select({ id: communities.id })
    .from(communities)
    .innerJoin(chatMembers, and(eq(chatMembers.chatId, communities.announcementChatId), eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)));
  for (const r of rows) await leaveCommunity(ctx, userId, r.id).catch((e) => logger.warn('account delete: community exit failed', { communityId: r.id, err: (e as Error).message }));
  return rows.length;
}
