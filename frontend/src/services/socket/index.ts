import { SOCKET_URL, api, isApiConfigured } from '../api';
import { createSocketManager } from './manager';

export type { Ack, SocketManager } from './manager';

/** The app's socket (see ./manager.ts). Only created when the API is configured. */
export const sockets = createSocketManager(SOCKET_URL || 'http://localhost:4000', api);

export function connectSocket() {
  return isApiConfigured ? sockets.connect() : null;
}

export function disconnectSocket() {
  sockets.close();
}
