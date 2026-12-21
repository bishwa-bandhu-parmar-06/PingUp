import { io, type Socket } from 'socket.io-client';
import type { ApiClient } from '../api/client';
import { payloadBytes, recordUsage, socketCategory } from '@/lib/dataSettingsCore';

/**
 * Real-time connection to the PingUp API (Socket.io over WebSocket) — framework-free, so the
 * live sync can be tested end to end in Node (tests/e2e). The app uses the instance in ./index.ts.
 *
 * - Authenticates with the current access token at every (re)connect; if it expired the API client
 *   refreshes it silently first, so a long-backgrounded app reconnects without logging out.
 * - Reconnects forever with backoff (the server keeps state for 2 min, so short drops replay missed events).
 * - `session:revoked` (logout on this device / password reset) ends the session.
 * - `force_logout` (single-device login: the account signed in on another phone) ends it with the
 *   reason `signed_in_elsewhere`, so the Login screen can say why.
 *
 * Events: see backend/README.md → "Socket events".
 */
export type Ack<T = unknown> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

export function createSocketManager(url: string, api: Pick<ApiClient, 'getAccessToken' | 'refresh' | 'endSession'>) {
  let socket: Socket | null = null;
  /** The store's live sync listens here: a new socket = a signed-in session; closed = logged out. */
  const created = new Set<(s: Socket) => void>();
  const closed = new Set<() => void>();

  function connect(): Socket {
    if (socket) return socket;
    const s = io(url, {
      transports: ['websocket'],
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 15_000,
      forceNew: true,
      // called before every connection attempt → always a fresh token
      auth: (cb) => {
        api.getAccessToken().then(
          (token) => cb({ token }),
          () => cb({}),
        );
      },
    });
    // Network usage: approximate bytes of every event in and out
    s.onAny((event: string, ...args: unknown[]) => recordUsage(socketCategory(event), 0, payloadBytes([event, ...args])));
    s.onAnyOutgoing((event: string, ...args: unknown[]) => recordUsage(socketCategory(event), payloadBytes([event, ...args]), 0));
    s.on('connect_error', (err: Error & { data?: { code?: string } }) => {
      const code = err.data?.code;
      if (code === 'token_expired' || code === 'invalid_token') {
        // force a refresh; socket.io will retry with the new token
        api.refresh().catch(() => {});
      } else if (code === 'session_revoked') {
        s.disconnect();
        // the refresh answer says why (e.g. signed_in_elsewhere) and ends the session with that reason
        api.refresh().catch(() => {});
      }
    });
    let ended = false;
    const end = (reason: string) => {
      if (ended) return;
      ended = true;
      s.disconnect();
      void api.endSession(reason);
    };
    s.on('force_logout', (p: { reason?: string } | undefined) => end(p?.reason === 'signed_in_elsewhere' ? 'signed_in_elsewhere' : 'session_revoked'));
    s.on('session:revoked', (p: { reason?: string } | undefined) => end(p?.reason === 'signed_in_elsewhere' ? 'signed_in_elsewhere' : 'session_revoked'));
    socket = s;
    created.forEach((fn) => fn(s));
    s.connect();
    return s;
  }

  return {
    connect,
    get: (): Socket | null => socket,
    /** Logout: drop the socket for good (live sync resets the store). */
    close() {
      const had = !!socket;
      socket?.removeAllListeners();
      socket?.disconnect();
      socket = null;
      if (had) closed.forEach((fn) => fn());
    },
    onLifecycle(onCreated: (s: Socket) => void, onClosed: () => void) {
      created.add(onCreated);
      closed.add(onClosed);
      if (socket) onCreated(socket);
      return () => {
        created.delete(onCreated);
        closed.delete(onClosed);
      };
    },
    /** emit with an ack and a timeout (offline → rejects so the outbox can retry later) */
    emitWithAck<T = unknown>(event: string, payload?: unknown, timeoutMs = 10_000): Promise<Ack<T>> {
      const s = socket;
      if (!s?.connected) return Promise.reject(new Error('offline'));
      return s.timeout(timeoutMs).emitWithAck(event, payload) as Promise<Ack<T>>;
    },
  };
}

export type SocketManager = ReturnType<typeof createSocketManager>;
