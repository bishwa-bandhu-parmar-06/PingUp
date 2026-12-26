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
    /** the phone rings from the push: the caller sees "Ringing" */
    ringingFromPush(callId: string, token: string): { ringing: boolean };
    current(userId: string): { callId: string; state: 'ringing' | 'ongoing'; role: 'caller' | 'callee'; held?: 'me' | 'peer'; waiting?: boolean } | null;
    /** call waiting / hold: every call I'm in */
    all(userId: string): { callId: string; state: 'ringing' | 'ongoing'; role: 'caller' | 'callee'; held?: 'me' | 'peer'; waiting?: boolean }[];
    /** moved into a group call by Add participant: what call:to-group said */
    movedTo(userId: string): ({ callId: string } & Record<string, unknown>) | null;
  };
  /** live group calls (set once the group call manager exists): Decline from the notification */
  groupCalls?: {
    declineFromPush(roomId: string, token: string): Promise<{ declined: boolean }>;
    current(userId: string): { roomId: string; state: 'joined' | 'ringing' | 'waiting' } | null;
    /** what gcall:incoming said, for a phone that rebuilds the ring screen (cold start) */
    incomingFor(userId: string): Promise<Record<string, unknown> | null>;
  };
}
