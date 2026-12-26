import type { Chat, Message } from '@/data/types';

/** phone clocks differ a little from the server's */
const CLOCK_SLACK_MS = 60_000;

/** ✓✓ / blue for a message of mine in a group: everyone still in it who was there when it was sent. */
export function groupTick(m: Pick<Message, 'createdAt' | 'receipts'>, chat: Pick<Chat, 'memberIds' | 'memberJoinedAt'>): 'read' | 'delivered' | null {
  const others = chat.memberIds.filter((x) => x !== 'me' && !((chat.memberJoinedAt?.[x] ?? 0) > m.createdAt + CLOCK_SLACK_MS));
  if (!others.length) return null;
  const read = new Set(m.receipts?.read);
  const got = new Set(m.receipts?.delivered);
  if (others.every((x) => read.has(x))) return 'read';
  return others.every((x) => read.has(x) || got.has(x)) ? 'delivered' : null;
}
