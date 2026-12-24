import type { Config } from './config/env.js';
import type { GoogleVerifier } from './services/google.service.js';
import type { DB } from './db/index.js';
import type { Mailer } from './services/mail.service.js';
import type { PresenceStore } from './services/presence.js';
import type { PushService } from './services/push.service.js';
import type { Realtime } from './services/realtime.js';

/** Everything a request/socket handler needs — injected so tests can swap any piece. */
export interface AppContext {
  config: Config;
  db: DB;
  mailer: Mailer;
  realtime: Realtime;
  presence: PresenceStore;
  push: PushService;
  /** Google ID-token verifier; undefined when GOOGLE_CLIENT_ID isn't set */
  google?: GoogleVerifier;
  /** live 1-to-1 calls (set once the call manager exists): Decline from the notification */
  calls?: {
    declineFromPush(callId: string, token: string): Promise<{ declined: boolean }>;
    current(userId: string): { callId: string; state: 'ringing' | 'ongoing'; role: 'caller' | 'callee'; held?: 'me' | 'peer'; waiting?: boolean } | null;
    /** call waiting / hold: every call I'm in */
    all(userId: string): { callId: string; state: 'ringing' | 'ongoing'; role: 'caller' | 'callee'; held?: 'me' | 'peer'; waiting?: boolean }[];
  };
  /** live group calls (set once the group call manager exists): Decline from the notification */
  groupCalls?: {
    declineFromPush(roomId: string, token: string): Promise<{ declined: boolean }>;
    current(userId: string): { roomId: string; state: 'joined' | 'ringing' | 'waiting' } | null;
  };
}
