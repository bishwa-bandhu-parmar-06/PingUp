/** Message requests: a 1-to-1 chat a stranger started. The server's `accepted` flag is the truth (it turns true when
 *  I open, reply to or accept the chat, and every chat from before the feature counts as accepted); someone saved in
 *  my phone's contacts is never a request. Until accepted: no read receipts, no typing, no media auto-download. */
import type { Chat } from '@/data/types';
import { t } from '@/i18n/core';

export function isMessageRequest(chat: Pick<Chat, 'type' | 'isSelf' | 'accepted' | 'avatarId' | 'left'> | undefined, savedContact: (id: string) => boolean): boolean {
  if (!chat || chat.type !== 'direct' || chat.isSelf) return false;
  // undefined = an older server or a chat from before the update: accepted
  if (chat.accepted !== false) return false;
  return !savedContact(chat.avatarId);
}

/** Requests waiting (blocked people's chats stay out of it). */
export function requestChats<T extends Pick<Chat, 'type' | 'isSelf' | 'accepted' | 'avatarId' | 'left'>>(chats: readonly T[], savedContact: (id: string) => boolean, blocked: readonly string[] = []): T[] {
  return chats.filter((c) => isMessageRequest(c, savedContact) && !blocked.includes(c.avatarId));
}

/** Request chats whose person was later saved as a contact: accepted for me automatically. */
export function autoAcceptable<T extends Pick<Chat, 'id' | 'type' | 'isSelf' | 'accepted' | 'avatarId'>>(chats: readonly T[], savedContact: (id: string) => boolean): string[] {
  return chats.filter((c) => c.type === 'direct' && !c.isSelf && c.accepted === false && savedContact(c.avatarId)).map((c) => c.id);
}

/** the one quiet summary line for the Chats tab */
export const requestsLabel = (n: number) => t('msgExtras.requestsLabel', { count: n });

/** request chat ids right now, for code without the store (media auto-download in bubbles) */
let quiet = new Set<string>();
export function noteRequestChats(chats: readonly Pick<Chat, 'id' | 'type' | 'isSelf' | 'accepted' | 'avatarId' | 'left'>[], savedContact: (id: string) => boolean) {
  quiet = new Set(chats.filter((c) => isMessageRequest(c, savedContact)).map((c) => c.id));
}
export const isQuietChat = (chatId: string) => quiet.has(chatId);
