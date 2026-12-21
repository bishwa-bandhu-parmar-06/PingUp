import type { ChatId, MessageId, MessageStatus } from '@/data/types';

/**
 * "Message yourself" ticks: there is no other phone to deliver to or read on, so — like WhatsApp — the
 * note walks through every state by itself, quickly: 🕓 (saving) → ✓ sent → ✓✓ delivered → blue ✓✓ read.
 */
export const SELF_TICK_DELAYS = { sent: 250, delivered: 400, read: 400 } as const;

type SetStatus = (a: { type: 'SET_STATUS'; chatId: ChatId; id: MessageId; status: MessageStatus }) => void;

/**
 * Runs the progression. `saved` resolves when the note is stored on the phone (✓ never shows before
 * that). Returns a cancel function (logout / app shutdown).
 */
export function runSelfTicks(dispatch: SetStatus, chatId: ChatId, id: MessageId, saved: Promise<unknown> = Promise.resolve()): () => void {
  const timers: ReturnType<typeof setTimeout>[] = [];
  let cancelled = false;
  const at = (ms: number, status: MessageStatus, then?: () => void) =>
    timers.push(setTimeout(() => {
      if (cancelled) return;
      dispatch({ type: 'SET_STATUS', chatId, id, status });
      then?.();
    }, ms));
  const started = Date.now();
  void saved.then(() => {
    if (cancelled) return;
    at(Math.max(0, SELF_TICK_DELAYS.sent - (Date.now() - started)), 'sent', () =>
      at(SELF_TICK_DELAYS.delivered, 'delivered', () => at(SELF_TICK_DELAYS.read, 'read')));
  });
  return () => {
    cancelled = true;
    timers.forEach(clearTimeout);
  };
}
