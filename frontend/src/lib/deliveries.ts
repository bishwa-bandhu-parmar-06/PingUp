/**
 * In-flight delivery bookkeeping (pure, unit-tested).
 * Keys are `${chatId}:${messageId}` → cancel function from the MessageTransport.
 * Chat and message ids never contain ':' (they pass SAFE_ID), so the split is unambiguous.
 */
export type InFlight = Map<string, () => void>;

export const flightKey = (chatId: string, messageId: string) => `${chatId}:${messageId}`;

/**
 * Cancel and forget every in-flight delivery that matches `pred`.
 * Used when a chat is deleted or cleared, so queued messages never reach the server afterwards.
 * Returns how many were cancelled.
 */
export function cancelDeliveries(inFlight: InFlight, pred: (chatId: string, messageId: string) => boolean): number {
  let n = 0;
  for (const [key, cancel] of [...inFlight]) {
    const i = key.indexOf(':');
    if (pred(key.slice(0, i), key.slice(i + 1))) {
      cancel();
      inFlight.delete(key);
      n++;
    }
  }
  return n;
}

export const cancelChatDeliveries = (inFlight: InFlight, chatIds: string[]) => {
  const set = new Set(chatIds);
  return cancelDeliveries(inFlight, (chatId) => set.has(chatId));
};
