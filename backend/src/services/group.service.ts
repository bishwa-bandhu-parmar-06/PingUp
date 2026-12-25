import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { chatMembers, chats, groupJoinRequests, users } from '../db/schema.js';
import { randomCode } from '../utils/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { activeMemberIds, activeMembership, DISAPPEARING_OPTIONS, getChat, membership } from './chat.service.js';
import { releasePhoto } from './media.service.js';
import { postSystemMessage } from './message.service.js';
import { blockedBetween, canAddToGroup, isOwnAvatarUrl, publicProfiles } from './user.service.js';
import { checkCommunityRoom, communityOf, followIntoCommunity, refuseAnnouncement } from './community.service.js';

export const MAX_GROUP_MEMBERS = 256;

export const joinNames = (n: string[]) => (n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

export const nameOf = async (ctx: AppContext, ids: string[]) => {
  const rows = ids.length ? await ctx.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : [];
  const map = new Map(rows.map((r) => [r.id, r.name]));
  return (id: string) => map.get(id) ?? 'Someone';
};

async function requireAdmin(ctx: AppContext, chatId: string, me: string) {
  const m = await activeMembership(ctx.db, chatId, me);
  if (m.chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  if (m.member.role !== 'admin') throw forbidden('admins_only', 'Only group admins can do that');
  return m;
}

/** Admins and moderators: remove members, answer join requests, delete messages for everyone. */
export const isStaff = (role: string | null | undefined) => role === 'admin' || role === 'moderator';
async function requireStaff(ctx: AppContext, chatId: string, me: string) {
  const m = await activeMembership(ctx.db, chatId, me);
  if (m.chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  if (!isStaff(m.member.role)) throw forbidden('admins_only', 'Only group admins and moderators can do that');
  return m;
}
export type GroupRole = 'member' | 'admin' | 'moderator';

/** Who the actor may add. People with a block either way are skipped; people whose Settings › Privacy › Groups
 *  doesn't allow the actor come back as `needsInvite` (the app offers to send them the invite link). */
export async function addable(ctx: AppContext, me: string, ids: string[]) {
  const unique = [...new Set(ids)].filter((id) => id !== me);
  const existing = unique.length ? await ctx.db.select({ id: users.id, privacyGroups: users.privacyGroups }).from(users).where(inArray(users.id, unique)) : [];
  const blocked = await blockedBetween(ctx.db, me, existing.map((e) => e.id));
  const reachable = existing.filter((e) => !blocked.has(e.id));
  const allowed = await canAddToGroup(ctx.db, me, reachable);
  const ok = reachable.map((e) => e.id).filter((id) => allowed.has(id));
  const needsInvite = reachable.map((e) => e.id).filter((id) => !allowed.has(id));
  return { ok, needsInvite, skipped: unique.filter((id) => !ok.includes(id) && !needsInvite.includes(id)) };
}

/** "Bikash & Sweety" / "Bikash, Sweety & Priya" / "Bikash, Sweety, Priya & 4 others" — an unnamed group's title */
export function autoGroupTitle(names: string[]): string {
  const first = names.map((n) => n.trim().split(/\s+/)[0] || n).filter(Boolean);
  if (!first.length) return 'Group';
  const shown = first.slice(0, 3);
  const rest = first.length - shown.length;
  const text = rest > 0 ? `${shown.join(', ')} & ${rest} other${rest === 1 ? '' : 's'}` : shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} & ${shown[shown.length - 1]}`;
  return text.length > 50 ? `${text.slice(0, 49)}…` : text;
}

export interface GroupPermissions { adminOnlyAdd?: boolean; adminOnlyInvite?: boolean; approvalRequired?: boolean; adminOnlyMessages?: boolean; adminOnlyEdit?: boolean; slowModeSeconds?: number }

export async function createGroup(
  ctx: AppContext,
  me: string,
  input: { title?: string; description?: string; avatarUrl?: string; memberIds: string[]; disappearingSeconds?: number; permissions?: GroupPermissions },
  // alone: a community group may start with just its creator
  opts: { alone?: boolean } = {},
) {
  if (input.avatarUrl && !isOwnAvatarUrl(ctx, me, input.avatarUrl)) throw badRequest('invalid_avatar', 'Upload the photo with PingUp first');
  if (input.disappearingSeconds !== undefined && !(DISAPPEARING_OPTIONS as readonly number[]).includes(input.disappearingSeconds)) throw badRequest('invalid_timer', 'Choose off, 24 hours, 7 days or 90 days');
  const { ok, skipped, needsInvite } = await addable(ctx, me, input.memberIds);
  // everyone picked only allows invites: the group still starts (with just me) so I can invite them
  if (!opts.alone && !ok.length && !needsInvite.length) throw badRequest('no_members', 'Add at least one person you can message');
  if (ok.length + 1 > MAX_GROUP_MEMBERS) throw badRequest('too_many_members', `Groups can have up to ${MAX_GROUP_MEMBERS} members`);
  const [{ timer }] = await ctx.db.select({ timer: users.defaultDisappearingSeconds }).from(users).where(eq(users.id, me));
  const name = await nameOf(ctx, ok);
  const named = !!input.title?.trim();
  const title = named ? input.title!.trim() : autoGroupTitle(ok.map(name));
  const p = input.permissions ?? {};
  const now = new Date();
  const chatId = await ctx.db.transaction(async (tx) => {
    const [chat] = await tx
      .insert(chats)
      .values({
        type: 'group', title, named, description: input.description || null, avatarUrl: input.avatarUrl ?? null, createdBy: me, inviteCode: randomCode(12),
        disappearingSeconds: input.disappearingSeconds ?? timer, createdAt: now,
        // WhatsApp defaults: everyone can add / send / edit, only admins share the invite, no approval
        adminOnlyAdd: p.adminOnlyAdd ?? false, adminOnlyInvite: p.adminOnlyInvite ?? true, approvalRequired: p.approvalRequired ?? false,
        adminOnlyMessages: p.adminOnlyMessages ?? false, adminOnlyEdit: p.adminOnlyEdit ?? false, slowModeSeconds: p.slowModeSeconds ?? 0,
      })
      .returning({ id: chats.id });
    await tx.insert(chatMembers).values([
      { chatId: chat.id, userId: me, role: 'admin' as const, joinedAt: now },
      ...ok.map((userId) => ({ chatId: chat.id, userId, joinedAt: now })),
    ]);
    return chat.id;
  });
  await postSystemMessage(ctx, chatId, me, named ? `created group “${title}”` : 'created this group', now);
  if (ok.length) await postSystemMessage(ctx, chatId, me, `added ${joinNames(ok.map(name))}`, new Date(now.getTime() + 1));
  const dto = await getChat(ctx, me, chatId);
  ctx.realtime.toUsers(ok, 'chat:added', { chatId });
  return { chat: dto, skipped, needsInvite };
}

export async function groupInfo(ctx: AppContext, me: string, chatId: string) {
  const { chat, member } = await membership(ctx.db, chatId, me);
  if (chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  // someone who left or was removed keeps the chat (its name and icon), not who is in it now or its description
  const left = !!member.leftAt;
  const rows = left ? [] : await ctx.db
    .select({ userId: chatMembers.userId, role: chatMembers.role, joinedAt: chatMembers.joinedAt, tag: chatMembers.memberTag })
    .from(chatMembers)
    .where(and(eq(chatMembers.chatId, chatId), isNull(chatMembers.leftAt)))
    .orderBy(asc(chatMembers.joinedAt));
  const isAdmin = member.role === 'admin' && !left;
  const of = left ? null : await communityOf(ctx.db, chat);
  const requests = isStaff(member.role) && !left
    ? await ctx.db.select({ userId: groupJoinRequests.userId, createdAt: groupJoinRequests.createdAt }).from(groupJoinRequests).where(eq(groupJoinRequests.chatId, chatId)).orderBy(asc(groupJoinRequests.createdAt))
    : [];
  const profiles = await publicProfiles(ctx, me, [...rows.map((r) => r.userId), ...requests.map((r) => r.userId)]);
  return {
    id: chat.id,
    title: chat.title,
    description: left ? null : chat.description,
    avatarUrl: chat.avatarUrl,
    createdBy: chat.createdBy,
    createdAt: chat.createdAt.toISOString(),
    adminOnlyMessages: chat.adminOnlyMessages,
    adminOnlyEdit: chat.adminOnlyEdit,
    adminOnlyAdd: chat.adminOnlyAdd,
    adminOnlyInvite: chat.adminOnlyInvite,
    approvalRequired: chat.approvalRequired,
    slowModeSeconds: chat.slowModeSeconds,
    // the app names an unnamed group after its members, which someone who left doesn't get
    named: chat.named || left,
    disappearingSeconds: chat.disappearingSeconds,
    // "Share group invite": admins always; members too when it's set to Everyone
    inviteCode: !left && (isAdmin || !chat.adminOnlyInvite) ? chat.inviteCode : null,
    // "Require admin approval": waiting people (admins and moderators only)
    requests: requests.map((r) => ({ user: profiles.get(r.userId)!, createdAt: r.createdAt.toISOString() })),
    myRole: member.role,
    left,
    members: rows.map((r) => ({ user: profiles.get(r.userId)!, role: r.role, joinedAt: r.joinedAt.toISOString(), tag: r.tag })),
    // "Part of <community>" (announcement: this is its announcement group)
    community: of ? { id: of.community.id, name: of.community.name, announcement: of.announcement } : null,
  };
}

const slowLabel = (s: number) => (s < 60 ? `${s} seconds` : s < 3600 ? `${s / 60} minute${s === 60 ? '' : 's'}` : '1 hour');

export async function updateGroup(
  ctx: AppContext,
  me: string,
  chatId: string,
  patch: { title?: string; description?: string; avatarUrl?: string | null } & GroupPermissions,
) {
  const { chat, member } = await activeMembership(ctx.db, chatId, me);
  if (chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  await refuseAnnouncement(ctx.db, chat);
  const isAdmin = member.role === 'admin';
  const SETTINGS = ['adminOnlyMessages', 'adminOnlyEdit', 'adminOnlyAdd', 'adminOnlyInvite', 'approvalRequired'] as const;
  const touchesSettings = SETTINGS.some((k) => patch[k] !== undefined) || patch.slowModeSeconds !== undefined;
  const touchesInfo = patch.title !== undefined || patch.description !== undefined || patch.avatarUrl !== undefined;
  if (touchesSettings && !isAdmin) throw forbidden('admins_only', 'Only group admins can change group settings');
  if (touchesInfo && chat.adminOnlyEdit && !isAdmin) throw forbidden('admins_only', 'Only admins can edit the group info');
  // a group icon must be a photo I uploaded with PingUp (no outside / tracking URLs, nobody else's files)
  if (patch.avatarUrl && !isOwnAvatarUrl(ctx, me, patch.avatarUrl)) throw badRequest('invalid_avatar', 'Upload the photo with PingUp first');
  const set = { ...patch, ...(patch.title ? { named: true } : {}), ...(patch.description !== undefined ? { description: patch.description || null } : {}) };
  await ctx.db.update(chats).set(set).where(eq(chats.id, chatId));
  if (patch.title && (patch.title !== chat.title || !chat.named)) await postSystemMessage(ctx, chatId, me, `changed the group name to “${patch.title}”`);
  if (patch.description !== undefined && (patch.description || null) !== chat.description) {
    await postSystemMessage(ctx, chatId, me, patch.description ? 'changed the group description' : 'deleted the group description');
  }
  if (patch.avatarUrl !== undefined && patch.avatarUrl !== chat.avatarUrl) {
    void releasePhoto(ctx, chat.avatarUrl).catch((e) => logger.warn('old group photo not deleted', { err: (e as Error).message }));
    await postSystemMessage(ctx, chatId, me, patch.avatarUrl ? 'changed this group’s icon' : 'deleted this group’s icon');
  }
  // one line per changed permission, worded like WhatsApp
  const said: Record<(typeof SETTINGS)[number], [string, string]> = {
    adminOnlyMessages: ['changed this group’s settings to allow only admins to send messages to this group', 'changed this group’s settings to allow all members to send messages to this group'],
    adminOnlyEdit: ['changed this group’s settings to allow only admins to edit this group’s settings', 'changed this group’s settings to allow all members to edit this group’s settings'],
    adminOnlyAdd: ['changed this group’s settings to allow only admins to add others to this group', 'changed this group’s settings to allow all members to add others to this group'],
    adminOnlyInvite: ['changed this group’s settings to allow only admins to share the invite link', 'changed this group’s settings to allow all members to share the invite link'],
    approvalRequired: ['turned on admin approval to join this group', 'turned off admin approval to join this group'],
  };
  for (const k of SETTINGS) {
    if (patch[k] !== undefined && patch[k] !== chat[k]) await postSystemMessage(ctx, chatId, me, said[k][patch[k] ? 0 : 1]);
  }
  if (patch.slowModeSeconds !== undefined && patch.slowModeSeconds !== chat.slowModeSeconds) {
    await postSystemMessage(ctx, chatId, me, patch.slowModeSeconds ? `turned on slow mode. Members can send one message every ${slowLabel(patch.slowModeSeconds)}.` : 'turned off slow mode.');
  }
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:settings', { chatId, ...patch });
  return groupInfo(ctx, me, chatId);
}

export async function addMembers(ctx: AppContext, me: string, chatId: string, userIds: string[]) {
  const { chat: g, member: mine } = await activeMembership(ctx.db, chatId, me);
  if (g.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  await refuseAnnouncement(ctx.db, g);
  if (g.adminOnlyAdd && mine.role !== 'admin') throw forbidden('admins_only', 'Only admins can add members to this group');
  const { ok, skipped, needsInvite } = await addable(ctx, me, userIds);
  const current = new Set(await activeMemberIds(ctx.db, chatId));
  const toAdd = ok.filter((id) => !current.has(id));
  if (current.size + toAdd.length > MAX_GROUP_MEMBERS) throw badRequest('too_many_members', `Groups can have up to ${MAX_GROUP_MEMBERS} members`);
  await checkCommunityRoom(ctx.db, g, toAdd);
  if (toAdd.length) {
    const now = new Date();
    await ctx.db
      .insert(chatMembers)
      .values(toAdd.map((userId) => ({ chatId, userId, joinedAt: now })))
      // re-adding someone who left: fresh membership (they don't get the history in between)
      .onConflictDoUpdate({
        target: [chatMembers.chatId, chatMembers.userId],
        set: { leftAt: null, role: 'member', joinedAt: now, deletedAt: null, clearedAt: null, archived: false, pinnedAt: null },
      });
    await ctx.db.delete(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, chatId), inArray(groupJoinRequests.userId, toAdd)));
    const name = await nameOf(ctx, [me, ...toAdd]);
    await postSystemMessage(ctx, chatId, me, `added ${joinNames(toAdd.map(name))}`);
    ctx.realtime.toUsers(toAdd, 'chat:added', { chatId });
    // E2EE: existing members hand their group (sender) keys to the new members
    ctx.realtime.toUsers([...current], 'chat:member', { chatId, change: 'added' });
    await followIntoCommunity(ctx, g, toAdd, me);
  }
  return { added: toAdd, skipped, needsInvite: needsInvite.filter((id) => !current.has(id)) };
}

export async function removeMember(ctx: AppContext, me: string, chatId: string, userId: string) {
  if (userId === me) throw badRequest('use_exit', 'Use “Exit group” to leave');
  const { chat, member: mine } = await requireStaff(ctx, chatId, me);
  await refuseAnnouncement(ctx.db, chat);
  const [target] = await ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)));
  if (!target) throw notFound('Member');
  // moderators remove ordinary members only, never admins or other moderators
  if (mine.role !== 'admin' && target.role !== 'member') throw forbidden('admins_only', 'Only admins can remove admins and moderators');
  const now = new Date();
  const name = await nameOf(ctx, [userId]);
  await postSystemMessage(ctx, chatId, me, `removed ${name(userId)}`, now);
  await ctx.db.update(chatMembers).set({ leftAt: now, role: 'member', pinnedAt: null }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
  ctx.realtime.toUser(userId, 'chat:removed', { chatId });
  // E2EE: everyone left rotates their group key so the removed member can't read what comes next
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:member', { chatId, change: 'removed' });
}

export async function setAdmin(ctx: AppContext, me: string, chatId: string, userId: string, admin: boolean) {
  // "Dismiss as admin" of someone who isn't one leaves a moderator a moderator
  const [target] = await ctx.db.select({ role: chatMembers.role }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
  return setRole(ctx, me, chatId, userId, admin ? 'admin' : target?.role === 'moderator' ? 'moderator' : 'member');
}

/** Admins only: make someone an admin, a moderator or an ordinary member. */
export async function setRole(ctx: AppContext, me: string, chatId: string, userId: string, role: GroupRole) {
  await refuseAnnouncement(ctx.db, (await requireAdmin(ctx, chatId, me)).chat);
  const [target] = await ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)));
  if (!target) throw notFound('Member');
  if (target.role === role) return { role };
  if (target.role === 'admin') {
    const admins = await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.role, 'admin'), isNull(chatMembers.leftAt)));
    if (admins.length <= 1 && admins[0]?.id === userId) throw conflict('last_admin', 'A group needs at least one admin');
  }
  await ctx.db.update(chatMembers).set({ role }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
  if (role === 'moderator' || target.role === 'moderator') {
    const name = await nameOf(ctx, [userId]);
    await postSystemMessage(ctx, chatId, me, role === 'moderator' ? `made ${name(userId)} a moderator` : `dismissed ${name(userId)} as moderator`);
  }
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:member', { chatId, userId, role });
  return { role };
}

export async function rotateInvite(ctx: AppContext, me: string, chatId: string) {
  await refuseAnnouncement(ctx.db, (await requireAdmin(ctx, chatId, me)).chat);
  const inviteCode = randomCode(12);
  await ctx.db.update(chats).set({ inviteCode }).where(eq(chats.id, chatId));
  return { inviteCode };
}

export async function joinByInvite(ctx: AppContext, me: string, code: string) {
  const [chat] = await ctx.db.select().from(chats).where(and(eq(chats.inviteCode, code), eq(chats.type, 'group'))).limit(1);
  if (!chat) throw notFound('Invite link');
  const [mine] = await ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, chat.id), eq(chatMembers.userId, me)));
  if (mine && !mine.leftAt) return { chatId: chat.id, alreadyMember: true };
  const count = (await activeMemberIds(ctx.db, chat.id)).length;
  if (count >= MAX_GROUP_MEMBERS) throw conflict('group_full', 'This group is full');
  if (chat.approvalRequired) {
    // wait for an admin; admins see the request in Group info › Pending requests
    await ctx.db.insert(groupJoinRequests).values({ chatId: chat.id, userId: me }).onConflictDoNothing();
    const admins = await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chat.id), inArray(chatMembers.role, ['admin', 'moderator']), isNull(chatMembers.leftAt)));
    ctx.realtime.toUsers(admins.map((a) => a.id), 'chat:settings', { chatId: chat.id });
    return { chatId: chat.id, alreadyMember: false, pending: true };
  }
  await checkCommunityRoom(ctx.db, chat, [me]);
  const now = new Date();
  await ctx.db
    .insert(chatMembers)
    .values({ chatId: chat.id, userId: me, joinedAt: now })
    .onConflictDoUpdate({ target: [chatMembers.chatId, chatMembers.userId], set: { leftAt: null, role: 'member', joinedAt: now, deletedAt: null, clearedAt: null } });
  // asked before approval was turned off: nothing is left to approve
  await ctx.db.delete(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, chat.id), eq(groupJoinRequests.userId, me)));
  await postSystemMessage(ctx, chat.id, me, 'joined using this group’s invite link');
  ctx.realtime.toUsers((await activeMemberIds(ctx.db, chat.id)).filter((id) => id !== me), 'chat:member', { chatId: chat.id, change: 'added' });
  await followIntoCommunity(ctx, chat, [me], me);
  return { chatId: chat.id, alreadyMember: false };
}

/** Exit: if the last admin leaves, the longest-standing member becomes admin (WhatsApp rule). */
export async function exitGroup(ctx: AppContext, me: string, chatId: string) {
  const { chat, member } = await activeMembership(ctx.db, chatId, me);
  if (chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  // leaving the announcement group means leaving the community
  if ((await communityOf(ctx.db, chat))?.announcement) throw badRequest('use_exit_community', 'Exit the community to leave its announcements');
  const now = new Date();
  await postSystemMessage(ctx, chatId, me, 'left', now);
  await ctx.db.transaction(async (tx) => {
    await tx.update(chatMembers).set({ leftAt: now, pinnedAt: null, role: 'member' }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me)));
    if (member.role === 'admin') {
      const [stillAdmin] = await tx.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.role, 'admin'), isNull(chatMembers.leftAt))).limit(1);
      if (!stillAdmin) {
        const [next] = await tx
          .select({ id: chatMembers.userId })
          .from(chatMembers)
          .where(and(eq(chatMembers.chatId, chatId), isNull(chatMembers.leftAt), ne(chatMembers.userId, me)))
          .orderBy(asc(chatMembers.joinedAt))
          .limit(1);
        if (next) await tx.update(chatMembers).set({ role: 'admin' }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, next.id)));
      }
    }
  });
  ctx.realtime.toUser(me, 'chat:left', { chatId });
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:member', { chatId, change: 'left' });
  return getChat(ctx, me, chatId);
}

/** An admin or moderator approves or declines someone waiting to join ("Require admin approval"). */
export async function answerJoinRequest(ctx: AppContext, me: string, chatId: string, userId: string, approve: boolean) {
  const { chat } = await requireStaff(ctx, chatId, me);
  const [req] = await ctx.db.select().from(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, chatId), eq(groupJoinRequests.userId, userId)));
  if (!req) throw notFound('Request');
  const current = approve ? await activeMemberIds(ctx.db, chatId) : [];
  const already = current.includes(userId);
  // a full group keeps the request, so it can be approved once there is room
  if (approve && !already && current.length >= MAX_GROUP_MEMBERS) throw conflict('group_full', 'This group is full');
  if (approve && !already) await checkCommunityRoom(ctx.db, chat, [userId]);
  await ctx.db.delete(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, chatId), eq(groupJoinRequests.userId, userId)));
  if (!approve) return { approved: false };
  if (already) return { approved: true };
  const now = new Date();
  await ctx.db
    .insert(chatMembers)
    .values({ chatId, userId, joinedAt: now })
    .onConflictDoUpdate({ target: [chatMembers.chatId, chatMembers.userId], set: { leftAt: null, role: 'member', joinedAt: now, deletedAt: null, clearedAt: null, archived: false, pinnedAt: null } });
  const name = await nameOf(ctx, [userId]);
  await postSystemMessage(ctx, chatId, me, `approved ${name(userId)} to join`);
  ctx.realtime.toUser(userId, 'chat:added', { chatId });
  ctx.realtime.toUsers(current, 'chat:member', { chatId, change: 'added' });
  await followIntoCommunity(ctx, chat, [userId], userId);
  return { approved: true };
}

/** Member label (e.g. "Teacher"; '' removes it). Admins label anyone; members label themselves unless only admins
 *  may edit the group's info. */
export async function setMemberTag(ctx: AppContext, me: string, chatId: string, tag: string, userId: string = me) {
  const { chat, member } = await activeMembership(ctx.db, chatId, me);
  if (chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  if (member.role !== 'admin' && (userId !== me || chat.adminOnlyEdit)) {
    throw forbidden('admins_only', userId === me ? 'Only admins can set labels in this group' : 'Only admins can label other members');
  }
  const [row] = await ctx.db.update(chatMembers).set({ memberTag: tag || null })
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)))
    .returning({ userId: chatMembers.userId });
  if (!row) throw notFound('Member');
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:settings', { chatId });
  return { tag: tag || null };
}

/** What a scanned group QR / invite shows before joining: name, icon, size — never the members. */
export async function invitePreview(ctx: AppContext, me: string, code: string) {
  const [chat] = await ctx.db.select().from(chats).where(and(eq(chats.inviteCode, code), eq(chats.type, 'group'))).limit(1);
  if (!chat) throw notFound('Invite link');
  const members = await activeMemberIds(ctx.db, chat.id);
  const [pending] = await ctx.db.select().from(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, chat.id), eq(groupJoinRequests.userId, me)));
  return {
    chatId: members.includes(me) ? chat.id : null,
    title: chat.title,
    description: chat.description,
    avatarUrl: chat.avatarUrl,
    memberCount: members.length,
    approvalRequired: chat.approvalRequired,
    alreadyMember: members.includes(me),
    requested: !!pending,
  };
}
