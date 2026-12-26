import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { JWT } from 'google-auth-library';
import type { Config } from '../config/env.js';
import type { DB } from '../db/index.js';
import { sessions } from '../db/schema.js';
import { logger } from '../utils/logger.js';

/** What the phone gets. Never message content: chats are end-to-end encrypted, the server only knows who sent
 *  something to which chat. */
export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
  /** drop it if it can't be delivered in time (calls: ~ring time) */
  ttlSeconds?: number;
  /** 'normal': nothing to show (e.g. only a delivery tick), so it needn't wake a dozing phone */
  priority?: 'high' | 'normal';
}
export interface PushOptions {
  /** asked before each new try: false = no longer worth sending (message read, call over) */
  still?: () => boolean | Promise<boolean>;
  /** every try failed */
  onFailed?: () => void | Promise<void>;
}
export interface PushService { readonly enabled: boolean; sendToUser(userId: string, payload: PushPayload, opts?: PushOptions): Promise<void> }

export class NoPush implements PushService {
  readonly enabled = false;
  async sendToUser() {}
}

/** Waits between tries when Google's push service fails. */
export const pushRetry = { delaysMs: [2_000, 10_000, 60_000, 300_000, 900_000] };
const MAX_RETRY_AFTER_MS = 900_000;
/** worth another try: our access token, too many requests, or Google's own error */
const isTemporary = (status: number) => status === 401 || status === 429 || status >= 500;

/** For tests: records what would have been pushed. */
export class MemoryPush implements PushService {
  readonly enabled = true;
  readonly sent: { userId: string; payload: PushPayload }[] = [];
  async sendToUser(userId: string, payload: PushPayload) { this.sent.push({ userId, payload }); }
}

const DEFAULT_TTL = 28 * 86_400;

/** The FCM HTTP v1 request body for one device. Pure (unit-tested). No collapse_key: Google lets only 20 of those
 *  through at once per phone, then one every 3 minutes, which held back calls and messages. */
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
        priority: p.priority === 'normal' ? ('NORMAL' as const) : ('HIGH' as const),
        ttl: `${Math.max(0, Math.round(p.ttlSeconds ?? DEFAULT_TTL))}s`,
      },
    },
  };
}

/** FCM's error code (`UNREGISTERED`, `SENDER_ID_MISMATCH`, …) or its status, from an error body. */
export function fcmErrorCode(body: string): string {
  try {
    const e = (JSON.parse(body) as { error?: { status?: string; details?: { errorCode?: string }[] } }).error;
    const code = e?.details?.find((d) => d?.errorCode)?.errorCode ?? e?.status;
    if (typeof code === 'string') return code.slice(0, 40);
  } catch { /* not JSON */ }
  return /UNREGISTERED|SENDER_ID_MISMATCH|INVALID_ARGUMENT|NOT_FOUND/.exec(body)?.[0] ?? '';
}

/** dead: the token never works again (drop it). temporary: try again. permanent: our request or project is wrong. */
export function classifyFcmError(status: number, body: string): 'dead' | 'temporary' | 'permanent' {
  const code = fcmErrorCode(body);
  if (code === 'UNREGISTERED' || code === 'SENDER_ID_MISMATCH') return 'dead';
  if (status === 400 && /registration token/i.test(body)) return 'dead';
  if (isTemporary(status)) return 'temporary';
  return 'permanent';
}

/** FCM's answer for a token that will never work again (uninstalled, new token, another sender). A 404 for the
 *  project itself (wrong project id) is not about the token. */
export const isDeadToken = (status: number, body: string): boolean => classifyFcmError(status, body) === 'dead';

/** Firebase Cloud Messaging (HTTP v1) to every signed-in device of the user. */
export class FcmPush implements PushService {
  readonly enabled = true;
  private readonly jwt: JWT;
  private readonly url: string;

  constructor(private readonly db: DB, fcm: NonNullable<Config['fcm']>, private readonly fetchFn: typeof fetch = fetch) {
    this.jwt = new JWT({ email: fcm.clientEmail, key: fcm.privateKey, scopes: ['https://www.googleapis.com/auth/firebase.messaging'] });
    this.url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcm.projectId)}/messages:send`;
  }

  /** Resolves after the first try; later tries run in the background. */
  async sendToUser(userId: string, payload: PushPayload, opts: PushOptions = {}) {
    await this.attempt(userId, payload, opts, 0, Date.now() + (payload.ttlSeconds ?? DEFAULT_TTL) * 1000);
  }

  /** `only`: the devices the last try didn't reach (none given = every device). */
  private async attempt(userId: string, payload: PushPayload, opts: PushOptions, tries: number, until: number, only?: Set<string>): Promise<void> {
    let failed: Set<string> | undefined = only;
    let again = false;
    let reached = false;
    let wait = 0;
    try {
      const rows = await this.db
        .select({ id: sessions.id, token: sessions.pushToken })
        .from(sessions)
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), isNotNull(sessions.pushToken)));
      const tokens = [...new Map(rows.filter((r) => r.token && (!only || only.has(r.token))).map((r) => [r.token!, r.id])).entries()];
      if (!tokens.length) return;
      const { token: access } = await this.jwt.getAccessToken();
      if (!access) throw new Error('no FCM access token');
      const ttlSeconds = tries && payload.ttlSeconds !== undefined ? Math.max(1, Math.ceil((until - Date.now()) / 1000)) : payload.ttlSeconds;
      const body = { ...payload, ttlSeconds };
      failed = new Set();
      await Promise.all(tokens.map(async ([token, sessionId]) => {
        const res = await this.fetchFn(this.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
          body: JSON.stringify(fcmMessage(token, body)),
        }).catch((err: Error) => {
          logger.warn('push failed', { err: err.message, type: payload.data?.type });
          return null;
        });
        if (!res) {
          failed!.add(token);
          return;
        }
        if (res.ok) { reached = true; return; }
        const text = await res.text().catch(() => '');
        const kind = classifyFcmError(res.status, text);
        if (kind === 'dead') {
          await this.db.update(sessions).set({ pushToken: null }).where(eq(sessions.id, sessionId));
        } else if (kind === 'permanent') {
          // only the status and FCM's code, never the payload
          const code = fcmErrorCode(text);
          if (res.status === 404) logger.error('fcm project or endpoint not found: check FCM_PROJECT_ID', { status: res.status, code });
          else logger.warn('fcm refused the push', { status: res.status, code, type: payload.data?.type });
        } else {
          logger.warn('fcm send failed', { status: res.status, type: payload.data?.type });
          failed!.add(token);
          wait = Math.max(wait, Math.min((Number(res.headers.get('retry-after')) || 0) * 1000, MAX_RETRY_AFTER_MS));
        }
      }));
      again = failed.size > 0;
      // no phone got it and none is worth another try: the caller can owe it again
      if (!again && !reached) await Promise.resolve(opts.onFailed?.()).catch(() => {});
    } catch (err) {
      logger.warn('push failed', { err: (err as Error).message, type: payload.data?.type });
      again = true;
    }
    if (!again) return;
    const delay = Math.max(wait, pushRetry.delaysMs[tries] ?? 0);
    if (tries >= pushRetry.delaysMs.length || Date.now() + delay >= until) {
      await Promise.resolve(opts.onFailed?.()).catch(() => {});
      return;
    }
    const t = setTimeout(() => void (async () => {
      if (opts.still && !(await opts.still())) return;
      await this.attempt(userId, payload, opts, tries + 1, until, failed);
    })().catch((err: Error) => logger.warn('push retry failed', { err: err.message, type: payload.data?.type })), delay);
    t.unref?.();
  }
}
