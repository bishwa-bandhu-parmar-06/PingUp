/** Vaanio database schema (Drizzle ORM, PostgreSQL). Run `npm run db:generate` after editing to produce a new SQL
 *  migration in ./drizzle. */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn, bigint, boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid, varchar,
} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

/** the Postgres enum the privacy columns used before 0018 (kept so old databases match) */
export const privacyLevel = pgEnum('privacy_level', ['everyone', 'contacts', 'nobody']);
export type PrivacyLevel = 'everyone' | 'contacts' | 'except' | 'nobody';
/** everyone's About until they write their own (the app has the same text in lib/aboutList) */
export const DEFAULT_ABOUT = 'Hey there! I am using Vaanio';
export type PrivacyListKey = 'lastSeen' | 'avatar' | 'about' | 'groups';
export const statusAudience = pgEnum('status_audience', ['contacts', 'except', 'only']);
export const otpPurpose = pgEnum('otp_purpose', ['login', 'reset', 'delete', 'verify_email', 'password', 'change_email', 'email_proof', 'two_step_email', 'two_step_reset', 'reauth']);
export const reportTarget = pgEnum('report_target', ['user', 'message', 'group']);
export const reportReason = pgEnum('report_reason', ['spam', 'harassment', 'hate', 'violence', 'sexual', 'child_safety', 'impersonation', 'scam', 'illegal', 'other']);
export const reportStatus = pgEnum('report_status', ['open', 'reviewing', 'actioned', 'dismissed']);
export const chatType = pgEnum('chat_type', ['direct', 'group']);
/** moderator: removes members, deletes messages, answers join requests; never changes settings or admins */
export const memberRole = pgEnum('member_role', ['member', 'admin', 'moderator']);
export const messageKind = pgEnum('message_kind', ['text', 'image', 'video', 'audio', 'document', 'poll', 'system']);
export const receiptStatus = pgEnum('receipt_status', ['delivered', 'read']);
export const callMedia = pgEnum('call_media', ['voice', 'video']);
export const callState = pgEnum('call_state', ['ringing', 'ongoing', 'ended', 'missed', 'declined', 'cancelled', 'busy']);

/* ------------------------------------------------------------------ */
/* Users & auth                                                        */
/* ------------------------------------------------------------------ */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 40 }).notNull(),
    /** lower-case, [a-z0-9._] */
    username: varchar('username', { length: 24 }).notNull(),
    /** lower-case */
    email: varchar('email', { length: 254 }).notNull(),
    /** E.164, e.g. +919876543210 — null until a Google sign-in user completes their profile */
    mobile: varchar('mobile', { length: 16 }),
    /** sha256(E.164 mobile), hex — what contact sync matches on (the app never uploads raw numbers) */
    mobileHash: varchar('mobile_hash', { length: 64 }),
    /** null for Google-only accounts (they can still add one via "forgot password") */
    passwordHash: text('password_hash'),
    /** Google account id (`sub`) when signed in with Google */
    googleId: varchar('google_id', { length: 64 }),
    /** When the owner proved this email address (an emailed OTP, or Google with email_verified). Null = only
     *  claimed at signup. */
    emailVerifiedAt: ts('email_verified_at'),
    about: varchar('about', { length: 139 }).notNull().default(DEFAULT_ABOUT),
    avatarUrl: text('avatar_url'),
    lastSeenAt: ts('last_seen_at'),
    /** Settings › Privacy. 'except' = my contacts except the people in privacy_exceptions for that setting. */
    privacyLastSeen: varchar('privacy_last_seen', { length: 16 }).notNull().default('contacts').$type<PrivacyLevel>(),
    privacyAvatar: varchar('privacy_avatar', { length: 16 }).notNull().default('everyone').$type<PrivacyLevel>(),
    privacyAbout: varchar('privacy_about', { length: 16 }).notNull().default('contacts').$type<PrivacyLevel>(),
    /** who can see when I'm online: everyone, or the same people as my last seen */
    privacyOnline: varchar('privacy_online', { length: 16 }).notNull().default('everyone').$type<'everyone' | 'same'>(),
    /** who can add me to groups (others get an invite instead) */
    privacyGroups: varchar('privacy_groups', { length: 16 }).notNull().default('everyone').$type<'everyone' | 'contacts' | 'except'>(),
    readReceipts: boolean('read_receipts').notNull().default(true),
    statusAudience: statusAudience('status_audience').notNull().default('contacts'),
    keepArchived: boolean('keep_archived').notNull().default(true),
    /** Default disappearing timer (seconds) for new chats I start; 0 = off */
    defaultDisappearingSeconds: integer('default_disappearing_seconds').notNull().default(0),
    /** Bumped on password change → all access tokens issued before become invalid */
    tokenVersion: integer('token_version').notNull().default(0),
    /** DPDP Act s.6(10) — proof of consent: which Terms / Privacy Policy version the user accepted, when, and when
     *  they confirmed they meet the minimum age. */
    termsVersion: varchar('terms_version', { length: 16 }),
    termsAcceptedAt: ts('terms_accepted_at'),
    ageConfirmedAt: ts('age_confirmed_at'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // usernames are unique; the DB also refuses any that isn't already lower-case / well-formed (0017),
    // so "Ravi" and "ravi" can never be two accounts, whatever code path writes the row
    uniqueIndex('users_username_uq').on(t.username),
    uniqueIndex('users_email_uq').on(t.email),
    uniqueIndex('users_mobile_uq').on(t.mobile),
    uniqueIndex('users_mobile_hash_uq').on(t.mobileHash),
    uniqueIndex('users_google_id_uq').on(t.googleId),
    index('users_name_idx').on(sql`lower(${t.name})`),
    index('users_email_lower_idx').on(sql`lower(${t.email})`),
    index('users_username_prefix_idx').on(t.username.op('varchar_pattern_ops')),
    // 0022 also adds users_name_trgm_idx (part of a name) where the pg_trgm extension exists
  ],
);

/** One row per signed-in device. Refresh tokens rotate; a family id ties a device's chain together. */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    /** SHA-256 of the opaque refresh token (the raw token never touches the DB) */
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    deviceName: varchar('device_name', { length: 80 }),
    platform: varchar('platform', { length: 16 }),
    pushToken: text('push_token'),
    createdAt: createdAt(),
    lastUsedAt: ts('last_used_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    /** why the device was signed out (e.g. 'signed_in_elsewhere'); null for rotation / plain logout */
    revokeReason: varchar('revoke_reason', { length: 32 }),
    /** set when rotated: the token that replaced this one */
    rotatedAt: ts('rotated_at'),
  },
  (t) => [uniqueIndex('sessions_token_hash_uq').on(t.tokenHash), index('sessions_user_idx').on(t.userId), index('sessions_family_idx').on(t.familyId)],
);

export const otps = pgTable(
  'otps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    purpose: otpPurpose('purpose').notNull(),
    /** HMAC-SHA256(secret, id:code) — codes are never stored in clear */
    codeHash: varchar('code_hash', { length: 64 }).notNull(),
    attempts: smallint('attempts').notNull().default(0),
    expiresAt: ts('expires_at').notNull(),
    consumedAt: ts('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('otps_user_purpose_idx').on(t.userId, t.purpose, t.createdAt)],
);

export const blocks = pgTable(
  'blocks',
  {
    blockerId: uuid('blocker_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    blockedId: uuid('blocked_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), index('blocks_blocked_idx').on(t.blockedId)],
);

/* ------------------------------------------------------------------ */
/* Chats                                                               */
/* ------------------------------------------------------------------ */
export const chats = pgTable(
  'chats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: chatType('type').notNull(),
    /** direct chats: "<smallerUserId>:<largerUserId>" so a pair can only ever have one chat */
    directKey: varchar('direct_key', { length: 80 }),
    title: varchar('title', { length: 50 }),
    description: varchar('description', { length: 512 }),
    avatarUrl: text('avatar_url'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    inviteCode: varchar('invite_code', { length: 24 }),
    adminOnlyMessages: boolean('admin_only_messages').notNull().default(false),
    /** "Message yourself": a direct chat with one member (directKey "self:<userId>") */
    isSelf: boolean('is_self').notNull().default(false),
    adminOnlyEdit: boolean('admin_only_edit').notNull().default(true),
    /** Group permissions › Add new members: false = everyone, true = only admins */
    adminOnlyAdd: boolean('admin_only_add').notNull().default(false),
    /** Group permissions › Share group invite (link / QR): true = only admins */
    adminOnlyInvite: boolean('admin_only_invite').notNull().default(true),
    /** Group permissions › Require admin approval: people joining by invite wait for an admin */
    approvalRequired: boolean('approval_required').notNull().default(false),
    /** false = created without a name: phones show the members' names until someone names it */
    named: boolean('named').notNull().default(true),
    disappearingSeconds: integer('disappearing_seconds').notNull().default(0),
    /** group slow mode: seconds a non-admin waits between messages (0 = off) */
    slowModeSeconds: integer('slow_mode_seconds').notNull().default(0),
    /** the community this group belongs to (its announcement group or a linked group) */
    communityId: uuid('community_id').references((): AnyPgColumn => communities.id, { onDelete: 'set null' }),
    lastMessageAt: ts('last_message_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('chats_direct_key_uq').on(t.directKey), uniqueIndex('chats_invite_code_uq').on(t.inviteCode), index('chats_created_by_idx').on(t.createdBy),
    index('chats_community_idx').on(t.communityId),
  ],
);

/** Communities: an announcement group plus up to 50 linked groups. Members and admins are the announcement group's. */
export const communities = pgTable(
  'communities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 50 }).notNull(),
    description: varchar('description', { length: 512 }),
    avatarUrl: text('avatar_url'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    announcementChatId: uuid('announcement_chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
    inviteCode: varchar('invite_code', { length: 24 }).notNull(),
    /** who can link groups: true = community admins only, false = any member who admins the group */
    adminOnlyAddGroups: boolean('admin_only_add_groups').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('communities_announcement_uq').on(t.announcementChatId), uniqueIndex('communities_invite_code_uq').on(t.inviteCode),
    index('communities_created_by_idx').on(t.createdBy),
  ],
);

/** Membership + every per-user list flag (pin, mute, archive, unread, clear/delete markers). */
export const chatMembers = pgTable(
  'chat_members',
  {
    chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: memberRole('role').notNull().default('member'),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    /** set when the user exits/is removed — row kept so history stays readable */
    leftAt: ts('left_at'),
    pinnedAt: ts('pinned_at'),
    /** null = not muted; far-future date = "always" */
    mutedUntil: ts('muted_until'),
    archived: boolean('archived').notNull().default(false),
    markedUnread: boolean('marked_unread').notNull().default(false),
    favorite: boolean('favorite').notNull().default(false),
    /** "Clear chat": messages created at/before this are hidden for this user */
    clearedAt: ts('cleared_at'),
    /** "Delete chat": hidden from the list until a newer message arrives (and history before it is cleared) */
    deletedAt: ts('deleted_at'),
    lastReadAt: ts('last_read_at'),
    /** direct chats: when this user first opened the chat themself or wrote in it. Null = only the other
     *  person did, so they are not this user's contact (see contactIdsOf) */
    engagedAt: ts('engaged_at'),
    /** group "member tag" the member set for themselves (e.g. "Sweety", "Mom"), shown next to their name */
    memberTag: varchar('member_tag', { length: 30 }),
    /** slow mode: when this member's last message went out, and its id (a resend of it isn't a new message) */
    slowSentAt: ts('slow_sent_at'),
    slowMessageId: varchar('slow_message_id', { length: 80 }),
    /** direct chats: false = a message request (a stranger wrote first); pushes stay quiet until accepted */
    accepted: boolean('accepted').notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.userId] }), index('chat_members_user_idx').on(t.userId)],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id').references(() => users.id, { onDelete: 'set null' }),
    /** Client-generated id → sending the same queued message twice is a no-op */
    clientMessageId: varchar('client_message_id', { length: 64 }),
    kind: messageKind('kind').notNull().default('text'),
    text: text('text'),
    media: jsonb('media').$type<{ url: string; key?: string; mimeType: string; size: number; width?: number; height?: number; durationSec?: number; fileName?: string }>(),
    replyToId: uuid('reply_to_id'),
    /** status replies/reactions quote a status instead of a message */
    replyToStatusId: uuid('reply_to_status_id'),
    forwarded: boolean('forwarded').notNull().default(false),
    /** the file was deleted from cloud storage (everyone downloaded it, TTL, or deleted for everyone) */
    mediaPurgedAt: ts('media_purged_at'),
    editedAt: ts('edited_at'),
    deletedForEveryoneAt: ts('deleted_for_everyone_at'),
    expiresAt: ts('expires_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('messages_chat_created_idx').on(t.chatId, t.createdAt),
    uniqueIndex('messages_sender_client_uq').on(t.senderId, t.clientMessageId),
    index('messages_expires_idx').on(t.expiresAt),
  ],
);

/** Every About text a user has set (WhatsApp's "Select About" list): one row per distinct text, bumped to the top
 *  when reused. Only the owner ever reads it. */
export const aboutHistory = pgTable(
  'user_about_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    text: varchar('text', { length: 200 }).notNull(),
    usedAt: ts('used_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('user_about_history_uq').on(t.userId, t.text), index('user_about_history_recent').on(t.userId, t.usedAt)],
);

/** "I have this message's file on my phone" — once every recipient has it, the cloud copy is deleted. */
export const mediaDownloads = pgTable(
  'media_downloads',
  {
    messageId: uuid('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    downloadedAt: ts('downloaded_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] }), index('media_downloads_user_idx').on(t.userId)],
);

/** Per-recipient delivery state. Only ever moves forward (delivered → read). */
export const messageReceipts = pgTable(
  'message_receipts',
  {
    messageId: uuid('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    status: receiptStatus('status').notNull(),
    deliveredAt: ts('delivered_at').notNull().defaultNow(),
    readAt: ts('read_at'),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] }), index('message_receipts_user_idx').on(t.userId)],
);

export const messageReactions = pgTable(
  'message_reactions',
  {
    messageId: uuid('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    emoji: varchar('emoji', { length: 16 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] }), index('message_reactions_user_idx').on(t.userId)],
);

/** "Delete for me" */
export const messageHides = pgTable(
  'message_hides',
  {
    messageId: uuid('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] }), index('message_hides_user_idx').on(t.userId)],
);

export const starredMessages = pgTable(
  'starred_messages',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id').notNull().references(() => messages.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.messageId] }), index('starred_messages_message_idx').on(t.messageId)],
);

export const polls = pgTable('polls', {
  messageId: uuid('message_id').primaryKey().references(() => messages.id, { onDelete: 'cascade' }),
  question: varchar('question', { length: 255 }).notNull(),
  allowMultiple: boolean('allow_multiple').notNull().default(false),
});

export const pollOptions = pgTable(
  'poll_options',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id').notNull().references(() => polls.messageId, { onDelete: 'cascade' }),
    text: varchar('text', { length: 100 }).notNull(),
    position: smallint('position').notNull(),
  },
  (t) => [index('poll_options_message_idx').on(t.messageId)],
);

export const pollVotes = pgTable(
  'poll_votes',
  {
    messageId: uuid('message_id').notNull().references(() => polls.messageId, { onDelete: 'cascade' }),
    optionId: uuid('option_id').notNull().references(() => pollOptions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.optionId] }), index('poll_votes_user_idx').on(t.userId), index('poll_votes_option_idx').on(t.optionId)],
);

/* ------------------------------------------------------------------ */
/* Status (24 h stories)                                               */
/* ------------------------------------------------------------------ */
export interface StatusMusic { url: string; key?: string; mimeType: string; size: number; title: string; artist?: string; startSec: number; durationSec: number }

export const statuses = pgTable(
  'statuses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 8 }).notNull().$type<'text' | 'image' | 'video' | 'voice'>(),
    text: varchar('text', { length: 700 }),
    caption: varchar('caption', { length: 1024 }),
    /** durationSec: video and voice statuses (the viewer times its progress bar by it) */
    media: jsonb('media').$type<{ url: string; key?: string; mimeType: string; size: number; durationSec?: number }>(),
    background: varchar('background', { length: 16 }),
    /** text statuses: one of STATUS_FONTS (validators/status.ts) */
    font: varchar('font', { length: 16 }),
    /** text statuses: gradient + alignment (validators/status.ts → statusStyleSchema) */
    style: jsonb('style').$type<StatusStyle>(),
    /** who may see this one: all my status audience, or only my close friends */
    audience: varchar('audience', { length: 16 }).notNull().default('contacts').$type<'contacts' | 'close_friends'>(),
    /** who could see it when it was posted (snapshot): later privacy changes don't widen or narrow it. Null on older rows. */
    viewers: jsonb('viewers').$type<string[]>(),
    /** people mentioned (@) in it — each could see it when it was posted */
    mentions: jsonb('mentions').$type<string[]>(),
    /** a song on a photo / text / video status: the audio file and the part of it that plays */
    music: jsonb('music').$type<StatusMusic>(),
    /** video statuses: stickers, text and drawing as a see-through PNG drawn over the video */
    overlay: jsonb('overlay').$type<{ url: string; key?: string; mimeType: string; size: number }>(),
    /** viewers may share it (forward it in a chat or add it to their own status) */
    allowShare: boolean('allow_share').notNull().default(false),
    /** the phone's id for this post: sending it again returns the first one */
    clientId: varchar('client_id', { length: 64 }),
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('statuses_user_client_uq').on(t.userId, t.clientId), index('statuses_user_idx').on(t.userId, t.createdAt), index('statuses_expires_idx').on(t.expiresAt)],
);

export interface StatusStyle { gradient?: [string, string]; align?: 'left' | 'center' | 'right' }

/** A status waiting to be posted at `publishAt`; `payload` is the checked POST /statuses body. Audience is worked out at publish time. */
export const scheduledStatuses = pgTable(
  'scheduled_statuses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    payload: jsonb('payload').notNull().$type<Record<string, unknown>>(),
    publishAt: ts('publish_at').notNull(),
    clientId: varchar('client_id', { length: 64 }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('scheduled_statuses_user_client_uq').on(t.userId, t.clientId), index('scheduled_statuses_publish_idx').on(t.publishAt)],
);
export type ScheduledStatus = typeof scheduledStatuses.$inferSelect;

/** Users in my "except" / "only share with" list (meaning depends on users.status_audience). */
export const statusAudienceList = pgTable(
  'status_audience_list',
  {
    ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** which list: "My contacts except…" or "Only share with…" (both are kept; users.status_audience picks one) */
    kind: varchar('kind', { length: 8 }).notNull().default('except').$type<'except' | 'only'>(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.userId, t.kind] }), index('status_audience_list_user_idx').on(t.userId)],
);

/** "My contacts except…" lists of Settings › Privacy, one per setting. */
export const privacyExceptions = pgTable(
  'privacy_exceptions',
  {
    ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    setting: varchar('setting', { length: 16 }).notNull().$type<PrivacyListKey>(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.setting, t.userId] }), index('privacy_exceptions_user_idx').on(t.userId)],
);

/** My close friends: who sees the statuses I post to "Close friends". */
export const statusCloseFriends = pgTable(
  'status_close_friends',
  {
    ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.userId] }), index('status_close_friends_user_idx').on(t.userId)],
);

export const statusViews = pgTable(
  'status_views',
  {
    statusId: uuid('status_id').notNull().references(() => statuses.id, { onDelete: 'cascade' }),
    viewerId: uuid('viewer_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    viewedAt: ts('viewed_at').notNull().defaultNow(),
    /** like (❤️) or any emoji reaction; null = just viewed */
    reaction: varchar('reaction', { length: 16 }),
    reactedAt: ts('reacted_at'),
  },
  (t) => [primaryKey({ columns: [t.statusId, t.viewerId] }), index('status_views_viewer_idx').on(t.viewerId)],
);

export const statusMutes = pgTable(
  'status_mutes',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    mutedUserId: uuid('muted_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.mutedUserId] }), index('status_mutes_muted_idx').on(t.mutedUserId)],
);

/* ------------------------------------------------------------------ */
/* Calls                                                               */
/* ------------------------------------------------------------------ */
export const calls = pgTable(
  'calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    callerId: uuid('caller_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    chatId: uuid('chat_id').references(() => chats.id, { onDelete: 'set null' }),
    media: callMedia('media').notNull(),
    isGroup: boolean('is_group').notNull().default(false),
    state: callState('state').notNull().default('ringing'),
    startedAt: ts('started_at').notNull().defaultNow(),
    answeredAt: ts('answered_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [index('calls_caller_idx').on(t.callerId, t.startedAt), index('calls_chat_idx').on(t.chatId)],
);

export const callParticipants = pgTable(
  'call_participants',
  {
    callId: uuid('call_id').notNull().references(() => calls.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    joinedAt: ts('joined_at'),
    leftAt: ts('left_at'),
    /** removed from this person's own call log; everyone else keeps the call */
    hiddenAt: ts('hidden_at'),
  },
  (t) => [primaryKey({ columns: [t.callId, t.userId] }), index('call_participants_user_idx').on(t.userId)],
);

/** Sends the user cancelled (deleted a queued message) before the server saw them. */
export const cancelledSends = pgTable(
  'cancelled_sends',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    clientMessageId: varchar('client_message_id', { length: 64 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.clientMessageId] }), index('cancelled_sends_created_idx').on(t.createdAt)],
);

/* ------------------------------------------------------------------ */
/* End-to-end encryption: public keys + an opaque relay queue          */
/* The server never holds a private key, a session or any plaintext.   */
/* ------------------------------------------------------------------ */

/** A user's current public identity key + signed pre-key (one active device per account). */
export const identityKeys = pgTable('identity_keys', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  registrationId: integer('registration_id').notNull(),
  /** Ed25519 public key, base64 */
  identityKey: varchar('identity_key', { length: 64 }).notNull(),
  signedPreKeyId: integer('signed_pre_key_id').notNull(),
  signedPreKey: varchar('signed_pre_key', { length: 64 }).notNull(),
  signedPreKeySig: varchar('signed_pre_key_sig', { length: 128 }).notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** One-time pre-keys (public halves). Each is handed out once, then deleted. */
export const oneTimePreKeys = pgTable(
  'one_time_pre_keys',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    keyId: integer('key_id').notNull(),
    publicKey: varchar('public_key', { length: 64 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.keyId] })],
);

/** Store-and-forward relay: ciphertext waiting for its recipient. Deleted the moment the recipient's phone ACKs it
 *  (after decrypting and saving it locally); anything undelivered expires after 30 days. */
export const pendingMessages = pgTable(
  'pending_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** delivery order per recipient */
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
    /** the sender's message id (same for every recipient of one message) */
    messageId: varchar('message_id', { length: 80 }).notNull(),
    senderId: uuid('sender_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    recipientId: uuid('recipient_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
    /** 'prekey' | 'msg' | 'group' — how to decrypt, not what it says */
    type: varchar('type', { length: 8 }).notNull().$type<'prekey' | 'msg' | 'group'>(),
    /** opaque ciphertext envelope */
    body: text('body').notNull(),
    /** a notification still owed for this one; null = already sent, or none needed (receipts, edits) */
    pushKind: varchar('push_kind', { length: 8 }).$type<'message' | 'reaction' | 'everyone'>(),
    /** the recipient's phone got the push (✓✓ before the app could decrypt it) */
    deliveredAt: ts('delivered_at'),
    /** passed the group's "only admins can send" / slow mode check when it was sent (never set on a control) */
    checked: boolean('checked').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pending_messages_recipient_msg_uq').on(t.recipientId, t.senderId, t.messageId),
    index('pending_messages_recipient_seq_idx').on(t.recipientId, t.seq),
    index('pending_messages_created_idx').on(t.createdAt),
    index('pending_messages_sender_delivered_idx').on(t.senderId).where(sql`${t.deliveredAt} is not null`),
  ],
);

/** Encrypted attachments (.enc blobs) in cloud storage, and who still has to download each one. */
export const relayMedia = pgTable(
  'relay_media',
  {
    key: varchar('key', { length: 300 }).primaryKey(),
    uploaderId: uuid('uploader_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    purgedAt: ts('purged_at'),
  },
  (t) => [index('relay_media_created_idx').on(t.createdAt), index('relay_media_uploader_idx').on(t.uploaderId)],
);
export const relayMediaRecipients = pgTable(
  'relay_media_recipients',
  {
    key: varchar('key', { length: 300 }).notNull().references(() => relayMedia.key, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    downloadedAt: ts('downloaded_at'),
  },
  (t) => [primaryKey({ columns: [t.key, t.userId] }), index('relay_media_recipients_user_idx').on(t.userId)],
);

/* ------------------------------------------------------------------ */
/* Trust & safety: abuse reports (IT Rules 2021 grievance mechanism)    */
/* ------------------------------------------------------------------ */

/** A message the reporter chose to attach — decrypted on *their* phone and sent by them (E2EE stays intact). */
export interface ReportEvidence { messageId: string; senderId: string | null; sentAt: string; kind: string; text?: string; fileName?: string }

/** Reports of users, messages or groups. The server can't read chats, so the evidence is only what the reporter
 *  attached. */
export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** short public reference shown to the reporter, e.g. PU-7K3QX9 */
    reference: varchar('reference', { length: 12 }).notNull(),
    reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
    targetType: reportTarget('target_type').notNull(),
    targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'set null' }),
    chatId: uuid('chat_id').references(() => chats.id, { onDelete: 'set null' }),
    messageId: varchar('message_id', { length: 80 }),
    reason: reportReason('reason').notNull(),
    details: varchar('details', { length: 1000 }),
    evidence: jsonb('evidence').$type<ReportEvidence[]>().notNull().default([]),
    status: reportStatus('status').notNull().default('open'),
    resolutionNote: varchar('resolution_note', { length: 1000 }),
    createdAt: createdAt(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [
    uniqueIndex('reports_reference_uq').on(t.reference),
    index('reports_status_created_idx').on(t.status, t.createdAt),
    index('reports_target_user_idx').on(t.targetUserId),
    index('reports_reporter_idx').on(t.reporterId, t.createdAt),
    index('reports_chat_idx').on(t.chatId),
  ],
);

export type User = typeof users.$inferSelect;
export type Chat = typeof chats.$inferSelect;
export type Community = typeof communities.$inferSelect;
export type ChatMember = typeof chatMembers.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Call = typeof calls.$inferSelect;
export type Status = typeof statuses.$inferSelect;

/** "Require admin approval": people who opened a group's invite and are waiting for an admin. */
export const groupJoinRequests = pgTable(
  'group_join_requests',
  {
    chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.userId] }), index('group_join_requests_user_idx').on(t.userId)],
);

/** "New call link": a reusable link anyone with Vaanio can open to join (or ask to join) a call. */
export const callLinks = pgTable(
  'call_links',
  {
    code: varchar('code', { length: 24 }).primaryKey(),
    creatorId: uuid('creator_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    media: callMedia('media').notNull().default('video'),
    /** "Require approval to join call": the creator admits each person */
    requireApproval: boolean('require_approval').notNull().default(false),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('call_links_creator_idx').on(t.creatorId)],
);

/** "Schedule call" / Events: a call at a set time with a link, guests and a reminder. */
export const callEvents = pgTable(
  'call_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    hostId: uuid('host_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 100 }).notNull(),
    description: varchar('description', { length: 1024 }),
    /** a Vaanio-uploaded photo, or a built-in cover "preset:<name>" */
    cover: text('cover'),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    linkCode: varchar('link_code', { length: 24 }).notNull().references(() => callLinks.code, { onDelete: 'cascade' }),
    reminderMinutes: integer('reminder_minutes'),
    cancelledAt: ts('cancelled_at'),
    createdAt: createdAt(),
  },
  (t) => [index('call_events_host_idx').on(t.hostId, t.startsAt), index('call_events_link_idx').on(t.linkCode)],
);

export const callEventGuests = pgTable(
  'call_event_guests',
  {
    eventId: uuid('event_id').notNull().references(() => callEvents.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** null = no answer yet */
    going: boolean('going'),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index('call_event_guests_user_idx').on(t.userId)],
);

/** Password-login lockouts (services/loginGuard.ts), keyed by a hash of the identifier so they survive restarts. */
export const loginLockouts = pgTable('login_lockouts', {
  keyHash: varchar('key_hash', { length: 64 }).primaryKey(),
  failures: integer('failures').notNull(),
  firstAt: ts('first_at').notNull(),
  lockedUntil: ts('locked_until'),
});

/** Opt-in crash reports from phones (scrubbed there: error name, stack frames, versions, model). Kept 30 days. */
export const crashReports = pgTable(
  'crash_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 24 }).notNull(),
    errorName: varchar('error_name', { length: 200 }).notNull(),
    frames: jsonb('frames').notNull().$type<string[]>(),
    appVersion: varchar('app_version', { length: 40 }).notNull(),
    osVersion: varchar('os_version', { length: 40 }).notNull(),
    deviceModel: varchar('device_model', { length: 80 }).notNull(),
    happenedAt: ts('happened_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('crash_reports_created_idx').on(t.createdAt), index('crash_reports_user_idx').on(t.userId)],
);

/** Two-step verification PIN (services/twoStep.service.ts): argon2id hash only, never the PIN. */
export const twoStepPins = pgTable('two_step_pins', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  pinHash: text('pin_hash').notNull(),
  /** optional recovery address for "Forgot PIN"; used only once verified */
  recoveryEmail: varchar('recovery_email', { length: 254 }),
  recoveryEmailVerifiedAt: ts('recovery_email_verified_at'),
  /** wrong PINs since the last lockout or success, and lockouts so far (each one waits longer) */
  failures: smallint('failures').notNull().default(0),
  lockouts: smallint('lockouts').notNull().default(0),
  lockedUntil: ts('locked_until'),
  /** the same for the signed-in owner's own PIN checks, so sign-in guesses can't lock their settings */
  ownerFailures: smallint('owner_failures').notNull().default(0),
  ownerLockouts: smallint('owner_lockouts').notNull().default(0),
  ownerLockedUntil: ts('owner_locked_until'),
  /** "Forgot PIN" without a recovery email: the PIN is removed 7 days after this */
  resetRequestedAt: ts('reset_requested_at'),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Passkeys (WebAuthn): the public key and its counter only. */
export const passkeys = pgTable(
  'passkeys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** base64url credential id */
    credentialId: varchar('credential_id', { length: 1024 }).notNull(),
    /** base64url COSE public key */
    publicKey: text('public_key').notNull(),
    counter: bigint('counter', { mode: 'number' }).notNull().default(0),
    transports: jsonb('transports').$type<string[]>(),
    name: varchar('name', { length: 64 }).notNull(),
    backedUp: boolean('backed_up').notNull().default(false),
    createdAt: createdAt(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [uniqueIndex('passkeys_credential_uq').on(t.credentialId), index('passkeys_user_idx').on(t.userId)],
);

/** One-time WebAuthn challenges (a few minutes each). */
export const webauthnChallenges = pgTable(
  'webauthn_challenges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    purpose: varchar('purpose', { length: 16 }).notNull().$type<'register' | 'login'>(),
    challenge: varchar('challenge', { length: 128 }).notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('webauthn_challenges_expires_idx').on(t.expiresAt)],
);

/** Scheduled messages: ciphertext envelopes encrypted on the phone, relayed at `sendAt`. The body goes once released. */
export const scheduledMessages = pgTable(
  'scheduled_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    senderId: uuid('sender_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
    messageId: varchar('message_id', { length: 80 }).notNull(),
    sendAt: ts('send_at').notNull(),
    /** the relay:send input (envelopes, shared group ciphertext, media keys); emptied once released */
    input: jsonb('input').notNull(),
    state: varchar('state', { length: 10 }).notNull().default('scheduled').$type<'scheduled' | 'sending' | 'sent' | 'failed' | 'cancelled'>(),
    error: varchar('error', { length: 40 }),
    releasedAt: ts('released_at'),
    /** when a server claimed it for sending: a claim older than 5 minutes is retried */
    claimedAt: ts('claimed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('scheduled_messages_sender_msg_uq').on(t.senderId, t.messageId),
    index('scheduled_messages_due_idx').on(t.state, t.sendAt),
    index('scheduled_messages_chat_idx').on(t.chatId),
  ],
);
