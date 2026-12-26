/** The sync layer for a headless run (Vaanio closed): the app's own live/secure code with its own small store, and
 *  no socket. Relay calls go over the REST fallbacks, so the phone never shows as online. No Expo imports here. */
import type { Socket } from 'socket.io-client';
import type { Message } from '@/data/types';
import type { MessageDb } from '@/lib/storage/messageDb';
import { ApiError, type ApiClient } from '@/services/api/client';
import type { Ack } from '@/services/socket/manager';
import { createLiveSync, type LiveDeps } from '@/store/live';
import { createPersister } from '@/store/persist';
import { initialState, reducer, type Action, type AppState } from '@/store/reducer';
import type { MessageRuntime } from './runtime';

/** socket events the relay also takes over HTTP */
const REST: Record<string, string> = { 'relay:send': '/relay/send', 'message:ack': '/relay/ack', 'relay:media-downloaded': '/relay/media-downloaded' };

/** emitWithAck over HTTP. No answer (offline, 5xx, 401) throws, so callers keep the work for later. */
export function restEmit(api: Pick<ApiClient, 'request'>) {
  return async <T,>(event: string, payload?: unknown): Promise<Ack<T>> => {
    const path = REST[event];
    if (!path) return { ok: false, error: { code: 'offline', message: 'Not in the background' } };
    try {
      return { ok: true, data: await api.request<T>(path, { body: payload }) };
    } catch (e) {
      if (e instanceof ApiError && !e.isNetwork && e.status < 500 && e.status !== 401 && e.status !== 408) {
        return { ok: false, error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } as { code: string; message: string } };
      }
      throw e;
    }
  };
}

/** Looks connected to the secure layer (so it sends and ACKs); everything goes through restEmit. */
function restSockets(api: Pick<ApiClient, 'request'>): LiveDeps['sockets'] {
  const fake = { connected: true, emit: () => fake, on: () => fake, off: () => fake, connect: () => fake, disconnect: () => fake } as unknown as Socket;
  return {
    connect: () => fake,
    get: () => fake,
    emitWithAck: restEmit(api) as LiveDeps['sockets']['emitWithAck'],
    onLifecycle: () => () => {},
  };
}

export interface BackgroundDeps {
  api: ApiClient;
  secure: NonNullable<LiveDeps['secure']>;
  db: Pick<MessageDb, 'upsert' | 'remove' | 'clearChat' | 'setUnread'>;
  onIncoming: (e: Parameters<NonNullable<LiveDeps['onIncoming']>>[0], state: AppState) => void;
  log?: LiveDeps['log'];
  pendingStore?: LiveDeps['pendingStore'];
}

/** A headless sync layer; `stop()` ends its work (the app calls it through bgRuntime before starting its own). */
export function createBackgroundSync(d: BackgroundDeps): MessageRuntime & { stop: () => void } {
  let state = initialState({ live: true });
  const persister = createPersister(d.db, (e) => d.log?.warn('bg_db_write_failed', { err: e }));
  let receipts = false;
  const dispatch = (a: Action) => {
    if (a.type === 'SET_SETTING' && a.key === 'readReceipts') receipts = true;
    const prev = state;
    state = reducer(prev, a);
    persister.apply(a, prev, state);
  };
  const live = createLiveSync({
    api: d.api, sockets: restSockets(d.api), dispatch, getState: () => state, toast: () => {}, log: d.log,
    secure: d.secure, onIncoming: (e) => d.onIncoming(e, state), pendingStore: d.pendingStore, background: true,
    retryPause: { first: 5_000, max: 60_000 },
  });
  let stopped = false;
  return {
    live, dispatch, getState: () => state, flush: () => persister.flush(), app: false, receiptsKnown: () => receipts,
    stop() {
      if (stopped) return;
      stopped = true;
      live.halt();
    },
  };
}

/** Texts waiting to go out (sent from a notification while offline, or queued in the app): media waits for the app. */
export function queuedTexts(s: Pick<AppState, 'messages'>): Message[] {
  return Object.values(s.messages).flat().filter((m) => m.senderId === 'me' && m.status === 'pending' && !m.failed && !m.media && !m.prepare);
}
