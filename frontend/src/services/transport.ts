import type { Message, MessageStatus } from '@/data/types';

/** The contract the UI depends on for delivering messages. */
export interface MessageTransport {
  /** Starts delivery; calls onStatus as the message progresses. Returns a cancel function. */
  send(message: Message, onStatus: (status: MessageStatus) => void): () => void;
}

export const mockTransport: MessageTransport = {
  send(_message, onStatus) {
    // A release build must never fake delivery: without a server (EXPO_PUBLIC_API_URL unset) messages
    // stay on the clock instead of showing invented ✓✓ / blue ticks. The demo is a dev-only aid.
    if (typeof __DEV__ !== 'undefined' && !__DEV__) return () => {};
    const timers = [
      setTimeout(() => onStatus('sent'), 900),
      setTimeout(() => onStatus('delivered'), 2000),
      setTimeout(() => onStatus('read'), 3400),
    ];
    return () => timers.forEach(clearTimeout);
  },
};
