import type { Message, MessageStatus } from '@/data/types';

/**
 * The contract the UI depends on for delivering messages.
 *
 * Today `mockTransport` fakes the lifecycle with timers:
 *   pending (offline queue) → sent (server ack) → delivered (device ack) → read
 *
 * Next phase: implement `socketTransport` with Socket.io —
 *   socket.emit('message:send', msg, ack => onStatus('sent'))
 *   socket.on('message:delivered' | 'message:read', ...)
 * and persist the outbox in expo-sqlite so pending messages survive restarts.
 */
export interface MessageTransport {
  /** Starts delivery; calls onStatus as the message progresses. Returns a cancel function. */
  send(message: Message, onStatus: (status: MessageStatus) => void): () => void;
}

export const mockTransport: MessageTransport = {
  send(_message, onStatus) {
    const timers = [
      setTimeout(() => onStatus('sent'), 900),
      setTimeout(() => onStatus('delivered'), 2000),
      setTimeout(() => onStatus('read'), 3400),
    ];
    return () => timers.forEach(clearTimeout);
  },
};
