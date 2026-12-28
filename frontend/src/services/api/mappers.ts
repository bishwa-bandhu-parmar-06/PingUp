/** Server DTOs (backend/src/services/*.service.ts) → the app's domain types (src/data/types.ts). Pure functions: no
 *  React Native, no globals — unit-tested in tests/live.test.ts. */
import { savedNameOf } from '@/data/people';
import type { Chat, Message, MessageKind, MessageStatus, MyStatusItem, Person, Poll, Reaction, StatusItem, StatusUpdate, StatusViewer } from '@/data/types';
import { isTimerNotice } from '@/lib/disappearing';
import { groupInviteUrl } from '@/lib/profileLink';
import { cleanStatusStyle } from '@/lib/statusStyle';
import { getLocale, t } from '@/i18n/core';
import { clockTime as localClock, fmtDate, longDate, mediumDate, weekdayLong } from '@/i18n/format';

/* ---------- DTO shapes (subset of what the API returns) ---------- */
export interface PublicUserDTO {
  id: string;
  name: string;
  username: string;
  about: string | null;
  avatarUrl: string | null;
  online?: boolean | null;
  lastSeenAt?: string | null;
}
export interface MessageDTO {
  id: string;
  chatId: string;
  senderId: string | null;
  clientMessageId: string | null;
  kind: 'text' | 'image' | 'video' | 'audio' | 'document' | 'poll' | 'system';
  text: string | null;
  media: { url: string; key?: string; mimeType: string; size: number; width?: number; height?: number; durationSec?: number; fileName?: string; expired?: boolean } | null;
  forwarded: boolean;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  expiresAt: string | null;
  replyTo: { id: string; senderId: string | null; kind: MessageDTO['kind']; text: string | null; deleted: boolean } | null;
  statusReply: { statusId: string; ownerId: string; preview: string } | null;
  reactions: { emoji: string; count: number; userIds: string[] }[];
  starred: boolean;
  status?: 'sent' | 'delivered' | 'read';
  poll?: { question: string; allowMultiple: boolean; options: { id: string; text: string; votes: number; voterIds: string[] }[] };
}
export interface ChatDTO {
  id: string;
  type: 'direct' | 'group';
  isSelf?: boolean;
  title: string;
  avatarUrl: string | null;
  description: string | null;
  peer: PublicUserDTO | null;
  memberCount: number;
  role: 'member' | 'admin' | 'moderator';
  left: boolean;
  pinned: boolean;
  muted: boolean;
  archived: boolean;
  markedUnread: boolean;
  favorite: boolean;
  unreadCount: number;
  lastMessage: MessageDTO | null;
  lastActivityAt: string;
  disappearingSeconds: number;
  communityId?: string | null;
  announcement?: boolean;
}
export interface GroupInfoDTO {
  id: string;
  title: string;
  description: string | null;
  createdBy: string | null;
  createdAt: string;
  inviteCode: string | null;
  myRole: 'member' | 'admin' | 'moderator';
  left: boolean;
  members: { user: PublicUserDTO; role: 'member' | 'admin' | 'moderator'; joinedAt: string; tag?: string | null }[];
  adminOnlyMessages?: boolean;
  adminOnlyEdit?: boolean;
  adminOnlyAdd?: boolean;
  adminOnlyInvite?: boolean;
  approvalRequired?: boolean;
  slowModeSeconds?: number;
  named?: boolean;
  disappearingSeconds?: number;
  requests?: { user: PublicUserDTO; createdAt: string }[];
  community?: { id: string; name: string; announcement: boolean } | null;
}

/* ---------- helpers ---------- */
export const asMe = (id: string | null | undefined, myId: string) => (id && id === myId ? 'me' : id ?? 'system');

const DAY = 86_400_000;
const startOfDay = (ts: number) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Chat-list style stamp: "9:41" today, "Yesterday", weekday this week, else "19/12/26". */
/** Clock time like WhatsApp: "9:05 am", "10:42 pm". */
export function clockTime(ts: number): string {
  return localClock(ts);
}

export function formatStamp(ts: number, now: number): string {
  const d = new Date(ts);
  const today = startOfDay(now);
  if (ts >= today) return clockTime(ts);
  if (ts >= today - DAY) return t('common.yesterday');
  if (ts >= today - 6 * DAY) return weekdayLong(ts);
  if (getLocale() !== 'en') return fmtDate(d, { day: '2-digit', month: '2-digit', year: '2-digit' });
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(-2)}`;
}

/** Divider label for a message day: "Today", "Yesterday", or "19 December 2026". */
export function dayLabelFor(ts: number, now: number): string {
  const today = startOfDay(now);
  if (ts >= today) return t('common.today');
  if (ts >= today - DAY) return t('common.yesterday');
  return longDate(ts);
}

/** Photo viewer: "Just now", "Today, 5:42 pm", "Yesterday, 8:10 pm", "12 March 2026, 9:00 am". */
export function viewerTime(ts: number, now: number) {
  if (now - ts >= 0 && now - ts < 60_000) return t('common.justNow');
  return t('chat.dayAndTime', { day: dayLabelFor(ts, now), time: clockTime(ts) });
}

/** Put a day divider on the first message of each day (server-sourced lists). */
export function labelDays(list: Message[], now: number): Message[] {
  let prevDay = -1;
  return list.map((m) => {
    if (!m.server) return m;
    const day = startOfDay(m.createdAt);
    const label = day !== prevDay ? dayLabelFor(m.createdAt, now) : undefined;
    prevDay = day;
    return m.dayLabel === label ? m : { ...m, dayLabel: label };
  });
}

/** The people a call event carries (caller, participants). Bare ids (a signal's `from`) aren't people. */
export function eventPeople(p: Record<string, unknown>): PublicUserDTO[] {
  const all = [p.from, p.user, ...(Array.isArray(p.participants) ? p.participants : []), ...(Array.isArray(p.people) ? p.people : [])];
  return all.filter((u): u is PublicUserDTO => !!u && typeof u === 'object' && typeof (u as { id?: unknown }).id === 'string');
}

export function toPerson(u: PublicUserDTO): Partial<Person> & { id: string } {
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    about: u.about ?? '',
    avatarUrl: u.avatarUrl,
    online: !!u.online,
    lastSeenAt: u.lastSeenAt ? Date.parse(u.lastSeenAt) : undefined,
  };
}

const KIND: Record<MessageDTO['kind'], MessageKind> = {
  text: 'text', image: 'image', video: 'video', audio: 'voice', document: 'document', poll: 'poll', system: 'system',
};

function bodyText(m: Pick<MessageDTO, 'kind' | 'text' | 'media'>): string | undefined {
  if (m.kind === 'video') return `🎥 ${t('common.video')}${m.text ? ` · ${m.text}` : ''}`;
  if (m.kind === 'document') return m.text ?? undefined; // the file card shows the name
  if (m.kind === 'image') return undefined; // shown as caption
  return m.text ?? undefined;
}

export function toReactions(list: MessageDTO['reactions'], myId: string): Reaction[] {
  return list.map((r) => {
    const userIds = r.userIds.map((u) => asMe(u, myId));
    return { emoji: r.emoji, count: userIds.length, mine: userIds.includes('me'), userIds };
  });
}

export function toPoll(p: NonNullable<MessageDTO['poll']>, myId: string): Poll {
  const options = p.options.map((o) => ({ id: o.id, text: o.text, votes: o.votes, voters: o.voterIds.map((v) => asMe(v, myId)) }));
  return { question: p.question, options, myVote: options.find((o) => o.voters.includes('me'))?.id, multi: p.allowMultiple || undefined };
}

export function toMessage(m: MessageDTO, myId: string): Message {
  const senderId = asMe(m.senderId, myId);
  const kind = KIND[m.kind];
  const base: Message = {
    id: m.id,
    chatId: m.chatId,
    senderId: kind === 'system' ? 'system' : senderId,
    kind,
    createdAt: Date.parse(m.createdAt),
    server: true,
  };
  if (kind !== 'system' && m.expiresAt) base.expiresAt = Date.parse(m.expiresAt) || undefined;
  if (kind === 'system') return { ...base, text: m.text ?? '', actorId: m.senderId ? senderId : undefined, notice: isTimerNotice(m.text ?? '') ? 'timer' : undefined };
  return {
    ...base,
    text: m.deleted ? undefined : bodyText(m),
    caption: (m.kind === 'image' || m.kind === 'video') && !m.deleted ? m.text ?? undefined : undefined,
    durationSec: m.media?.durationSec ? Math.round(m.media.durationSec) : undefined,
    media: m.media && !m.deleted
      ? { url: m.media.url, key: m.media.key, mimeType: m.media.mimeType, size: m.media.size, width: m.media.width, height: m.media.height, durationSec: m.media.durationSec, fileName: m.media.fileName, expired: m.media.expired || undefined }
      : undefined,
    forwarded: (m.forwarded && !m.deleted) || undefined,
    poll: m.poll && !m.deleted ? toPoll(m.poll, myId) : undefined,
    replyTo: m.replyTo
      ? { id: m.replyTo.id, senderId: asMe(m.replyTo.senderId, myId), text: m.replyTo.deleted ? t('bubble.deleted') : m.replyTo.text ?? t('bubble.media'), kind: KIND[m.replyTo.kind] }
      : m.statusReply
        ? { id: `status-${m.statusReply.statusId}`, senderId: asMe(m.statusReply.ownerId, myId), text: t('bubble.statusQuote', { preview: m.statusReply.preview }), kind: 'text' }
        : undefined,
    reactions: m.deleted ? [] : toReactions(m.reactions, myId),
    status: senderId === 'me' ? ((m.status ?? 'sent') as MessageStatus) : undefined,
    starred: m.starred || undefined,
    edited: !!m.editedAt || undefined,
    deleted: m.deleted || undefined,
    clientId: m.clientMessageId ?? undefined,
  };
}

/** A chat-list row. Group avatars are registered under the chat id (see toGroupAvatar). */
export function toChat(c: ChatDTO, myId: string, now: number): Chat {
  const last = c.lastMessage ? toMessage(c.lastMessage, myId) : undefined;
  const lastActivity = Date.parse(c.lastActivityAt);
  return {
    id: c.id,
    type: c.type,
    isSelf: c.isSelf || undefined,
    avatarId: c.isSelf ? 'me' : c.type === 'direct' && c.peer ? c.peer.id : c.id,
    // a 1-to-1 chat shows the name I saved them under in my phonebook, like WhatsApp
    title: c.isSelf ? t('common.you') : (c.type === 'direct' && c.peer && savedNameOf(c.peer.id)) || c.title,
    description: c.description ?? undefined,
    memberIds: c.isSelf ? ['me'] : c.type === 'direct' && c.peer ? ['me', c.peer.id] : ['me'],
    pinned: c.pinned,
    muted: c.muted,
    archived: c.archived,
    markedUnread: c.markedUnread,
    favorite: c.favorite,
    left: c.left || undefined,
    unread: c.unreadCount,
    preview: last
      ? last.deleted ? t('bubble.deleted')
        : last.kind === 'system' ? `${last.actorId === 'me' ? t('common.you') : last.actorId ? savedNameOf(last.actorId) ?? '' : ''} ${last.text ?? ''}`.trim()
          : last.kind === 'image' ? last.caption || t('common.photo')
          : last.kind === 'video' ? last.caption || t('common.video')
            : last.kind === 'poll' ? last.poll?.question ?? t('common.poll')
              : last.kind === 'voice' ? t('common.voiceMessage')
                : last.kind === 'document' ? `📄 ${last.media?.fileName ?? t('common.document')}` : last.text ?? ''
      : '',
    previewKind: last?.kind === 'image' ? 'photo' : last?.kind === 'voice' ? 'voice' : 'text',
    previewFromMe: last?.senderId === 'me',
    previewStatus: last?.senderId === 'me' ? last.status : undefined,
    time: c.lastMessage ? formatStamp(lastActivity, now) : '',
    lastActivity,
    adminIds: c.role === 'admin' ? ['me'] : undefined,
    moderatorIds: c.role === 'moderator' ? ['me'] : undefined,
    disappearingSeconds: c.disappearingSeconds || 0,
    communityId: c.communityId ?? undefined,
    announcement: c.announcement || undefined,
  };
}

/** Group "person" so <Avatar id={chat.id}> renders initials/emoji for the group. */
export function toGroupAvatar(c: Pick<ChatDTO, 'id' | 'title'> & { avatarUrl?: string | null }): Partial<Person> & { id: string } {
  return { id: c.id, name: c.title, username: '', about: '', emoji: '👥', ...(c.avatarUrl !== undefined ? { avatarUrl: c.avatarUrl } : null) };
}

/** Group info → member/admin ids (mapped to 'me') and the people to register. */
/** "Bikash & Sweety" / "Bikash, Sweety & Priya" / "… & 4 others" (same rule as the server) */
export function autoGroupTitle(names: string[]): string {
  const first = names.map((n) => n.replace(/^~\s*/, '').trim().split(/\s+/)[0] || n).filter(Boolean);
  if (!first.length) return 'Group';
  const shown = first.slice(0, 3);
  const rest = first.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} & ${rest} other${rest === 1 ? '' : 's'}`;
  return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} & ${shown[shown.length - 1]}`;
}

export function fromGroupInfo(g: GroupInfoDTO, myId: string) {
  return {
    memberIds: g.members.map((m) => asMe(m.user.id, myId)),
    memberJoinedAt: Object.fromEntries(g.members.map((m) => [asMe(m.user.id, myId), Date.parse(m.joinedAt)])),
    adminIds: g.members.filter((m) => m.role === 'admin').map((m) => asMe(m.user.id, myId)),
    moderatorIds: g.members.filter((m) => m.role === 'moderator').map((m) => asMe(m.user.id, myId)),
    people: g.members.filter((m) => m.user.id !== myId).map((m) => toPerson(m.user)),
    createdBy: g.createdBy ? asMe(g.createdBy, myId) : undefined,
    inviteLink: g.inviteCode ? groupInviteUrl(g.inviteCode) : undefined,
    createdOn: mediumDate(Date.parse(g.createdAt)),
    createdAtMs: Date.parse(g.createdAt),
    memberTags: Object.fromEntries(g.members.filter((m) => m.tag).map((m) => [asMe(m.user.id, myId), m.tag as string])),
    joinRequests: (g.requests ?? []).map((r) => ({ id: r.user.id, at: Date.parse(r.createdAt) })),
    requestPeople: (g.requests ?? []).map((r) => toPerson(r.user)),
    // an unnamed group shows the other members' names, as this phone knows them
    autoTitle: g.named === false ? autoGroupTitle(g.members.filter((m) => m.user.id !== myId).map((m) => toPerson(m.user).name ?? '')) : undefined,
  };
}

/* ---------- statuses ---------- */
export interface StatusDTO {
  id: string;
  userId: string;
  kind: 'text' | 'image' | 'video' | 'voice';
  text: string | null;
  caption: string | null;
  media: { url: string; mimeType: string; durationSec?: number } | null;
  background: string | null;
  /** text statuses: typeface key (lib/statusStyle.ts); older servers leave it out */
  font?: string | null;
  /** text statuses: gradient / alignment (older servers leave it out) */
  style?: unknown;
  /** my own statuses only: the phone's post id */
  clientId?: string | null;
  /** a song on a photo / text status */
  music?: { url: string; title: string; artist?: string; startSec: number; durationSec: number } | null;
  /** video statuses: stickers / text / drawing layer (PNG) */
  overlay?: { url: string } | null;
  /** viewers may share it */
  allowShare?: boolean;
  /** 'close_friends' = only the owner's close friends see it */
  audience?: 'contacts' | 'close_friends';
  /** the owner's own statuses: who they mentioned */
  mentions?: string[];
  /** someone else's status: was I mentioned in it? */
  mentionedMe?: boolean;
  createdAt: string;
  expiresAt: string;
}
export interface StatusFeedDTO {
  mine: (StatusDTO & { viewCount: number; reactionCount: number })[];
  updates: { user: PublicUserDTO; muted: boolean; allViewed: boolean; lastAt: string; statuses: (StatusDTO & { viewed: boolean; myReaction: string | null })[] }[];
}
/** A cached status feed shown before the network is back: only what hasn't expired yet. */
export function freshFeed(f: StatusFeedDTO, nowMs: number): StatusFeedDTO {
  const live = (s: { expiresAt: string }) => (Date.parse(s.expiresAt) || 0) > nowMs;
  return {
    mine: f.mine.filter(live),
    updates: f.updates
      .map((u) => ({ ...u, statuses: u.statuses.filter(live) }))
      .filter((u) => u.statuses.length)
      .map((u) => ({ ...u, allViewed: u.statuses.every((s) => s.viewed) })),
  };
}
export interface StatusViewerDTO { user: PublicUserDTO; viewedAt: string; reaction: string | null; reactedAt: string | null }

const statusBase = (s: StatusDTO) => ({
  id: s.id,
  kind: s.kind,
  text: s.text ?? undefined,
  caption: s.caption ?? undefined,
  mediaUrl: s.media?.url,
  durationSec: s.media?.durationSec,
  background: s.background ?? undefined,
  font: s.font ?? undefined,
  style: cleanStatusStyle(s.style),
  clientId: s.clientId ?? undefined,
  music: s.music ? { url: s.music.url, title: s.music.title, artist: s.music.artist, startSec: s.music.startSec, durationSec: s.music.durationSec } : undefined,
  overlayUrl: s.overlay?.url,
  allowShare: s.allowShare || undefined,
  closeFriends: s.audience === 'close_friends' || undefined,
  mentions: s.mentions?.length ? s.mentions : undefined,
  mentionedMe: s.mentionedMe || undefined,
  at: Date.parse(s.createdAt),
});

/** "12 minutes ago" / "Today, 9:41 am" / "Yesterday, 9:41 pm" */
export function statusTime(ts: number, now: number): string {
  const min = Math.floor((now - ts) / 60_000);
  if (min < 1) return t('common.justNow');
  if (min < 60) return t('chat.minutesAgo', { count: min });
  return t('chat.dayAndTime', { day: dayLabelFor(ts, now), time: clockTime(ts) });
}

/** Feed → one row per person (id = their user id) with the real items, my own updates, and who I muted. */
export function toStatusFeed(f: StatusFeedDTO, now: number) {
  const updates: StatusUpdate[] = f.updates.map((u) => {
    const items: StatusItem[] = u.statuses.map((s) => ({ ...statusBase(s), viewed: s.viewed, myReaction: s.myReaction ?? undefined }));
    const last = items[items.length - 1];
    return {
      id: u.user.id,
      personId: u.user.id,
      time: statusTime(last.at, now),
      segments: items.length,
      viewed: u.allViewed,
      caption: last.caption ?? last.text ?? (last.kind === 'image' ? t('common.photo') : last.kind === 'voice' ? t('chat.voice') : t('common.video')),
      scene: 'text',
      items,
    };
  });
  const mine: MyStatusItem[] = f.mine.map((s) => ({ ...statusBase(s), viewCount: s.viewCount, reactionCount: s.reactionCount }));
  return {
    updates,
    mine,
    muted: f.updates.filter((u) => u.muted).map((u) => u.user.id),
    people: f.updates.map((u) => toPerson(u.user)),
    reactions: Object.fromEntries(updates.flatMap((u) => (u.items ?? []).filter((i) => i.myReaction).map((i) => [i.id, i.myReaction!]))),
  };
}

export function toViewers(list: StatusViewerDTO[], now: number): StatusViewer[] {
  return list.map((v) => ({ personId: v.user.id, time: statusTime(Date.parse(v.reactedAt ?? v.viewedAt), now), reaction: v.reaction ?? undefined }));
}
