/** Small per-chat extras kept on this phone. */
import type { QuotedMessage } from '@/data/types';

type Listener = () => void;
function observable() {
  const listeners = new Set<Listener>();
  let version = 0;
  return {
    subscribe(fn: Listener) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    version: () => version,
    changed() { version++; listeners.forEach((f) => f()); },
  };
}

/* ---------------- "Show in chat" ---------------- */
let focus: { chatId: string; messageId: string; at: number } | null = null;
const focusObs = observable();
export const chatFocus = {
  subscribe: focusObs.subscribe,
  version: focusObs.version,
  request(chatId: string, messageId: string) {
    focus = { chatId, messageId, at: Date.now() };
    focusObs.changed();
  },
  /** the chat screen takes the request once */
  take(chatId: string): string | null {
    if (!focus || focus.chatId !== chatId) return null;
    const id = focus.messageId;
    focus = null;
    return id;
  },
  peek: (chatId: string) => (focus && focus.chatId === chatId ? focus.messageId : null),
};

/* ---------------- Composer drafts ---------------- */
const drafts = new Map<string, string>();
export const chatDrafts = {
  get: (chatId: string) => drafts.get(chatId) ?? '',
  set(chatId: string, text: string) {
    if (text) drafts.set(chatId, text);
    else drafts.delete(chatId);
  },
  clear: () => drafts.clear(),
};

/* ---------------- Schedule from the composer ---------------- */
const composerQuotes = new Map<string, QuotedMessage | undefined>();
const scheduledDone = new Set<(chatId: string) => void>();
/** Hold Send → Schedule: the reply quote goes along, and once scheduled the composer's draft and quote are cleared. */
export const composerSchedule = {
  open(chatId: string, replyTo?: QuotedMessage) { composerQuotes.set(chatId, replyTo); },
  replyFor: (chatId: string) => composerQuotes.get(chatId),
  isOpen: (chatId: string) => composerQuotes.has(chatId),
  done(chatId: string) {
    if (!composerQuotes.delete(chatId)) return;
    drafts.delete(chatId);
    scheduledDone.forEach((f) => f(chatId));
  },
  onDone(f: (chatId: string) => void) { scheduledDone.add(f); return () => { scheduledDone.delete(f); }; },
};

/* ---------------- Unread divider · in-chat search (pure — unit tested) ---------------- */
type Msgish = { id: string; senderId: string; kind: string; text?: string; caption?: string; deleted?: boolean; media?: { fileName?: string } };

/** "N unread messages": the oldest of the last `unread` messages someone else sent (the divider goes above it).
 *  Null when nothing was unread. */
export function firstUnreadId(messages: readonly Msgish[], unread: number): string | null {
  if (!(unread > 0)) return null;
  let left = unread;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.senderId === 'me' || m.kind === 'system' || m.kind === 'call') continue;
    left -= 1;
    if (left === 0) return m.id;
  }
  // fewer loaded than unread: the divider sits above the oldest loaded one from them
  return messages.find((m) => m.senderId !== 'me' && m.kind !== 'system' && m.kind !== 'call')?.id ?? null;
}

/** within this many px of the end, the list counts as "at the bottom" (new messages scroll into view) */
export const AT_BOTTOM_PX = 160;
/** `offset`: how far above the newest message the list is */
export const isNearBottom = (offset: number) => offset <= AT_BOTTOM_PX;

/** Search in chat: the loaded messages whose text / caption / file name contains `q` (oldest first). */
export function searchChat(messages: readonly Msgish[], q: string): string[] {
  const needle = q.trim().toLocaleLowerCase();
  if (!needle) return [];
  return messages
    .filter((m) => !m.deleted && m.kind !== 'system' && m.kind !== 'call')
    .filter((m) => [m.text, m.caption, m.media?.fileName].some((t) => t?.toLocaleLowerCase().includes(needle)))
    .map((m) => m.id);
}
