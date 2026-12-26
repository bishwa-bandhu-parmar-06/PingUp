import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import type { Q } from '../db/index.js';
import { chatMembers, chats, messages, starredMessages, users, type Chat, type ChatMember } from '../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { hydrateMessages, type MessageDTO } from './message.service.js';
import { blockedBetween, ownersWithContact, publicProfiles, type PublicUser } from './user.service.js';
import { cancelScheduledForChat } from './scheduled.service.js';

export const MAX_PINNED = 3;
export const DISAPPEARING_OPTIONS = [0, 86_400, 604_800, 7_776_000] as const; // off, 24 h, 7 d, 90 d
const FOREVER = new Date('9999-12-31T00:00:00Z');

/** The chat + my membership row; 404 (not 403) for non-members so ids can't be probed. */
export async function membership(db: Q, chatId: string, userId: string): Promise<{ chat: Chat; member: ChatMember }> {
  const [row] = await db
    .select({ chat: chats, member: chatMembers })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId)))
    .limit(1);
  if (!row) throw notFound('Chat');
  return row;
}

export async function activeMembership(db: Q, chatId: string, userId: string) {
  const m = await membership(db, chatId, userId);
  if (m.member.leftAt) throw forbidden('not_a_participant', 'You’re no longer a participant in this group');
  return m;
}

export async function activeMemberIds(db: Q, chatId: string): Promise<string[]> {
  const rows = await db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), isNull(chatMembers.leftAt)));
  return rows.map((r) => r.id);
}

const directKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Open (or create) the 1-to-1 chat with someone. A pair can only ever have one direct chat. */
/** "Message yourself" — notes, links, files to keep. A direct chat whose only member is me, so every existing
 *  feature (media, voice notes, stars, search, sync to my other devices) works unchanged. */
export async function getOrCreateSelf(ctx: AppContext, me: string): Promise<string> {
  const key = `self:${me}`;
  const [existing] = await ctx.db.select({ id: chats.id }).from(chats).where(eq(chats.directKey, key)).limit(1);
  if (existing) {
    // opening "Message yourself" again brings it back to the chat list if it was deleted (notes stay
    // on the phone, so no new message would ever un-hide it)
    await ctx.db.update(chatMembers).set({ deletedAt: null }).where(and(eq(chatMembers.chatId, existing.id), eq(chatMembers.userId, me)));
    return existing.id;
  }
  const now = new Date();
  return ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(chats)
      .values({ type: 'direct', directKey: key, isSelf: true, createdBy: me, createdAt: now })
      .onConflictDoNothing({ target: chats.directKey })
      .returning({ id: chats.id });
    if (!created) {
      const [row] = await tx.select({ id: chats.id }).from(chats).where(eq(chats.directKey, key)).limit(1);
      return row.id;
    }
    await tx.insert(chatMembers).values({ chatId: created.id, userId: me, joinedAt: now });
    return created.id;
  });
}

export async function getOrCreateDirect(ctx: AppContext, me: string, otherId: string): Promise<string> {
  if (me === otherId) return getOrCreateSelf(ctx, me);
  const [other] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, otherId)).limit(1);
  if (!other) throw notFound('User');
  const key = directKey(me, otherId);
  const [existing] = await ctx.db.select({ id: chats.id }).from(chats).where(eq(chats.directKey, key)).limit(1);
  if (existing) return openExisting(ctx, existing.id, me);
  const [{ timer }] = await ctx.db.select({ timer: users.defaultDisappearingSeconds }).from(users).where(eq(users.id, me));
  const now = new Date();
  const id = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(chats)
      .values({ type: 'direct', directKey: key, createdBy: me, disappearingSeconds: timer, createdAt: now })
      .onConflictDoNothing({ target: chats.directKey })
      .returning({ id: chats.id });
    if (!created) {
      // lost a race with the other person opening the chat at the same moment
      const [row] = await tx.select({ id: chats.id }).from(chats).where(eq(chats.directKey, key)).limit(1);
      return row.id;
    }
    await tx.insert(chatMembers).values([
      { chatId: created.id, userId: me, joinedAt: now },
      // a message request until they accept, reply or open it themselves
      { chatId: created.id, userId: otherId, joinedAt: now, accepted: false },
    ]);
    return created.id;
  });
  return openExisting(ctx, id, me);
}

/** I opened this chat myself: the other person counts as my contact, and it's listed again if I had deleted it. */
async function openExisting(ctx: AppContext, chatId: string, me: string): Promise<string> {
  await ctx.db
    .update(chatMembers)
    .set({ deletedAt: null, accepted: true, engagedAt: sql`coalesce(${chatMembers.engagedAt}, now())` })
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me)));
  return chatId;
}

/** One change of a group's admins at a time: wait for the others inside this transaction. */
export const lockChat = (tx: Q, chatId: string) => tx.execute(sql`select 1 from chats where id = ${chatId} for no key update`);

/** Someone left or was removed: with no admin left, the longest-standing member takes over. */
export async function keepOneAdmin(tx: Q, chatId: string) {
  const active = and(eq(chatMembers.chatId, chatId), isNull(chatMembers.leftAt));
  const [still] = await tx.select({ id: chatMembers.userId }).from(chatMembers).where(and(active, eq(chatMembers.role, 'admin'))).limit(1);
  if (still) return;
  const [next] = await tx.select({ id: chatMembers.userId }).from(chatMembers).where(active).orderBy(asc(chatMembers.joinedAt)).limit(1);
  if (next) await tx.update(chatMembers).set({ role: 'admin' }).where(and(active, eq(chatMembers.userId, next.id)));
}

export interface ChatDTO {
  id: string;
  type: 'direct' | 'group';
  /** "Message yourself" */
  isSelf: boolean;
  title: string;
  avatarUrl: string | null;
  description: string | null;
  peer: PublicUser | null;
  memberCount: number;
  role: 'member' | 'admin' | 'moderator';
  left: boolean;
  pinned: boolean;
  muted: boolean;
  mutedUntil: string | null;
  archived: boolean;
  markedUnread: boolean;
  favorite: boolean;
  unreadCount: number;
  lastMessage: MessageDTO | null;
  lastActivityAt: string;
  disappearingSeconds: number;
  adminOnlyMessages: boolean;
  adminOnlyEdit: boolean;
  /** false = a message request (direct chats a stranger started) */
  accepted: boolean;
  /** the community this group is in; announcement = it is that community's announcement group */
  communityId: string | null;
  announcement: boolean;
}

/** My chat list (or a subset): per-user flags, unread count and the last visible message, in WhatsApp order —
 *  pinned first, then most recent activity. Chats I deleted stay hidden until a newer message. */
export async function listChats(ctx: AppContext, me: string, only?: string[]): Promise<ChatDTO[]> {
  if (only && !only.length) return [];
  const visible = (alias: string) => sql.raw(`
    ${alias}.chat_id = "chat_members"."chat_id"
    and ${alias}.created_at >= "chat_members"."joined_at"
    and ("chat_members"."left_at" is null or ${alias}.created_at <= "chat_members"."left_at")
    and ("chat_members"."cleared_at" is null or ${alias}.created_at > "chat_members"."cleared_at")
    and (${alias}.expires_at is null or ${alias}.expires_at > now())
    and not exists (select 1 from message_hides h where h.message_id = ${alias}.id and h.user_id = "chat_members"."user_id")`);
  const rows = await ctx.db
    .select({
      chat: chats,
      member: chatMembers,
      unread: sql<number>`(select count(*) from messages m where ${visible('m')}
        and m.sender_id is distinct from ${me} and m.kind <> 'system' and m.deleted_for_everyone_at is null
        and m.created_at > coalesce("chat_members"."last_read_at", "chat_members"."joined_at"))`.mapWith(Number),
      lastMessageId: sql<string | null>`(select m.id from messages m where ${visible('m')} order by m.created_at desc, m.id desc limit 1)`,
      memberCount: sql<number>`(select count(*) from chat_members x where x.chat_id = "chats"."id" and x.left_at is null)`.mapWith(Number),
      announcement: sql<boolean>`exists (select 1 from communities c where c.announcement_chat_id = "chats"."id")`,
      called: sql<boolean>`exists (select 1 from calls k where k.chat_id = "chats"."id")`,
    })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(and(eq(chatMembers.userId, me), only ? inArray(chatMembers.chatId, only) : undefined));

  const kept = rows.filter((r) => {
    if (r.lastMessageId) return true;
    // deleted: listed again only by something newer that reached me (a group I left never does)
    if (r.member.deletedAt) return !r.member.leftAt && !!r.chat.lastMessageAt && r.chat.lastMessageAt > r.member.deletedAt;
    // someone only opened a chat with me: nothing to show until they write or call
    return !!only || r.chat.type !== 'direct' || r.chat.isSelf || !!r.member.engagedAt || !!r.chat.lastMessageAt || r.called;
  });
  const directIds = kept.filter((r) => r.chat.type === 'direct').map((r) => r.chat.id);
  const peerRows = directIds.length
    ? await ctx.db.select({ chatId: chatMembers.chatId, userId: chatMembers.userId }).from(chatMembers).where(and(inArray(chatMembers.chatId, directIds), ne(chatMembers.userId, me)))
    : [];
  const peerOf = new Map(peerRows.map((p) => [p.chatId, p.userId]));
  const [profiles, lastRows] = await Promise.all([
    publicProfiles(ctx, me, [...peerOf.values()]),
    (async () => {
      const ids = kept.map((r) => r.lastMessageId).filter((x): x is string => !!x);
      return ids.length ? ctx.db.select().from(messages).where(inArray(messages.id, ids)) : [];
    })(),
  ]);
  const lastDtos = new Map((await hydrateMessages(ctx, me, lastRows)).map((m) => [m.id, m]));
  const now = Date.now();

  // after I left, what the others write no longer moves the group up my list
  const activeAt = (chat: { lastMessageAt: Date | null }, leftAt: Date | null) =>
    (chat.lastMessageAt && leftAt && leftAt < chat.lastMessageAt ? leftAt : chat.lastMessageAt)?.toISOString();

  const out = kept.map(({ chat, member, unread, lastMessageId, memberCount, announcement }): ChatDTO => {
    const peer = chat.type === 'direct' ? (profiles.get(peerOf.get(chat.id)!) ?? null) : null;
    const last = lastMessageId ? (lastDtos.get(lastMessageId) ?? null) : null;
    return {
      id: chat.id,
      type: chat.type,
      isSelf: chat.isSelf,
      title: chat.isSelf ? 'You' : chat.type === 'group' ? (chat.title ?? 'Group') : (peer?.name ?? 'PingUp user'),
      avatarUrl: chat.type === 'group' ? chat.avatarUrl : (peer?.avatarUrl ?? null),
      description: chat.description,
      peer,
      memberCount,
      role: member.role,
      left: !!member.leftAt,
      pinned: !!member.pinnedAt,
      muted: !!member.mutedUntil && member.mutedUntil.getTime() > now,
      mutedUntil: member.mutedUntil && member.mutedUntil.getTime() > now ? member.mutedUntil.toISOString() : null,
      archived: member.archived,
      markedUnread: member.markedUnread,
      favorite: member.favorite,
      unreadCount: unread,
      lastMessage: last,
      // E2EE chats have no server-side messages: the relay keeps chats.lastMessageAt current
      lastActivityAt: [last?.createdAt, activeAt(chat, member.leftAt), chat.createdAt.toISOString()].filter((x): x is string => !!x).sort().pop()!,
      disappearingSeconds: chat.disappearingSeconds,
      adminOnlyMessages: chat.adminOnlyMessages,
      adminOnlyEdit: chat.adminOnlyEdit,
      accepted: member.accepted,
      communityId: chat.communityId,
      announcement: !!announcement,
    };
  });
  const pinnedAt = new Map(kept.map((r) => [r.chat.id, r.member.pinnedAt?.getTime() ?? 0]));
  return out.sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || (a.pinned ? pinnedAt.get(a.id)! - pinnedAt.get(b.id)! : 0) || b.lastActivityAt.localeCompare(a.lastActivityAt),
  );
}

export async function getChat(ctx: AppContext, me: string, chatId: string) {
  await membership(ctx.db, chatId, me);
  const [dto] = await listChats(ctx, me, [chatId]);
  if (!dto) throw notFound('Chat');
  return dto;
}

export type ChatAction = 'pin' | 'unpin' | 'mute' | 'unmute' | 'archive' | 'unarchive' | 'read' | 'unread' | 'favorite' | 'unfavorite';

/** Multi-select actions on the chat list (one atomic update for all selected chats). `muteSeconds` omitted = mute
 *  "always". Pinning more than 3 chats → 409 pin_limit. */
export async function applyChatAction(ctx: AppContext, me: string, chatIds: string[], action: ChatAction, muteSeconds?: number) {
  const mine = await ctx.db
    .select({ chatId: chatMembers.chatId, pinnedAt: chatMembers.pinnedAt, archived: chatMembers.archived })
    .from(chatMembers)
    .where(and(eq(chatMembers.userId, me), inArray(chatMembers.chatId, chatIds)));
  if (mine.length !== chatIds.length) throw notFound('Chat');
  const now = new Date();
  const where = and(eq(chatMembers.userId, me), inArray(chatMembers.chatId, chatIds));

  switch (action) {
    case 'pin': {
      if (mine.some((m) => m.archived)) throw conflict('archived_cannot_pin', 'Unarchive a chat before pinning it');
      const pinnedElsewhere = await ctx.db
        .select({ chatId: chatMembers.chatId })
        .from(chatMembers)
        .where(and(eq(chatMembers.userId, me), isNotNull(chatMembers.pinnedAt), sql`${chatMembers.chatId} not in ${chatIds}`));
      if (pinnedElsewhere.length + chatIds.length > MAX_PINNED) throw conflict('pin_limit', `You can only pin up to ${MAX_PINNED} chats`, { max: MAX_PINNED });
      await ctx.db.update(chatMembers).set({ pinnedAt: sql`coalesce(${chatMembers.pinnedAt}, ${now.toISOString()}::timestamptz)` }).where(where);
      break;
    }
    case 'unpin': await ctx.db.update(chatMembers).set({ pinnedAt: null }).where(where); break;
    case 'mute': await ctx.db.update(chatMembers).set({ mutedUntil: muteSeconds ? new Date(now.getTime() + muteSeconds * 1000) : FOREVER }).where(where); break;
    case 'unmute': await ctx.db.update(chatMembers).set({ mutedUntil: null }).where(where); break;
    // archiving unpins, like WhatsApp
    case 'archive': await ctx.db.update(chatMembers).set({ archived: true, pinnedAt: null }).where(where); break;
    case 'unarchive': await ctx.db.update(chatMembers).set({ archived: false }).where(where); break;
    case 'read': {
      const { markRead } = await import('./message.service.js');
      for (const id of chatIds) await markRead(ctx, me, id);
      break;
    }
    case 'unread': await ctx.db.update(chatMembers).set({ markedUnread: true }).where(where); break;
    case 'favorite': await ctx.db.update(chatMembers).set({ favorite: true }).where(where); break;
    case 'unfavorite': await ctx.db.update(chatMembers).set({ favorite: false }).where(where); break;
  }
  const updated = await listChats(ctx, me, chatIds);
  ctx.realtime.toUser(me, 'chats:updated', { chats: updated }); // keep my other devices in sync
  return updated;
}

/** Clear chat: hides everything up to now for me only (optionally keeping my starred messages). */
export async function clearChat(ctx: AppContext, me: string, chatId: string, keepStarred: boolean) {
  await membership(ctx.db, chatId, me);
  const now = new Date();
  await ctx.db.transaction(async (tx) => {
    if (!keepStarred) {
      await tx.delete(starredMessages).where(
        and(eq(starredMessages.userId, me), sql`${starredMessages.messageId} in (select id from messages where chat_id = ${chatId})`),
      );
    }
    await tx.update(chatMembers).set({ clearedAt: now, markedUnread: false, lastReadAt: now }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me)));
  });
  ctx.realtime.toUser(me, 'chat:cleared', { chatId, clearedAt: now.toISOString() });
}

/** Delete chat for me. Groups must be exited first (WhatsApp rule). A new message brings a direct chat back.
 *  `agoMs`: deleted offline that long ago, so messages sent since then stay. */
export async function deleteChat(ctx: AppContext, me: string, chatId: string, agoMs = 0) {
  const { chat, member } = await membership(ctx.db, chatId, me);
  if (chat.type === 'group' && !member.leftAt) throw conflict('exit_group_first', 'Exit the group before deleting it');
  const at = new Date(Date.now() - agoMs);
  const later = (col: typeof chatMembers.clearedAt | typeof chatMembers.lastReadAt) => sql`greatest(${col}, ${at.toISOString()}::timestamptz)`;
  await ctx.db.transaction(async (tx) => {
    await tx.delete(starredMessages).where(and(eq(starredMessages.userId, me), sql`${starredMessages.messageId} in (select id from messages where chat_id = ${chatId})`));
    await tx
      .update(chatMembers)
      .set({ deletedAt: at, clearedAt: later(chatMembers.clearedAt), pinnedAt: null, archived: false, markedUnread: false, favorite: false, lastReadAt: later(chatMembers.lastReadAt) })
      .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me)));
  });
  ctx.realtime.toUser(me, 'chat:deleted', { chatId });
  await cancelScheduledForChat(ctx, me, chatId);
}

/** Accept a message request: pushes alert normally again and the sender becomes my contact. */
export async function acceptChat(ctx: AppContext, me: string, chatId: string): Promise<{ accepted: true }> {
  await membership(ctx.db, chatId, me);
  await ctx.db.update(chatMembers).set({ accepted: true, engagedAt: sql`coalesce(${chatMembers.engagedAt}, now())` })
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me)));
  return { accepted: true };
}

/** Broadcast lists reach only people who have me as a contact (they opened, wrote in or accepted our chat). */
export async function broadcastReach(ctx: AppContext, me: string, userIds: string[]): Promise<string[]> {
  const ids = [...new Set(userIds)].filter((id) => id !== me);
  if (!ids.length) return [];
  const [owners, blocked] = await Promise.all([ownersWithContact(ctx.db, me, ids), blockedBetween(ctx.db, me, ids)]);
  return ids.filter((id) => owners.has(id) && !blocked.has(id));
}

/** Disappearing-messages timer for one chat (groups: admins only when "edit group info" is admin-only). */
export async function setDisappearing(ctx: AppContext, me: string, chatId: string, seconds: number) {
  if (!(DISAPPEARING_OPTIONS as readonly number[]).includes(seconds)) throw badRequest('invalid_timer', 'Choose off, 24 hours, 7 days or 90 days');
  const { chat, member } = await activeMembership(ctx.db, chatId, me);
  if (chat.type === 'group' && chat.adminOnlyEdit && member.role !== 'admin') throw forbidden('admins_only', 'Only admins can change this');
  if (chat.type === 'direct' && !chat.isSelf) {
    // the change writes a line in both people's chat: not across a block (without saying who blocked whom)
    const others = (await activeMemberIds(ctx.db, chatId)).filter((id) => id !== me);
    if ((await blockedBetween(ctx.db, me, others)).size) throw forbidden('user_unavailable', 'You can’t change this right now');
  }
  await ctx.db.update(chats).set({ disappearingSeconds: seconds }).where(eq(chats.id, chatId));
  // the app shows "You …" / "<name> …" in front (system messages carry the actor, never message content)
  const label = seconds === 0
    ? 'turned off disappearing messages.'
    : `turned on disappearing messages. New messages will disappear from this chat after ${seconds === 86_400 ? '24 hours' : seconds === 604_800 ? '7 days' : '90 days'}.`;
  const { postSystemMessage } = await import('./message.service.js');
  await postSystemMessage(ctx, chatId, me, label);
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'chat:settings', { chatId, disappearingSeconds: seconds });
  return { disappearingSeconds: seconds };
}
