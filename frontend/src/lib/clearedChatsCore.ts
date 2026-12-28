import type { Chat, Message } from '@/data/types';

/** Still nothing new since it was cleared: no newer activity, nothing unread, no new message in it. */
export function hiddenAfterClear(c: Chat, clearedAt: number | undefined, messages: Message[] | undefined): boolean {
  if (clearedAt === undefined) return false;
  return (c.lastActivity ?? 0) <= clearedAt && !c.unread && !c.markedUnread && !(messages ?? []).some((m) => !m.starred && m.kind !== 'system');
}
