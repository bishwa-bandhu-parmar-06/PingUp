/**
 * Small per-chat extras kept on this phone:
 *  - "Show in chat": the photo viewer asks the chat screen to scroll to (and flash) a message.
 * Observable so the chat screen updates at once. (Chat wallpapers live in `wallpaperStore`.)
 */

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
