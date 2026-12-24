/** Messages that left this phone (deleted, for everyone or here): their "Remind me" notifications go too.
 *  No native imports, so secure.ts stays testable in Node; lib/messageReminders.ts binds the handler. */
type Gone = (chatId: string, messageIds?: string[], keep?: string[]) => void;
let handler: Gone | null = null;

export const reminderHooks = {
  bind: (f: Gone | null) => { handler = f; },
  /** no ids = the whole chat, except `keep` (starred messages a clear left in place) */
  gone: (chatId: string, messageIds?: string[], keep?: string[]) => handler?.(chatId, messageIds, keep),
};

/** Which waiting reminder ids a cancel removes (pure; unit-tested). */
export function remindersToCancel(ids: string[], prefix: string, chatId?: string, keep?: string[]): string[] {
  const start = chatId ? `${prefix}${chatId}:` : prefix;
  const kept = new Set((keep ?? []).map((m) => `${start}${m}`));
  return ids.filter((id) => id.startsWith(start) && !kept.has(id));
}

/** A reminder tapped for a chat that's gone: true once the chat list is known and it isn't there.
 *  Before the list loads it waits (`waited` = it gave up waiting). */
export function reminderChatGone(p: { fromReminder: boolean; found: boolean; listLoaded: boolean; waited: boolean }): boolean {
  return p.fromReminder && !p.found && (p.listLoaded || p.waited);
}
