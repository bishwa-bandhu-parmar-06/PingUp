/** Notification replies not yet settled: the same rules as ReplyDrafts / Notifier.replyDone in
 *  modules/pingup-notify (ReplyReceiver.kt, Notifier.kt), unit-tested here. One draft per native reply id. */

export type DraftState = 'sending' | 'failed';
export interface ReplyDraft { id: string; chatId: string; text: string; at: number; st: DraftState }
export type ReplyResult = 'sent' | 'queued' | 'failed';
/** what the chat's notification does next */
export type ReplyNotice = 'cancel' | 'not_sent' | 'repost' | 'none';

/** The chat screen takes only failed replies (one still sending or queued would go out twice), each once. */
export function takeDrafts(drafts: readonly ReplyDraft[], chatId: string): { text: string; left: ReplyDraft[] } {
  const mine = drafts.filter((d) => d.chatId === chatId && d.st === 'failed').sort((a, b) => a.at - b.at);
  return { text: mine.map((d) => d.text).join('\n'), left: drafts.filter((d) => !mine.includes(d)) };
}

/** A run ended: only its own replies that are still sending become "not sent". */
export function draftsToFail(drafts: readonly ReplyDraft[], owned: Iterable<string>): ReplyDraft[] {
  const ids = new Set(owned);
  return drafts.filter((d) => ids.has(d.id) && d.st === 'sending');
}

/** One reply settled: the drafts left and what its chat's notification shows. */
export function settleReply(drafts: readonly ReplyDraft[], chatId: string, id: string, result: ReplyResult): { drafts: ReplyDraft[]; notice: ReplyNotice } {
  const had = drafts.find((d) => d.id === id);
  // settled already (a late timeout after JavaScript answered)
  if (!had) return { drafts: [...drafts], notice: 'none' };
  const next = result === 'failed' ? drafts.map((d) => (d.id === id ? { ...d, st: 'failed' as const } : d)) : drafts.filter((d) => d.id !== id);
  const left = next.filter((d) => d.chatId === chatId);
  const failed = left.some((d) => d.st === 'failed');
  if (result === 'sent' && !left.length) return { drafts: next, notice: 'cancel' };
  if (failed) return { drafts: next, notice: 'not_sent' };
  return { drafts: next, notice: result === 'sent' ? 'repost' : 'none' };
}

/** How the background run reports a reply: still pending after the wait means it's queued in the database. */
export function replyResultOf(status: 'sent' | 'failed' | 'pending' | 'gone'): ReplyResult {
  return status === 'sent' ? 'sent' : status === 'pending' ? 'queued' : 'failed';
}
