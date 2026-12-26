/** Background notifications and replies: the pure decisions (unit-tested, no React Native). */
import type { Chat, ChatId, Message } from '@/data/types';
import { t } from '@/i18n/core';
import { lockedBody, LOCKED_TITLE } from '@/lib/chatLockCore';
import { isMutedNow } from '@/lib/muteUntil';
import { messagePreview } from '@/lib/notifySettingsCore';
import { contactLabel } from '@/lib/shareCards';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface NoticeInput {
  kind: 'message' | 'reaction';
  chat: Pick<Chat, 'type' | 'title' | 'muted' | 'mutedUntil'>;
  message: Pick<Message, 'kind' | 'text' | 'caption' | 'viewOnce' | 'poll' | 'contact'>;
  emoji?: string;
  /** an admin's @everyone gets through a mute */
  mention?: boolean;
  /** who wrote, when this phone knows the name ('' = keep the push's name) */
  sender: string;
  locked: boolean;
  request: boolean;
  /** Settings › Notifications › Reactions for this kind of chat */
  reactionsOn: boolean;
  now: number;
}
export interface Notice { title: string; sender: string; text: string; group: boolean }

/** The preview line, as the open app's banner shows it (media as "📷 Photo", never a view-once's content). */
export function previewText(kind: NoticeInput['kind'], m: NoticeInput['message'], emoji?: string): string {
  if (kind === 'reaction') return t('store.reactedToMessage', { emoji: emoji ?? '', text: messagePreview(m.kind, m.text, m.caption).slice(0, 40) });
  const body = m.kind === 'poll' ? m.poll?.question : m.kind === 'contact' ? contactLabel(m.contact) : m.text;
  return messagePreview(m.kind, body, m.caption, m.viewOnce);
}

/** What a decrypted message's notification says, or null for none (request, muted, reactions off). */
export function backgroundNotice(n: NoticeInput): Notice | null {
  // message requests stay quiet; the chat list shows them
  if (n.request) return null;
  if (isMutedNow(n.chat, n.now) && !n.mention) return null;
  if (n.kind === 'reaction' && !n.reactionsOn) return null;
  const group = n.chat.type === 'group';
  // Chat lock: never who or what (native masks it too)
  if (n.locked) return { title: LOCKED_TITLE, sender: '', text: lockedBody(1), group };
  const title = group ? n.chat.title : n.sender || n.chat.title;
  return { title, sender: group ? n.sender : title, text: previewText(n.kind, n.message, n.emoji), group };
}

export type ReplyBlock = 'empty' | 'missing' | 'locked' | 'request' | 'left' | 'admins' | 'blocked';

/** Why a reply typed into a notification can't go out from there (null = it can). */
export function replyBlock(
  chat: Pick<Chat, 'type' | 'isSelf' | 'left' | 'adminOnlyMessages' | 'announcement' | 'adminIds' | 'avatarId'> | undefined,
  text: string,
  o: { locked: boolean; request: boolean; blocked: readonly string[] },
): ReplyBlock | null {
  if (!text.trim()) return 'empty';
  if (!chat) return 'missing';
  if (o.locked) return 'locked';
  if (o.request) return 'request';
  if (chat.type === 'group') {
    if (chat.left) return 'left';
    if ((chat.adminOnlyMessages || chat.announcement) && !(chat.adminIds ?? []).includes('me')) return 'admins';
  } else if (!chat.isSelf && o.blocked.includes(chat.avatarId)) return 'blocked';
  return null;
}

/** The id a notification reply is sent with: native makes it, so a redelivered task can't send it twice. */
export const replyIdOk = (id: unknown): id is string => typeof id === 'string' && /^r[a-z0-9]{8,40}$/.test(id);

export interface BadgeSync { counts: Record<ChatId, number>; skip: ChatId[] }

/** Launcher badge counts per chat, as the app knows them. Muted, archived, left and locked chats never badge
 *  (they still count inside the app, like WhatsApp); the skip list tells native which chats to leave out. */
export function badgeCounts(
  chats: readonly Pick<Chat, 'id' | 'unread' | 'muted' | 'mutedUntil' | 'archived' | 'left'>[],
  locked: ReadonlySet<string>,
  now: number,
  signedIn = true,
): BadgeSync {
  if (!signedIn) return { counts: {}, skip: [] };
  const counts: Record<ChatId, number> = {};
  const skip: ChatId[] = [];
  for (const c of chats) {
    if (!ID_RE.test(c.id)) continue;
    if (c.archived || c.left || locked.has(c.id) || isMutedNow(c, now)) {
      if (skip.length < 500) skip.push(c.id);
      continue;
    }
    const n = Math.max(0, Math.min(9999, c.unread | 0));
    if (n) counts[c.id] = n;
  }
  return { counts, skip };
}

/** The id a chat notification line is kept under: a message's own id; a reaction's relay id (the push's `mid`), so
 *  the push line and the decrypted one are one line with one sound. Without it: one line per reaction. */
export function noticeId(e: { kind: 'message' | 'reaction'; message: Pick<Message, 'id'>; from: string; relayId?: string }): string {
  if (e.kind === 'message') return e.message.id;
  return e.relayId && ID_RE.test(e.relayId) ? e.relayId : `rx_${e.message.id}_${e.from}`.slice(0, 64);
}

/** A headless run sends read receipts only once my read-receipt setting is known (never on a guess). */
export const mayMarkRead = (rt: { app: boolean; receiptsKnown?: () => boolean }) => rt.app || !!rt.receiptsKnown?.();
