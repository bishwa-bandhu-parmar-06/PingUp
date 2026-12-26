import { io, type Socket } from 'socket.io-client';
import type { ApiClient } from '../api/client';
import { payloadBytes, recordUsage, socketCategory } from '@/lib/dataSettingsCore';

/** Real-time connection to the Vaanio API (Socket.io over WebSocket) — framework-free, so the live sync can be
 *  tested end to end in Node (tests/e2e). The app uses the instance in ./index.ts. */
export type Ack<T = unknown> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

/** what this app understands beyond the first version (older servers ignore it) */
const CAPS = ['slow_mode'];

/** The server's heartbeat is overdue (the phone slept): the connection only looks open, so don't wait to notice. */
export function heartbeatLost(s: Socket, at = Date.now()): boolean {
  const due = (s.io as unknown as { engine?: { _pingTimeoutTime?: number } }).engine?._pingTimeoutTime;
  return typeof due === 'number' && Number.isFinite(due) && at > due;
}

export function createSocketManager(url: string, api: Pick<ApiClient, 'getAccessToken' | 'refresh' | 'endSession'>) {
  let socket: Socket | null = null;
  /** whether the app is in the background, sent in the handshake (undefined = unknown) */
  let backgroundProbe: (() => boolean) | undefined;
  /** The store's live sync listens here: a new socket = a signed-in session; closed = logged out. */
  const created = new Set<(s: Socket) => void>();
  const closed = new Set<() => void>();

  /** socket.io doesn't retry when the server refuses the connection itself: this does */
  let retry: ReturnType<typeof setTimeout> | undefined;
  let refusals = 0;
  const stopRetry = () => {
    if (retry) clearTimeout(retry);
    retry = undefined;
  };
  function retryLater(s: Socket) {
    stopRetry();
    retry = setTimeout(() => {
      retry = undefined;
      if (socket === s && !s.connected) s.connect();
    }, Math.min(15_000, 1_000 * 2 ** Math.min(refusals++, 4)));
  }

  function connect(): Socket {
    if (socket) return socket;
    const s = io(url, {
      transports: ['websocket'],
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 15_000,
      forceNew: true,
      // called before every connection attempt → always a fresh token
      auth: (cb) => {
        api.getAccessToken().then(
          (token) => cb({ token, caps: CAPS, ...(backgroundProbe ? { background: backgroundProbe() } : {}) }),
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
        // get a new token, then connect again
        void api.refresh().catch(() => {}).then(() => { if (!s.active) retryLater(s); });
      } else if (code === 'session_revoked') {
        s.disconnect();
        // the refresh answer says why (e.g. signed_in_elsewhere) and ends the session with that reason
        api.refresh().catch(() => {});
      } else if (!s.active) retryLater(s);
    });
    s.on('connect', () => { refusals = 0; stopRetry(); });
    let ended = false;
    const end = (reason: string) => {
      if (ended) return;
      ended = true;
      stopRetry();
      s.disconnect();
      void api.endSession(reason);
    };
    // pass through the reasons Login explains (deleted on the web, password changed elsewhere)
    const endReason = (p: { reason?: string } | undefined) =>
      p?.reason === 'signed_in_elsewhere' || p?.reason === 'account_deleted' || p?.reason === 'password_changed' ? p.reason : 'session_revoked';
    s.on('force_logout', (p: { reason?: string } | undefined) => end(endReason(p)));
    s.on('session:revoked', (p: { reason?: string } | undefined) => end(endReason(p)));
    socket = s;
    created.forEach((fn) => fn(s));
    s.connect();
    return s;
  }

  return {
    connect,
    get: (): Socket | null => socket,
    /** the server decides push vs. socket from the handshake until app:state arrives */
    setBackgroundProbe(fn: () => boolean) { backgroundProbe = fn; },
    /** Logout: drop the socket for good (live sync resets the store). */
    close() {
      const had = !!socket;
      stopRetry();
      refusals = 0;
      socket?.removeAllListeners();
      socket?.disconnect();
      socket = null;
      if (had) closed.forEach((fn) => fn());
    },
    /** The app is in front again: don't wait for the next planned try. */
    wake() {
      const s = socket;
      if (!s || (s.connected && !heartbeatLost(s)) || (!s.active && !retry)) return; // fine, signed out, or switched off on purpose
      stopRetry();
      s.disconnect();
      s.connect();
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
    /** For starting a call: a connection that died unnoticed (phone asleep, Wi-Fi switch) is opened again and the
     *  request sent once more, until `totalMs` is over or `stop()` says so. */
    async emitReconnecting<T = unknown>(event: string, payload?: unknown, opts: { totalMs?: number; tryMs?: number; stop?: () => boolean } = {}): Promise<Ack<T>> {
      const until = Date.now() + (opts.totalMs ?? 25_000);
      const s = socket;
      for (;;) {
        if (!s || socket !== s || opts.stop?.() || Date.now() >= until) throw new Error('offline');
        if (s.connected) {
          try {
            return (await s.timeout(Math.min(opts.tryMs ?? 8_000, until - Date.now())).emitWithAck(event, payload)) as Ack<T>;
          } catch {
            // no answer on an open connection: it's dead, don't wait for the next heartbeat
            if (socket === s && s.connected && !opts.stop?.()) { s.disconnect(); s.connect(); }
          }
        } else {
          if (!s.active && !retry) throw new Error('offline'); // signed out, or switched off on purpose
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    },
  };
}

export type SocketManager = ReturnType<typeof createSocketManager>;
