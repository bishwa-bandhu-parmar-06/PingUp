/** Hands the store's state to React. Sync traffic (a burst of incoming messages, receipts, chat list reloads) is
 *  drawn once per short window instead of once per action; anything the user did is drawn at once. */
import type { Action } from './reducer';

/** actions that arrive from the server in bursts */
export const BURST_ACTIONS: ReadonlySet<Action['type']> = new Set<Action['type']>([
  'UPSERT_MESSAGE', 'PATCH_MESSAGE', 'STATUS_BULK', 'SET_STATUS', 'REACTION_EVENT', 'POLL_UPDATE', 'REMOTE_DELETE', 'REMOTE_HIDE',
  'PRESENCE', 'TYPING_EVENT', 'UPDATE_CHAT', 'HYDRATE_CHATS', 'MERGE_CHATS', 'SET_MESSAGES', 'PREPEND_MESSAGES', 'SET_HISTORY', 'EXPIRE',
]);

export function createRenderBatcher<S>(show: (state: S) => void, windowMs = 16, timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: S | undefined;
  let waiting = false;
  const flush = () => {
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
    if (!waiting) return;
    waiting = false;
    show(latest as S);
  };
  return {
    /** `next` is the whole state after `type`; the newest one always wins, so order never changes */
    push(type: Action['type'], next: S) {
      latest = next;
      waiting = true;
      if (!BURST_ACTIONS.has(type)) return flush();
      timer ??= timers.set(flush, windowMs);
    },
    flush,
    cancel() {
      if (timer !== undefined) timers.clear(timer);
      timer = undefined;
      waiting = false;
    },
  };
}
