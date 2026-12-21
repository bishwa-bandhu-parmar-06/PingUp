import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { chatMembers, chats, groupJoinRequests, users } from '../db/schema.js';
import { randomCode } from '../utils/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { activeMemberIds, activeMembership, DISAPPEARING_OPTIONS, getChat, membership } from './chat.service.js';
import { postSystemMessage } from './message.service.js';
import { blockedBetween, canAddToGroup, isOwnAvatarUrl, publicProfiles } from './user.service.js';

export const MAX_GROUP_MEMBERS = 256;

const joinNames = (n: string[]) => (n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

const nameOf = async (ctx: AppContext, ids: string[]) => {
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

/**
 * Who the actor may add. People with a block either way are skipped; people whose Settings › Privacy ›
 * Groups doesn't allow the actor come back as `needsInvite` (the app offers to send them the invite link).
 */
async function addable(ctx: AppContext, me: string, ids: string[]) {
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

export interface GroupPermissions { adminOnlyAdd?: boolean; adminOnlyInvite?: boolean; approvalRequired?: boolean; adminOnlyMessages?: boolean; adminOnlyEdit?: boolean }

export async function createGroup(
  ctx: AppContext,
  me: string,
  input: { title?: string; description?: string; avatarUrl?: string; memberIds: string[]; disappearingSeconds?: number; permissions?: GroupPermissions },
) {
  if (input.avatarUrl && !isOwnAvatarUrl(ctx, me, input.avatarUrl)) throw badRequest('invalid_avatar', 'Upload the photo with PingUp first');
  if (input.disappearingSeconds !== undefined && !(DISAPPEARING_OPTIONS as readonly number[]).includes(input.disappearingSeconds)) throw badRequest('invalid_timer', 'Choose off, 24 hours, 7 days or 90 days');
  const { ok, skipped, needsInvite } = await addable(ctx, me, input.memberIds);
  // everyone picked only allows invites: the group still starts (with just me) so I can invite them
  if (!ok.length && !needsInvite.length) throw badRequest('no_members', 'Add at least one person you can message');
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
        adminOnlyMessages: p.adminOnlyMessages ?? false, adminOnlyEdit: p.adminOnlyEdit ?? false,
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
  const rows = await ctx.db
    .select({ userId: chatMembers.userId, role: chatMembers.role, joinedAt: chatMembers.joinedAt, tag: chatMembers.memberTag })
    .from(chatMembers)
    .where(and(eq(chatMembers.chatId, chatId), isNull(chatMembers.leftAt)))
    .orderBy(asc(chatMembers.joinedAt));
  const isAdmin = member.role === 'admin' && !member.leftAt;
  const requests = isAdmin
    ? await ctx.db.select({ userId: groupJoinRequests.userId, createdAt: groupJoinRequests.createdAt }).from(groupJoinRequests).where(eq(groupJoinRequests.chatId, chatId)).orderBy(asc(groupJoinRequests.createdAt))
    : [];
  const profiles = await publicProfiles(ctx, me, [...rows.map((r) => r.userId), ...requests.map((r) => r.userId)]);
  return {
    id: chat.id,
    title: chat.title,
    description: chat.description,
    avatarUrl: chat.avatarUrl,
    createdBy: chat.createdBy,
    createdAt: chat.createdAt.toISOString(),
    adminOnlyMessages: chat.adminOnlyMessages,
    adminOnlyEdit: chat.adminOnlyEdit,
    adminOnlyAdd: chat.adminOnlyAdd,
    adminOnlyInvite: chat.adminOnlyInvite,
    approvalRequired: chat.approvalRequired,
    named: chat.named,
    disappearingSeconds: chat.disappearingSeconds,
    // "Share group invite": admins always; members too when it's set to Everyone
    inviteCode: !member.leftAt && (isAdmin || !chat.adminOnlyInvite) ? chat.inviteCode : null,
    // "Require admin approval": waiting people (admins only)
    requests: requests.map((r) => ({ user: profiles.get(r.userId)!, createdAt: r.createdAt.toISOString() })),
    myRole: member.role,
    left: !!member.leftAt,
    members: rows.map((r) => ({ user: profiles.get(r.userId)!, role: r.role, joinedAt: r.joinedAt.toISOString(), tag: r.tag })),
  };
}

export async function updateGroup(
  ctx: AppContext,
  me: string,
  chatId: string,
  patch: { title?: string; description?: string; avatarUrl?: string | null } & GroupPermissions,
) {
  const { chat, member } = await activeMembership(ctx.db, chatId, me);
  if (chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  const isAdmin = member.role === 'admin';
  const SETTINGS = ['adminOnlyMessages', 'adminOnlyEdit', 'adminOnlyAdd', 'adminOnlyInvite', 'approvalRequired'] as const;
  const touchesSettings = SETTINGS.some((k) => patch[k] !== undefined);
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
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:settings', { chatId, ...patch });
  return groupInfo(ctx, me, chatId);
}

export async function addMembers(ctx: AppContext, me: string, chatId: string, userIds: string[]) {
  const { chat: g, member: mine } = await activeMembership(ctx.db, chatId, me);
  if (g.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  if (g.adminOnlyAdd && mine.role !== 'admin') throw forbidden('admins_only', 'Only admins can add members to this group');
  const { ok, skipped, needsInvite } = await addable(ctx, me, userIds);
  const current = new Set(await activeMemberIds(ctx.db, chatId));
  const toAdd = ok.filter((id) => !current.has(id));
  if (current.size + toAdd.length > MAX_GROUP_MEMBERS) throw badRequest('too_many_members', `Groups can have up to ${MAX_GROUP_MEMBERS} members`);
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
  }
  return { added: toAdd, skipped, needsInvite: needsInvite.filter((id) => !current.has(id)) };
}

export async function removeMember(ctx: AppContext, me: string, chatId: string, userId: string) {
  if (userId === me) throw badRequest('use_exit', 'Use “Exit group” to leave');
  await requireAdmin(ctx, chatId, me);
  const [target] = await ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)));
  if (!target) throw notFound('Member');
  const now = new Date();
  const name = await nameOf(ctx, [userId]);
  await postSystemMessage(ctx, chatId, me, `removed ${name(userId)}`, now);
  await ctx.db.update(chatMembers).set({ leftAt: now, role: 'member', pinnedAt: null }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
  ctx.realtime.toUser(userId, 'chat:removed', { chatId });
  // E2EE: everyone left rotates their group key so the removed member can't read what comes next
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:member', { chatId, change: 'removed' });
}

export async function setAdmin(ctx: AppContext, me: string, chatId: string, userId: string, admin: boolean) {
  await requireAdmin(ctx, chatId, me);
  const [target] = await ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)));
  if (!target) throw notFound('Member');
  if (!admin) {
    const admins = await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.role, 'admin'), isNull(chatMembers.leftAt)));
    if (admins.length <= 1 && admins[0]?.id === userId) throw conflict('last_admin', 'A group needs at least one admin');
  }
  await ctx.db.update(chatMembers).set({ role: admin ? 'admin' : 'member' }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)));
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:member', { chatId, userId, role: admin ? 'admin' : 'member' });
}

export async function rotateInvite(ctx: AppContext, me: string, chatId: string) {
  await requireAdmin(ctx, chatId, me);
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
    const admins = await ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chat.id), eq(chatMembers.role, 'admin'), isNull(chatMembers.leftAt)));
    ctx.realtime.toUsers(admins.map((a) => a.id), 'chat:settings', { chatId: chat.id });
    return { chatId: chat.id, alreadyMember: false, pending: true };
  }
  const now = new Date();
  await ctx.db
    .insert(chatMembers)
    .values({ chatId: chat.id, userId: me, joinedAt: now })
    .onConflictDoUpdate({ target: [chatMembers.chatId, chatMembers.userId], set: { leftAt: null, role: 'member', joinedAt: now, deletedAt: null, clearedAt: null } });
  await postSystemMessage(ctx, chat.id, me, 'joined using this group’s invite link');
  ctx.realtime.toUsers((await activeMemberIds(ctx.db, chat.id)).filter((id) => id !== me), 'chat:member', { chatId: chat.id, change: 'added' });
  return { chatId: chat.id, alreadyMember: false };
}

/** Exit: if the last admin leaves, the longest-standing member becomes admin (WhatsApp rule). */
export async function exitGroup(ctx: AppContext, me: string, chatId: string) {
  const { chat, member } = await activeMembership(ctx.db, chatId, me);
  if (chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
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

export const groupSql = { sql };

/** Admin approves or declines someone waiting to join ("Require admin approval"). */
export async function answerJoinRequest(ctx: AppContext, me: string, chatId: string, userId: string, approve: boolean) {
  await requireAdmin(ctx, chatId, me);
  const [req] = await ctx.db.select().from(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, chatId), eq(groupJoinRequests.userId, userId)));
  if (!req) throw notFound('Request');
  await ctx.db.delete(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, chatId), eq(groupJoinRequests.userId, userId)));
  if (!approve) return { approved: false };
  const current = await activeMemberIds(ctx.db, chatId);
  if (current.length >= MAX_GROUP_MEMBERS) throw conflict('group_full', 'This group is full');
  if (current.includes(userId)) return { approved: true };
  const now = new Date();
  await ctx.db
    .insert(chatMembers)
    .values({ chatId, userId, joinedAt: now })
    .onConflictDoUpdate({ target: [chatMembers.chatId, chatMembers.userId], set: { leftAt: null, role: 'member', joinedAt: now, deletedAt: null, clearedAt: null, archived: false, pinnedAt: null } });
  const name = await nameOf(ctx, [userId]);
  await postSystemMessage(ctx, chatId, me, `approved ${name(userId)} to join`);
  ctx.realtime.toUser(userId, 'chat:added', { chatId });
  ctx.realtime.toUsers(current, 'chat:member', { chatId, change: 'added' });
  return { approved: true };
}

/** "Add member tag": a short label I set for myself in this group ('' removes it). */
export async function setMemberTag(ctx: AppContext, me: string, chatId: string, tag: string) {
  const { chat } = await activeMembership(ctx.db, chatId, me);
  if (chat.type !== 'group') throw badRequest('not_a_group', 'This chat isn’t a group');
  await ctx.db.update(chatMembers).set({ memberTag: tag || null }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me)));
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
