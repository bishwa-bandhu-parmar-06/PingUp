import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { JWT } from 'google-auth-library';
import type { Config } from '../config/env.js';
import type { DB } from '../db/index.js';
import { sessions } from '../db/schema.js';
import { logger } from '../utils/logger.js';

/**
 * What the phone gets. Always a *data-only* FCM message (no "notification" block): the app's own
 * background task builds the notification from it, with the user's tones / vibration / light / priority
 * — even when PingUp is closed. Never message content: chats are end-to-end encrypted, the server only
 * knows who sent something to which chat.
 *
 * `title` / `body` travel as `h` / `b` (a `title` key would make expo-notifications show it raw).
 */
export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
  /** drop it if it can't be delivered in time (calls: ~ring time) */
  ttlSeconds?: number;
  /** a newer push with the same key replaces an undelivered older one (e.g. one per chat) */
  collapseKey?: string;
}
export interface PushService { readonly enabled: boolean; sendToUser(userId: string, payload: PushPayload): Promise<void> }

export class NoPush implements PushService {
  readonly enabled = false;
  async sendToUser() {}
}

/** For tests: records what would have been pushed. */
export class MemoryPush implements PushService {
  readonly enabled = true;
  readonly sent: { userId: string; payload: PushPayload }[] = [];
  async sendToUser(userId: string, payload: PushPayload) { this.sent.push({ userId, payload }); }
}

const DEFAULT_TTL = 28 * 86_400;

/** The FCM HTTP v1 request body for one device. Pure (unit-tested). */
export function fcmMessage(token: string, p: PushPayload) {
  const data: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.data ?? {})) if (typeof v === 'string' && k !== 'title' && k !== 'message' && k !== 'body') data[k] = v;
  data.h = p.title.slice(0, 120);
  data.b = p.body.slice(0, 240);
  return {
    message: {
      token,
      data,
      android: {
        priority: 'HIGH' as const,
        ttl: `${Math.max(0, Math.round(p.ttlSeconds ?? DEFAULT_TTL))}s`,
        ...(p.collapseKey ? { collapse_key: p.collapseKey.slice(0, 64) } : {}),
      },
    },
  };
}

/** FCM's answer for a token that will never work again (uninstalled, new token, wrong project). */
export function isDeadToken(status: number, body: string): boolean {
  return status === 404 || (status === 400 && /registration token|INVALID_ARGUMENT/i.test(body) && /token/i.test(body)) || /UNREGISTERED/.test(body);
}

/** Firebase Cloud Messaging (HTTP v1) to every signed-in device of the user. */
export class FcmPush implements PushService {
  readonly enabled = true;
  private readonly jwt: JWT;
  private readonly url: string;

  constructor(private readonly db: DB, fcm: NonNullable<Config['fcm']>, private readonly fetchFn: typeof fetch = fetch) {
    this.jwt = new JWT({ email: fcm.clientEmail, key: fcm.privateKey, scopes: ['https://www.googleapis.com/auth/firebase.messaging'] });
    this.url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcm.projectId)}/messages:send`;
  }

  async sendToUser(userId: string, payload: PushPayload) {
    try {
      const rows = await this.db
        .select({ id: sessions.id, token: sessions.pushToken })
        .from(sessions)
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), isNotNull(sessions.pushToken)));
      const tokens = [...new Map(rows.filter((r) => r.token).map((r) => [r.token!, r.id])).entries()];
      if (!tokens.length) return;
      const { token: access } = await this.jwt.getAccessToken();
      if (!access) throw new Error('no FCM access token');
      await Promise.all(tokens.map(async ([token, sessionId]) => {
        const res = await this.fetchFn(this.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
          body: JSON.stringify(fcmMessage(token, payload)),
        });
        if (res.ok) return;
        const text = await res.text().catch(() => '');
        if (isDeadToken(res.status, text)) {
          await this.db.update(sessions).set({ pushToken: null }).where(eq(sessions.id, sessionId));
        } else {
          logger.warn('fcm send failed', { status: res.status, type: payload.data?.type });
        }
      }));
    } catch (err) {
      logger.warn('push failed', { err: (err as Error).message, type: payload.data?.type });
    }
  }
}
