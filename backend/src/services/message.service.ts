import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import {
  cancelledSends, chatMembers, chats, messageHides, messageReactions, messageReceipts, messages, pollOptions, polls, pollVotes, starredMessages, statuses, users,
  type MessageRow,
} from '../db/schema.js';
import { badRequest, conflict, forbidden, notFound, uniqueViolation } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { activeMemberIds, activeMembership, membership } from './chat.service.js';
import { blockedBetween } from './user.service.js';
import { isOwnMediaUrl } from './media.service.js';
import { cleanupMedia } from './mediaLifecycle.service.js';

const notExpired = () => sql`(${messages.expiresAt} is null or ${messages.expiresAt} > now())`;

export const EDIT_WINDOW_MS = 15 * 60_000;
/** A valid uuid that is nobody: hydrate as a neutral observer (system messages) */
const NO_VIEWER = '00000000-0000-0000-0000-000000000000';
export const DELETE_FOR_EVERYONE_WINDOW_MS = 60 * 60 * 60_000; // 60 h

export type MessageStatus = 'sent' | 'delivered' | 'read';

export interface MessageDTO {
  id: string;
  chatId: string;
  senderId: string | null;
  clientMessageId: string | null;
  kind: MessageRow['kind'];
  text: string | null;
  /** `expired`: the cloud copy was deleted (everyone downloaded it / TTL) — only phones that saved it have it */
  media: (NonNullable<MessageRow['media']> & { expired?: boolean }) | null;
  forwarded: boolean;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  expiresAt: string | null;
  replyTo: { id: string; senderId: string | null; kind: MessageRow['kind']; text: string | null; deleted: boolean } | null;
  statusReply: { statusId: string; ownerId: string; preview: string } | null;
  reactions: { emoji: string; count: number; userIds: string[] }[];
  starred: boolean;
  /** only on my own messages */
  status?: MessageStatus;
  poll?: { question: string; allowMultiple: boolean; options: { id: string; text: string; votes: number; voterIds: string[] }[] };
}

export interface SendInput {
  chatId: string;
  clientMessageId: string;
  kind: 'text' | 'image' | 'video' | 'audio' | 'document' | 'poll';
  text?: string;
  media?: NonNullable<MessageRow['media']>;
  replyToId?: string;
  replyToStatusId?: string;
  poll?: { question: string; options: string[]; allowMultiple: boolean };
  forwarded?: boolean;
}

/* ------------------------------------------------------------------ */
/* Visibility                                                           */
/* ------------------------------------------------------------------ */
/** Messages `me` may see; the query must join chat_members for `me` on the message's chat. */
const visibleTo = (me: string) =>
  and(
    sql`${messages.createdAt} >= ${chatMembers.joinedAt}`,
    sql`(${chatMembers.leftAt} is null or ${messages.createdAt} <= ${chatMembers.leftAt})`,
    sql`(${chatMembers.clearedAt} is null or ${messages.createdAt} > ${chatMembers.clearedAt}
      or exists (select 1 from ${starredMessages} s where s.message_id = ${messages.id} and s.user_id = ${me}))`,
    notExpired(),
    sql`not exists (select 1 from ${messageHides} h where h.message_id = ${messages.id} and h.user_id = ${me})`,
  );

const joinMine = (me: string) => and(eq(chatMembers.chatId, messages.chatId), eq(chatMembers.userId, me));

async function visibleMessage(ctx: AppContext, me: string, messageId: string): Promise<MessageRow> {
  const [row] = await ctx.db.select({ m: messages }).from(messages).innerJoin(chatMembers, joinMine(me)).where(and(eq(messages.id, messageId), visibleTo(me))).limit(1);
  if (!row) throw notFound('Message');
  return row.m;
}

/* ------------------------------------------------------------------ */
/* DTOs                                                                 */
/* ------------------------------------------------------------------ */
/** Aggregate tick for each of my messages: read only when every recipient read it (groups), etc. */
async function statusesFor(ctx: AppContext, mine: MessageRow[]): Promise<Map<string, MessageStatus>> {
  const out = new Map<string, MessageStatus>();
  if (!mine.length) return out;
  const ids = mine.map((m) => m.id);
  const chatIds = [...new Set(mine.map((m) => m.chatId))];
  const [receipts, members, chatRows] = await Promise.all([
    ctx.db.select().from(messageReceipts).where(inArray(messageReceipts.messageId, ids)),
    ctx.db
      .select({ chatId: chatMembers.chatId, userId: chatMembers.userId, joinedAt: chatMembers.joinedAt, leftAt: chatMembers.leftAt, readReceipts: users.readReceipts })
      .from(chatMembers)
      .innerJoin(users, eq(users.id, chatMembers.userId))
      .where(inArray(chatMembers.chatId, chatIds)),
    ctx.db.select({ id: chats.id, type: chats.type }).from(chats).where(inArray(chats.id, chatIds)),
  ]);
  const typeOf = new Map(chatRows.map((c) => [c.id, c.type]));
  const byMsg = new Map<string, Map<string, 'delivered' | 'read'>>();
  for (const r of receipts) {
    if (!byMsg.has(r.messageId)) byMsg.set(r.messageId, new Map());
    byMsg.get(r.messageId)!.set(r.userId, r.status);
  }
  for (const m of mine) {
    const recipients = members.filter(
      (x) => x.chatId === m.chatId && x.userId !== m.senderId && x.joinedAt <= m.createdAt && (!x.leftAt || x.leftAt >= m.createdAt),
    );
    const got = byMsg.get(m.id) ?? new Map();
    if (!recipients.length || recipients.some((r) => !got.has(r.userId))) { out.set(m.id, 'sent'); continue; }
    let read = recipients.every((r) => got.get(r.userId) === 'read');
    if (read && typeOf.get(m.chatId) === 'direct') {
      // 1-to-1 read receipts need both people to have them switched on (WhatsApp rule)
      const sender = members.find((x) => x.chatId === m.chatId && x.userId === m.senderId);
      read = !!sender?.readReceipts && recipients.every((r) => r.readReceipts);
    }
    out.set(m.id, read ? 'read' : 'delivered');
  }
  return out;
}

/** Rows → DTOs as seen by `viewer` (reactions, stars, reply previews, polls, my ticks). */
export async function hydrateMessages(ctx: AppContext, viewer: string, rows: MessageRow[]): Promise<MessageDTO[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const replyIds = [...new Set(rows.map((r) => r.replyToId).filter((x): x is string => !!x))];
  const statusIds = [...new Set(rows.map((r) => r.replyToStatusId).filter((x): x is string => !!x))];
  const pollIds = rows.filter((r) => r.kind === 'poll' && !r.deletedForEveryoneAt).map((r) => r.id);
  const [reactions, stars, replies, statusRows, pollRows, optionRows, voteRows, ticks] = await Promise.all([
    ctx.db.select().from(messageReactions).where(inArray(messageReactions.messageId, ids)).orderBy(asc(messageReactions.createdAt)),
    ctx.db.select({ id: starredMessages.messageId }).from(starredMessages).where(and(eq(starredMessages.userId, viewer), inArray(starredMessages.messageId, ids))),
    replyIds.length ? ctx.db.select().from(messages).where(and(inArray(messages.id, replyIds), notExpired())) : Promise.resolve([] as MessageRow[]),
    statusIds.length
      ? ctx.db.select({ id: statuses.id, userId: statuses.userId, text: statuses.text, caption: statuses.caption, kind: statuses.kind }).from(statuses).where(inArray(statuses.id, statusIds))
      : Promise.resolve([]),
    pollIds.length ? ctx.db.select().from(polls).where(inArray(polls.messageId, pollIds)) : Promise.resolve([]),
    pollIds.length ? ctx.db.select().from(pollOptions).where(inArray(pollOptions.messageId, pollIds)).orderBy(asc(pollOptions.position)) : Promise.resolve([]),
    pollIds.length ? ctx.db.select().from(pollVotes).where(inArray(pollVotes.messageId, pollIds)) : Promise.resolve([]),
    statusesFor(ctx, rows.filter((r) => r.senderId === viewer && r.kind !== 'system')),
  ]);
  const starred = new Set(stars.map((s) => s.id));
  const replyMap = new Map(replies.map((r) => [r.id, r]));
  const statusMap = new Map(statusRows.map((s) => [s.id, s]));

  return rows.map((m): MessageDTO => {
    const deleted = !!m.deletedForEveryoneAt;
    const rs = new Map<string, string[]>();
    if (!deleted) for (const r of reactions.filter((x) => x.messageId === m.id)) rs.set(r.emoji, [...(rs.get(r.emoji) ?? []), r.userId]);
    const reply = m.replyToId ? replyMap.get(m.replyToId) : undefined;
    const st = m.replyToStatusId ? statusMap.get(m.replyToStatusId) : undefined;
    const poll = pollRows.find((p) => p.messageId === m.id);
    return {
      id: m.id,
      chatId: m.chatId,
      senderId: m.senderId,
      clientMessageId: m.senderId === viewer ? m.clientMessageId : null,
      kind: m.kind,
      text: deleted ? null : m.text,
      media: deleted || !m.media ? null : m.mediaPurgedAt ? { ...m.media, expired: true } : m.media,
      forwarded: m.forwarded,
      createdAt: m.createdAt.toISOString(),
      editedAt: m.editedAt?.toISOString() ?? null,
      deleted,
      expiresAt: m.expiresAt?.toISOString() ?? null,
      replyTo: !deleted && reply
        ? { id: reply.id, senderId: reply.senderId, kind: reply.kind, text: reply.deletedForEveryoneAt ? null : (reply.text?.slice(0, 200) ?? null), deleted: !!reply.deletedForEveryoneAt }
        : null,
      statusReply: !deleted && m.replyToStatusId
        ? { statusId: m.replyToStatusId, ownerId: st?.userId ?? '', preview: st ? (st.caption || st.text || (st.kind === 'image' ? 'Photo' : 'Video')).slice(0, 120) : 'Status' }
        : null,
      reactions: [...rs].map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds })),
      starred: starred.has(m.id),
      ...(m.senderId === viewer && m.kind !== 'system' ? { status: ticks.get(m.id) ?? 'sent' } : {}),
      ...(poll && !deleted
        ? {
            poll: {
              question: poll.question,
              allowMultiple: poll.allowMultiple,
              options: optionRows
                .filter((o) => o.messageId === m.id)
                .map((o) => {
                  const voterIds = voteRows.filter((v) => v.optionId === o.id).map((v) => v.userId);
                  return { id: o.id, text: o.text, votes: voterIds.length, voterIds };
                }),
            },
          }
        : {}),
    };
  });
}

/** What other members receive: no ticks/stars/client ids of the sender. */
const forOthers = (dto: MessageDTO): MessageDTO => ({ ...dto, status: undefined, starred: false, clientMessageId: null });

/* ------------------------------------------------------------------ */
/* Send                                                                 */
/* ------------------------------------------------------------------ */
const MEDIA_KIND: Record<string, RegExp> = { image: /^image\//, video: /^video\//, audio: /^audio\//, document: /^(application|text)\// };

/** Send a message. Idempotent on (sender, clientMessageId): replaying an offline-queued send returns the original
 *  message with `duplicate: true` and creates nothing. */
export async function sendMessage(ctx: AppContext, me: string, input: SendInput): Promise<{ message: MessageDTO; duplicate: boolean }> {
  if (!ctx.config.e2ee.allowPlaintext) throw E2EE_REQUIRED();
  const existing = await findByClientId(ctx, me, input.clientMessageId);
  if (existing) return { message: existing, duplicate: true };
  if (await isCancelled(ctx, me, input.clientMessageId)) throw SEND_CANCELLED();

  // one round trip: the chat, every member, and block flags between me and each member
  const rows = await ctx.db
    .select({
      chat: chats,
      userId: chatMembers.userId,
      role: chatMembers.role,
      leftAt: chatMembers.leftAt,
      iBlocked: sql<boolean>`exists (select 1 from blocks b where b.blocker_id = ${me} and b.blocked_id = ${chatMembers.userId})`,
      blockedMe: sql<boolean>`exists (select 1 from blocks b where b.blocker_id = ${chatMembers.userId} and b.blocked_id = ${me})`,
    })
    .from(chatMembers)
    .innerJoin(chats, eq(chats.id, chatMembers.chatId))
    .where(eq(chatMembers.chatId, input.chatId));
  const member = rows.find((r) => r.userId === me);
  if (!member) throw notFound('Chat');
  if (member.leftAt) throw forbidden('not_a_participant', 'You’re no longer a participant in this group');
  const chat = member.chat;
  const others = rows.filter((r) => r.userId !== me && !r.leftAt);
  let hiddenFor: string[] = [];
  if (chat.type === 'direct') {
    if (others.some((p) => p.iBlocked)) throw forbidden('you_blocked', 'Unblock this contact to send a message');
    // they blocked me: accept and keep it at one tick, but never deliver it (WhatsApp behaviour)
    hiddenFor = others.filter((p) => p.blockedMe).map((p) => p.userId);
  } else if (chat.adminOnlyMessages && member.role !== 'admin') {
    throw forbidden('admins_only', 'Only admins can send messages to this group');
  }

  // content rules
  if (input.kind === 'text' && !input.text) throw badRequest('empty_message', 'Message is empty');
  if (MEDIA_KIND[input.kind]) {
    if (!input.media) throw badRequest('media_required', 'Upload the file first');
    if (!MEDIA_KIND[input.kind].test(input.media.mimeType)) throw badRequest('media_mismatch', 'File type doesn’t match the message type');
    if (!isOwnMediaUrl(ctx, input.media.url)) throw badRequest('invalid_media_url', 'Media must be uploaded through Vaanio');
  }
  if (input.kind === 'poll' && !input.poll) throw badRequest('poll_required', 'Add a question and options');
  let replyRow: MessageRow | undefined;
  if (input.replyToId) {
    [replyRow] = await ctx.db.select().from(messages).where(and(eq(messages.id, input.replyToId), notExpired())).limit(1);
    if (!replyRow || replyRow.chatId !== chat.id) throw badRequest('invalid_reply', 'You can only reply to a message in this chat');
  }

  const now = new Date();
  let row: MessageRow;
  try {
    row = await ctx.db.transaction(async (tx) => {
      const [m] = await tx
        .insert(messages)
        .values({
          chatId: chat.id,
          senderId: me,
          clientMessageId: input.clientMessageId,
          kind: input.kind,
          text: input.text || null,
          media: input.media ?? null,
          replyToId: input.replyToId ?? null,
          replyToStatusId: input.replyToStatusId ?? null,
          forwarded: !!input.forwarded,
          createdAt: now,
          expiresAt: chat.disappearingSeconds ? new Date(now.getTime() + chat.disappearingSeconds * 1000) : null,
        })
        .returning();
      if (input.poll) {
        await tx.insert(polls).values({ messageId: m.id, question: input.poll.question, allowMultiple: input.poll.allowMultiple });
        await tx.insert(pollOptions).values(input.poll.options.map((text, position) => ({ messageId: m.id, text, position })));
      }
      if (hiddenFor.length) await tx.insert(messageHides).values(hiddenFor.map((userId) => ({ messageId: m.id, userId })));
      await tx.update(chats).set({ lastMessageAt: now }).where(eq(chats.id, chat.id));
      // one statement: my row (sending reads the chat) + recipients with "keep archived" off pop out of Archived
      await tx
        .update(chatMembers)
        .set({
          markedUnread: sql`case when ${chatMembers.userId} = ${me} then false else ${chatMembers.markedUnread} end`,
          lastReadAt: sql`case when ${chatMembers.userId} = ${me} then ${now.toISOString()}::timestamptz else ${chatMembers.lastReadAt} end`,
          engagedAt: sql`case when ${chatMembers.userId} = ${me} then coalesce(${chatMembers.engagedAt}, ${now.toISOString()}::timestamptz) else ${chatMembers.engagedAt} end`,
          archived: sql`case when ${chatMembers.userId} <> ${me} and (select u.keep_archived from users u where u.id = ${chatMembers.userId}) = false then false else ${chatMembers.archived} end`,
        })
        .where(and(eq(chatMembers.chatId, chat.id), or(eq(chatMembers.userId, me), eq(chatMembers.archived, true))));
      return m;
    });
  } catch (err) {
    if (uniqueViolation(err)) {
      const dup = await findByClientId(ctx, me, input.clientMessageId);
      if (dup) return { message: dup, duplicate: true };
    }
    throw err;
  }

  // the user cancelled this send while it was on the wire (POST /messages/cancel ran between our check
  // and the insert): take it back before anyone sees it
  if (await isCancelled(ctx, me, input.clientMessageId)) {
    await ctx.db.update(messages).set({ deletedForEveryoneAt: new Date(), text: null, media: null }).where(eq(messages.id, row.id));
    throw SEND_CANCELLED();
  }

  // a brand-new message has no reactions/stars/receipts yet: build it directly (hot path, no extra queries)
  const dto = input.poll || input.replyToStatusId ? (await hydrateMessages(ctx, me, [row]))[0] : freshDto(row, replyRow);
  const recipients = others.map((o) => o.userId).filter((id) => !hiddenFor.includes(id));
  ctx.realtime.toUser(me, 'message:new', dto);
  ctx.realtime.toUsers(recipients, 'message:new', forOthers(dto));
  void notifyOffline(ctx, me, chat.id, chat.type === 'group' ? chat.title : null, recipients, dto);
  return { message: dto, duplicate: false };
}

function freshDto(m: MessageRow, reply?: MessageRow): MessageDTO {
  return {
    id: m.id,
    chatId: m.chatId,
    senderId: m.senderId,
    clientMessageId: m.clientMessageId,
    kind: m.kind,
    text: m.text,
    media: m.media ?? null,
    forwarded: m.forwarded,
    createdAt: m.createdAt.toISOString(),
    editedAt: null,
    deleted: false,
    expiresAt: m.expiresAt?.toISOString() ?? null,
    replyTo: reply
      ? { id: reply.id, senderId: reply.senderId, kind: reply.kind, text: reply.deletedForEveryoneAt ? null : (reply.text?.slice(0, 200) ?? null), deleted: !!reply.deletedForEveryoneAt }
      : null,
    statusReply: null,
    reactions: [],
    starred: false,
    status: 'sent',
  };
}

async function findByClientId(ctx: AppContext, me: string, clientMessageId: string) {
  const [row] = await ctx.db.select().from(messages).where(and(eq(messages.senderId, me), eq(messages.clientMessageId, clientMessageId))).limit(1);
  return row ? (await hydrateMessages(ctx, me, [row]))[0] : undefined;
}

/** Push to members whose app isn't in front and who haven't muted the chat (legacy plaintext path; same rules as
 *  the relay: no push across a block, a message request only as a quiet summary). */
async function notifyOffline(ctx: AppContext, me: string, chatId: string, groupTitle: string | null, recipients: string[], dto: MessageDTO) {
  if (!ctx.push.enabled) return;
  try {
    const away = recipients.filter((id) => !ctx.presence.isForeground(id));
    if (!away.length) return;
    const blocked = groupTitle ? new Set<string>() : await blockedBetween(ctx.db, me, away);
    const offline = away.filter((id) => !blocked.has(id));
    if (!offline.length) return;
    const unmuted = await ctx.db
      .select({ id: chatMembers.userId, accepted: chatMembers.accepted })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, chatId), inArray(chatMembers.userId, offline), or(isNull(chatMembers.mutedUntil), lt(chatMembers.mutedUntil, new Date()))));
    const [sender] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, me));
    // a push never carries message text, even with ALLOW_PLAINTEXT_MESSAGES on: it goes through Google's servers
    const body = dto.kind === 'text' ? 'New message' : dto.kind === 'poll' ? '📊 Poll' : dto.kind === 'image' ? '📷 Photo' : dto.kind === 'video' ? '🎥 Video' : dto.kind === 'audio' ? '🎤 Voice message' : '📄 Document';
    await Promise.all(
      unmuted.map((u) => (!groupTitle && !u.accepted
        ? ctx.push.sendToUser(u.id, { title: 'Message requests', body: 'You have a new message request', data: { type: 'message_request' } })
        : ctx.push.sendToUser(u.id, { title: groupTitle ?? sender?.name ?? 'Vaanio', body: groupTitle ? `${sender?.name}: ${body}` : body, data: { type: 'message', chatId, senderId: me, group: groupTitle ? '1' : '0', messageId: dto.id, kind: dto.kind } }))),
    );
  } catch (err) {
    logger.warn('notifyOffline failed', { err: (err as Error).message });
  }
}

/** "X added Y", "You left", timer changes … */
export async function postSystemMessage(ctx: AppContext, chatId: string, actorId: string | null, text: string, at = new Date()) {
  const [m] = await ctx.db.insert(messages).values({ chatId, senderId: actorId, kind: 'system', text, createdAt: at }).returning();
  await ctx.db.update(chats).set({ lastMessageAt: at }).where(eq(chats.id, chatId));
  const [dto] = await hydrateMessages(ctx, NO_VIEWER, [m]);
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, chatId), 'message:new', dto);
  return dto;
}

/* ------------------------------------------------------------------ */
/* Receipts (monotonic)                                                 */
/* ------------------------------------------------------------------ */
/** Tell senders about tick changes for these messages. */
async function notifySenders(ctx: AppContext, rows: MessageRow[]) {
  const bySender = new Map<string, MessageRow[]>();
  for (const r of rows) if (r.senderId) bySender.set(r.senderId, [...(bySender.get(r.senderId) ?? []), r]);
  const st = await statusesFor(ctx, rows.filter((r) => r.senderId)); // one pass for every sender
  for (const [sender, list] of bySender) {
    const groups = new Map<string, { chatId: string; status: MessageStatus; messageIds: string[] }>();
    for (const m of list) {
      const s = st.get(m.id)!;
      if (s === 'sent') continue;
      const k = `${m.chatId}:${s}`;
      if (!groups.has(k)) groups.set(k, { chatId: m.chatId, status: s, messageIds: [] });
      groups.get(k)!.messageIds.push(m.id);
    }
    for (const g of groups.values()) ctx.realtime.toUser(sender, 'message:status', g);
  }
}

/** Recipient's device got these messages → ✓✓. Unknown/foreign ids are ignored. */
export async function markDelivered(ctx: AppContext, me: string, messageIds: string[]) {
  if (!messageIds.length) return { updated: 0 };
  const rows = await ctx.db
    .select({ m: messages })
    .from(messages)
    .innerJoin(chatMembers, joinMine(me))
    .where(and(inArray(messages.id, messageIds), ne(messages.senderId, me), ne(messages.kind, 'system'), visibleTo(me)));
  if (!rows.length) return { updated: 0 };
  const inserted = await ctx.db
    .insert(messageReceipts)
    .values(rows.map(({ m }) => ({ messageId: m.id, userId: me, status: 'delivered' as const })))
    .onConflictDoNothing()
    .returning({ id: messageReceipts.messageId });
  const changed = new Set(inserted.map((r) => r.id));
  await notifySenders(ctx, rows.map((r) => r.m).filter((m) => changed.has(m.id)));
  return { updated: changed.size };
}

/** Opened the chat → everything up to `upToId` (default: latest) is read. Also clears "marked as unread". */
export async function markRead(ctx: AppContext, me: string, chatId: string, upToId?: string) {
  await membership(ctx.db, chatId, me);
  let cutoff = new Date();
  if (upToId) {
    const [m] = await ctx.db.select({ createdAt: messages.createdAt, chatId: messages.chatId }).from(messages).where(eq(messages.id, upToId)).limit(1);
    if (!m || m.chatId !== chatId) throw notFound('Message');
    cutoff = m.createdAt;
  }
  const rows = await ctx.db
    .select({ m: messages })
    .from(messages)
    .innerJoin(chatMembers, joinMine(me))
    .where(
      and(
        eq(messages.chatId, chatId),
        ne(messages.senderId, me),
        ne(messages.kind, 'system'),
        sql`${messages.createdAt} <= ${cutoff}`,
        visibleTo(me),
        sql`not exists (select 1 from ${messageReceipts} r where r.message_id = ${messages.id} and r.user_id = ${me} and r.status = 'read')`,
      ),
    );
  const now = new Date();
  if (rows.length) {
    await ctx.db
      .insert(messageReceipts)
      .values(rows.map(({ m }) => ({ messageId: m.id, userId: me, status: 'read' as const, readAt: now })))
      // only ever forward: delivered → read
      .onConflictDoUpdate({
        target: [messageReceipts.messageId, messageReceipts.userId],
        set: { status: 'read', readAt: now },
        setWhere: sql`${messageReceipts.status} = 'delivered'`,
      });
  }
  await ctx.db
    .update(chatMembers)
    .set({ markedUnread: false, lastReadAt: sql`greatest(coalesce(${chatMembers.lastReadAt}, 'epoch'::timestamptz), ${cutoff.toISOString()}::timestamptz)` })
    .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me)));
  ctx.realtime.toUser(me, 'chat:read', { chatId });
  await notifySenders(ctx, rows.map((r) => r.m));
  return { read: rows.length };
}

/* ------------------------------------------------------------------ */
/* History & sync                                                       */
/* ------------------------------------------------------------------ */
export async function listMessages(ctx: AppContext, me: string, chatId: string, before?: string, limit = 50) {
  await membership(ctx.db, chatId, me);
  // keyset cursor on (created_at, id): messages sharing a millisecond are never skipped or repeated
  let cursor;
  if (before && /^[0-9a-f-]{36}$/i.test(before)) {
    const [c] = await ctx.db.select({ at: messages.createdAt, id: messages.id }).from(messages).where(and(eq(messages.id, before), eq(messages.chatId, chatId))).limit(1);
    if (!c) throw badRequest('invalid_cursor', 'Unknown message cursor');
    cursor = or(lt(messages.createdAt, c.at), and(eq(messages.createdAt, c.at), lt(messages.id, c.id)));
  } else if (before) cursor = lt(messages.createdAt, new Date(before));
  const rows = await ctx.db
    .select({ m: messages })
    .from(messages)
    .innerJoin(chatMembers, joinMine(me))
    .where(and(eq(messages.chatId, chatId), visibleTo(me), cursor))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit).map((r) => r.m).reverse();
  return { messages: await hydrateMessages(ctx, me, page), hasMore: rows.length > limit };
}

/** Offline catch-up: everything new or changed (edited / deleted) in my chats since `since`. The client stores
 *  `serverTime` and passes it next time, then acks deliveries. */
export async function sync(ctx: AppContext, me: string, since?: string, limit = 500) {
  const serverTime = new Date();
  const s = since ? new Date(since) : new Date(0);
  const rows = await ctx.db
    .select({ m: messages })
    .from(messages)
    .innerJoin(chatMembers, joinMine(me))
    .where(and(visibleTo(me), or(gt(messages.createdAt, s), gt(messages.editedAt, s), gt(messages.deletedForEveryoneAt, s))))
    .orderBy(asc(messages.createdAt))
    .limit(limit + 1);
  const page = rows.slice(0, limit).map((r) => r.m);
  return { messages: await hydrateMessages(ctx, me, page), serverTime: serverTime.toISOString(), hasMore: rows.length > limit };
}

/* ------------------------------------------------------------------ */
/* Edit / delete / react / star / forward                               */
/* ------------------------------------------------------------------ */
async function broadcastUpdate(ctx: AppContext, row: MessageRow, event: string) {
  const members = await activeMemberIds(ctx.db, row.chatId);
  for (const uid of members) {
    const [dto] = await hydrateMessages(ctx, uid, [row]);
    ctx.realtime.toUser(uid, event, dto);
  }
}

export async function editMessage(ctx: AppContext, me: string, messageId: string, text: string) {
  if (!ctx.config.e2ee.allowPlaintext) throw E2EE_REQUIRED();
  const m = await visibleMessage(ctx, me, messageId);
  if (m.senderId !== me) throw forbidden('not_sender', 'You can only edit your own messages');
  if (m.deletedForEveryoneAt) throw badRequest('message_deleted', 'This message was deleted');
  if (!['text', 'image', 'video', 'document'].includes(m.kind)) throw badRequest('not_editable', 'This message can’t be edited');
  if (Date.now() - m.createdAt.getTime() > EDIT_WINDOW_MS) throw forbidden('edit_window_passed', 'Messages can only be edited for 15 minutes');
  await activeMembership(ctx.db, m.chatId, me);
  const [row] = await ctx.db.update(messages).set({ text, editedAt: new Date() }).where(eq(messages.id, messageId)).returning();
  await broadcastUpdate(ctx, row, 'message:updated');
  return (await hydrateMessages(ctx, me, [row]))[0];
}

/** Delete for everyone: the sender (within 60 h), a group admin, or a moderator (not an admin's message). */
export async function deleteForEveryone(ctx: AppContext, me: string, messageId: string) {
  const m = await visibleMessage(ctx, me, messageId);
  if (m.deletedForEveryoneAt) return;
  const { chat, member } = await activeMembership(ctx.db, m.chatId, me);
  let isAdmin = chat.type === 'group' && member.role === 'admin';
  if (!isAdmin && chat.type === 'group' && member.role === 'moderator' && m.senderId && m.senderId !== me) {
    const [sender] = await ctx.db.select({ role: chatMembers.role }).from(chatMembers).where(and(eq(chatMembers.chatId, m.chatId), eq(chatMembers.userId, m.senderId)));
    isAdmin = sender?.role !== 'admin';
  }
  if (m.senderId !== me && !isAdmin) throw forbidden('not_sender', 'You can only delete your own messages for everyone');
  if (m.senderId === me && Date.now() - m.createdAt.getTime() > DELETE_FOR_EVERYONE_WINDOW_MS) throw forbidden('delete_window_passed', 'It’s too late to delete this for everyone');
  if (m.kind === 'system') throw badRequest('not_deletable', 'System messages can’t be deleted');
  await ctx.db.transaction(async (tx) => {
    await tx.update(messages).set({ deletedForEveryoneAt: new Date(), text: null, media: null }).where(eq(messages.id, messageId));
    await tx.delete(messageReactions).where(eq(messageReactions.messageId, messageId));
  });
  // phones drop their saved copy on "message:deleted"; the cloud copy goes too unless a forward still uses it
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, m.chatId), 'message:deleted', { chatId: m.chatId, messageId, by: me, hadMedia: !!m.media });
  if (m.media?.key && !m.mediaPurgedAt) void cleanupMedia(ctx, { keys: [{ key: m.media.key, mimeType: m.media.mimeType }] }).catch((e) => logger.warn('media cleanup failed', { err: (e as Error).message }));
}

export async function deleteForMe(ctx: AppContext, me: string, messageIds: string[]) {
  const rows = await ctx.db.select({ id: messages.id }).from(messages).innerJoin(chatMembers, joinMine(me)).where(and(inArray(messages.id, messageIds), visibleTo(me)));
  if (rows.length) await ctx.db.insert(messageHides).values(rows.map((r) => ({ messageId: r.id, userId: me }))).onConflictDoNothing();
  ctx.realtime.toUser(me, 'message:hidden', { messageIds: rows.map((r) => r.id) });
  return { hidden: rows.length };
}

/** One reaction per person per message; same emoji again or `null` removes it. */
export async function react(ctx: AppContext, me: string, messageId: string, emoji: string | null) {
  // E2EE: reactions travel inside encrypted messages; the server must not learn them
  if (!ctx.config.e2ee.allowPlaintext) throw E2EE_REQUIRED();
  const m = await visibleMessage(ctx, me, messageId);
  if (m.deletedForEveryoneAt || m.kind === 'system') throw badRequest('cannot_react', 'You can’t react to this message');
  const { chat } = await activeMembership(ctx.db, m.chatId, me);
  const [current] = await ctx.db.select().from(messageReactions).where(and(eq(messageReactions.messageId, messageId), eq(messageReactions.userId, me))).limit(1);
  const next = emoji && current?.emoji !== emoji ? emoji : null;
  if (next) {
    await ctx.db
      .insert(messageReactions)
      .values({ messageId, userId: me, emoji: next })
      .onConflictDoUpdate({ target: [messageReactions.messageId, messageReactions.userId], set: { emoji: next, createdAt: new Date() } });
  } else {
    await ctx.db.delete(messageReactions).where(and(eq(messageReactions.messageId, messageId), eq(messageReactions.userId, me)));
  }
  let audience = await activeMemberIds(ctx.db, m.chatId);
  if (chat.type === 'direct') {
    const blocked = await blockedBetween(ctx.db, me, audience.filter((id) => id !== me));
    audience = audience.filter((id) => !blocked.has(id));
  }
  ctx.realtime.toUsers(audience, 'message:reaction', { chatId: m.chatId, messageId, userId: me, emoji: next });
  return { emoji: next };
}

export async function setStar(ctx: AppContext, me: string, messageId: string, starred: boolean) {
  const m = await visibleMessage(ctx, me, messageId);
  if (starred) {
    if (m.deletedForEveryoneAt) throw badRequest('message_deleted', 'This message was deleted');
    await ctx.db.insert(starredMessages).values({ userId: me, messageId }).onConflictDoNothing();
  } else {
    await ctx.db.delete(starredMessages).where(and(eq(starredMessages.userId, me), eq(starredMessages.messageId, messageId)));
  }
  ctx.realtime.toUser(me, 'message:starred', { messageId, chatId: m.chatId, starred });
  return { starred };
}

export async function listStarred(ctx: AppContext, me: string) {
  const rows = await ctx.db
    .select({ m: messages })
    .from(starredMessages)
    .innerJoin(messages, eq(messages.id, starredMessages.messageId))
    .innerJoin(chatMembers, joinMine(me))
    .where(and(eq(starredMessages.userId, me), visibleTo(me), isNull(messages.deletedForEveryoneAt)))
    .orderBy(desc(starredMessages.createdAt));
  return hydrateMessages(ctx, me, rows.map((r) => r.m));
}

/** Forward up to 10 messages into up to 5 chats (each copy goes through the normal send rules). */
export async function forward(ctx: AppContext, me: string, messageIds: string[], chatIds: string[]) {
  const sources: MessageRow[] = [];
  for (const id of messageIds) sources.push(await visibleMessage(ctx, me, id));
  const out: MessageDTO[] = [];
  for (const chatId of chatIds) {
    for (const s of sources) {
      if (s.deletedForEveryoneAt || s.kind === 'system' || s.kind === 'poll') throw badRequest('not_forwardable', 'Polls, deleted and system messages can’t be forwarded');
      // the stored file is reused (no second upload); once it's been cleaned up the phone has to re-send it
      if (s.media && s.mediaPurgedAt) throw badRequest('media_expired', 'This file is no longer on the server — send it again from your phone');
      const { message } = await sendMessage(ctx, me, {
        chatId,
        clientMessageId: `fwd_${s.id.replace(/-/g, '')}_${chatId.replace(/-/g, '').slice(0, 20)}`,
        kind: s.kind as SendInput['kind'],
        text: s.text ?? undefined,
        media: s.media ?? undefined,
        forwarded: true,
      });
      out.push(message);
    }
  }
  return out;
}

/** Vote (single choice replaces; multiple choice sets the whole selection). Empty array retracts. */
export async function vote(ctx: AppContext, me: string, messageId: string, optionIds: string[]) {
  if (!ctx.config.e2ee.allowPlaintext) throw E2EE_REQUIRED();
  const m = await visibleMessage(ctx, me, messageId);
  if (m.kind !== 'poll' || m.deletedForEveryoneAt) throw badRequest('not_a_poll', 'This message isn’t a poll');
  await activeMembership(ctx.db, m.chatId, me);
  const [poll] = await ctx.db.select().from(polls).where(eq(polls.messageId, messageId));
  const options = await ctx.db.select({ id: pollOptions.id }).from(pollOptions).where(eq(pollOptions.messageId, messageId));
  const valid = new Set(options.map((o) => o.id));
  const chosen = [...new Set(optionIds)];
  if (chosen.some((id) => !valid.has(id))) throw badRequest('invalid_option', 'That option isn’t part of this poll');
  if (!poll.allowMultiple && chosen.length > 1) throw badRequest('single_choice', 'This poll allows one answer');
  await ctx.db.transaction(async (tx) => {
    await tx.delete(pollVotes).where(and(eq(pollVotes.messageId, messageId), eq(pollVotes.userId, me)));
    if (chosen.length) await tx.insert(pollVotes).values(chosen.map((optionId) => ({ messageId, optionId, userId: me })));
  });
  const [dto] = await hydrateMessages(ctx, me, [m]);
  ctx.realtime.toUsers(await activeMemberIds(ctx.db, m.chatId), 'poll:updated', { chatId: m.chatId, messageId, poll: dto.poll });
  return dto.poll!;
}

/** The server is a relay for end-to-end encrypted messages: it never accepts readable message text. */
const E2EE_REQUIRED = () => badRequest('e2ee_required', 'Messages are end-to-end encrypted — update Vaanio to send');
const SEND_CANCELLED = () => conflict('send_cancelled', 'This message was deleted before it was sent');
async function isCancelled(ctx: AppContext, me: string, clientMessageId: string) {
  const [row] = await ctx.db.select({ one: sql`1` }).from(cancelledSends).where(and(eq(cancelledSends.userId, me), eq(cancelledSends.clientMessageId, clientMessageId))).limit(1);
  return !!row;
}

/** Delete-before-send: the user deleted messages that were still queued / in flight on their phone. */
export async function cancelSends(ctx: AppContext, me: string, clientMessageIds: string[]) {
  const ids = [...new Set(clientMessageIds)];
  await ctx.db.insert(cancelledSends).values(ids.map((clientMessageId) => ({ userId: me, clientMessageId }))).onConflictDoNothing();
  const rows = await ctx.db
    .select({ id: messages.id, chatId: messages.chatId, deleted: messages.deletedForEveryoneAt })
    .from(messages)
    .where(and(eq(messages.senderId, me), inArray(messages.clientMessageId, ids)));
  const deleted: string[] = [];
  for (const m of rows) {
    if (m.deleted) continue;
    await ctx.db.transaction(async (tx) => {
      await tx.update(messages).set({ deletedForEveryoneAt: new Date(), text: null, media: null }).where(eq(messages.id, m.id));
      await tx.delete(messageReactions).where(eq(messageReactions.messageId, m.id));
    });
    ctx.realtime.toUsers(await activeMemberIds(ctx.db, m.chatId), 'message:deleted', { chatId: m.chatId, messageId: m.id, by: me });
    deleted.push(m.id);
  }
  return { cancelled: ids.length, deleted };
}

/** Background job: purge disappeared messages (their rows, reactions, receipts cascade). */
export async function purgeExpired(ctx: AppContext) {
  const r = await ctx.db.delete(messages).where(lt(messages.expiresAt, new Date())).returning({ id: messages.id, media: messages.media, purged: messages.mediaPurgedAt });
  // disappeared messages take their stored files with them (unless another message still uses the file)
  const keys = r.filter((x) => x.media?.key && !x.purged).map((x) => ({ key: x.media!.key!, mimeType: x.media!.mimeType }));
  if (keys.length) await cleanupMedia(ctx, { keys }).catch((e) => logger.warn('media cleanup failed', { err: (e as Error).message }));
  return r.length;
}

/** Typing fires constantly: cache each (user, chat) audience for a few seconds. */
const typingCache = new Map<string, { audience: string[]; exp: number }>();
export const typingAllowed = async (ctx: AppContext, me: string, chatId: string) => {
  const key = `${me}:${chatId}`;
  const hit = typingCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.audience;
  if (typingCache.size > 50_000) typingCache.clear();
  const audience = await typingAudience(ctx, me, chatId);
  typingCache.set(key, { audience, exp: Date.now() + 5_000 });
  return audience;
};

const typingAudience = async (ctx: AppContext, me: string, chatId: string) => {
  const { chat } = await activeMembership(ctx.db, chatId, me);
  let audience = (await activeMemberIds(ctx.db, chatId)).filter((id) => id !== me);
  if (chat.type === 'direct') {
    const blocked = await blockedBetween(ctx.db, me, audience);
    audience = audience.filter((id) => !blocked.has(id));
  }
  return audience;
};
