import { SOCKET_URL, api, isApiConfigured } from '../api';
import { createSocketManager, type Ack } from './manager';

export type { Ack, SocketManager } from './manager';

/** The app's socket (see ./manager.ts). Only created when the API is configured. */
export const sockets = createSocketManager(SOCKET_URL || 'http://localhost:4000', api);

export const getSocket = sockets.get;
export const emitWithAck = sockets.emitWithAck;
export const onSocketLifecycle = sockets.onLifecycle;

export function connectSocket() {
  return isApiConfigured ? sockets.connect() : null;
}

export function disconnectSocket() {
  sockets.close();
}

/** `message:send` with clientMessageId idempotency. */
export async function sendMessage(input: { chatId: string; clientMessageId: string; text?: string; kind?: string; replyToId?: string }): Promise<Ack<{ message: { id: string; status: string }; duplicate: boolean }>> {
  return emitWithAck('message:send', input);
}
