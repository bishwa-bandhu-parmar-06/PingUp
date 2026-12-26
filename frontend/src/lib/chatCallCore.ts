import type { CallLog, Chat, ChatId, Message } from '@/data/types';

/** The newest call of each chat: a group call by its chat, a 1-to-1 call by its chat or the person. Pure. */
export function latestCallByChat(logs: CallLog[], chats: Chat[]): Map<ChatId, CallLog> {
  const direct = new Map<string, ChatId>();
  for (const c of chats) if (c.type === 'direct' && !c.isSelf) direct.set(c.avatarId, c.id);
  const out = new Map<ChatId, CallLog>();
  for (const l of logs) {
    if (!l.at || l.silenced) continue;
    const id = l.chatId ?? (l.isGroup ? undefined : direct.get(l.personId));
    if (!id) continue;
    const prev = out.get(id);
    if (!prev || (prev.at ?? 0) < l.at) out.set(id, l);
  }
  return out;
}

/** When each chat last had a call, or had calls deleted: the newer of the two. */
export function callActivity(calls: Map<ChatId, CallLog>, deleted: Record<ChatId, number>): Map<ChatId, number> {
  const out = new Map<ChatId, number>();
  for (const [id, l] of calls) out.set(id, l.at ?? 0);
  for (const [id, at] of Object.entries(deleted)) out.set(id, Math.max(out.get(id) ?? 0, at));
  return out;
}

/** A call newer than a chat's last message moves the chat up the list. */
export function withCallActivity(chats: Chat[], activity: Map<ChatId, number>): Chat[] {
  if (!activity.size) return chats;
  return chats.map((c) => {
    const at = activity.get(c.id) ?? 0;
    return at > (c.lastActivity ?? 0) ? { ...c, lastActivity: at } : c;
  });
}

/** Which call line the chat row shows, or null when the last message is newer. */
export function callPreviewKind(call: CallLog | undefined, lastMessageAt: number): { missed: boolean; video: boolean; outgoing: boolean } | null {
  if (!call?.at || call.at <= lastMessageAt) return null;
  return { missed: call.direction === 'missed', video: call.media === 'video', outgoing: !!call.outgoing };
}

/** Where calls were deleted from the call log: per chat, when the newest of them was. Pure. */
export function deletedCallNotes(deleted: CallLog[], chats: Chat[], prev: Record<ChatId, number>): Record<ChatId, number> {
  const next = { ...prev };
  for (const [id, l] of latestCallByChat(deleted, chats)) next[id] = Math.max(next[id] ?? 0, l.at ?? 0);
  return next;
}

/** The "Call log deleted" note in a chat, where its deleted calls were. */
export function callsDeletedRow(chatId: ChatId, at: number | undefined): Message[] {
  return at ? [{ id: `calls-deleted-${chatId}`, chatId, senderId: 'me', kind: 'system', notice: 'calls_deleted', createdAt: at, server: true }] : [];
}
