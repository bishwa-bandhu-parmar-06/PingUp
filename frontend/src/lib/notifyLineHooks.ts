/** Messages edited or deleted for everyone / disappeared: their chat-notification lines change or go too.
 *  No native imports, so secure.ts stays testable in Node; lib/nativeNotify.ts binds the handler. */
type Changed = (chatId: string, messageIds: string[], text: string | null) => void;
let handler: Changed | null = null;

export const notifyLines = {
  bind: (f: Changed | null) => { handler = f; },
  /** text: the edited preview; null: deleted */
  changed: (chatId: string, messageIds: string[], text: string | null) => {
    if (!messageIds.length) return;
    try { handler?.(chatId, messageIds, text); } catch { /* the notification keeps its line */ }
  },
};
