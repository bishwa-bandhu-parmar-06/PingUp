/** "Reply privately": the group message waiting to be quoted when the 1-to-1 chat with its sender opens. */
import type { ChatId, Message, UserId } from '@/data/types';

export interface PrivateReply { message: Message; fromChatId: ChatId; fromTitle: string }
const waiting = new Map<UserId, PrivateReply>();

export const privateReply = {
  set: (personId: UserId, r: PrivateReply) => void waiting.set(personId, r),
  /** taken once: the chat screen opened with it */
  take(personId: UserId): PrivateReply | undefined {
    const r = waiting.get(personId);
    waiting.delete(personId);
    return r;
  },
};
