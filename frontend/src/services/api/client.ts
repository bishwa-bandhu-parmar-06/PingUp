/** PingUp API client — framework-free so it can be unit-tested in Node. */
import { getLocale, translate } from '@/i18n/core';

export interface TokenStorage {
  /** null = signed out; throws when it couldn't be read just now */
  get(): Promise<StoredSession | null>;
  set(session: StoredSession): Promise<void>;
  clear(): Promise<void>;
}
export interface StoredSession { refreshToken: string; deviceId: string; userId?: string }

export interface AuthPayload {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  deviceId: string;
  user: ApiUser;
}
export interface ApiUser {
  id: string;
  name: string;
  username: string;
  email: string;
  /** the owner proved the address (emailed code or Google) */
  emailVerified?: boolean;
  googleLinked?: boolean;
  /** null until a Google sign-in user adds one */
  mobile: string | null;
  about: string;
  avatarUrl: string | null;
  /** signed in with Google and hasn't added a mobile number yet */
  needsMobileSetup?: boolean;
  hasPassword?: boolean;
  /** DPDP consent record (servers from Dec 2026) */
  consent?: { termsVersion: string | null; acceptedAt: string | null; ageConfirmed: boolean; currentVersion: string; needsConsent: boolean };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: { fields?: Record<string, string>; field?: string; [k: string]: unknown },
  ) {
    super(message);
    this.name = 'ApiError';
  }
  /** offline / DNS / timeout — the request never got an answer */
  get isNetwork() { return this.status === 0; }
  /** first field-level message, for showing under an input */
  fieldError(field: string): string | undefined {
    if (this.details?.fields?.[field]) return this.details.fields[field];
    if (this.details?.field === field) return this.message;
    return undefined;
  }
}

/** Server error codes shown in the app's language (the server's own text is English). */
const CODE_TEXT: Record<string, string> = {
  network: 'auth.cantReachPingUp',
  rate_limited: 'errors.rateLimited',
  pin_locked: 'errors.pinLocked',
  not_found: 'errors.notFound',
  payload_too_large: 'errors.tooLarge',
  admins_only: 'errors.adminsOnly',
  schedule_too_soon: 'errors.scheduleTooSoon',
  schedule_too_far: 'errors.scheduleTooFar',
  invalid_send_at: 'errors.scheduleTooSoon',
  too_many_scheduled: 'errors.tooManyScheduled',
  too_many_passkeys: 'errors.tooManyPasskeys',
  passkey_invalid: 'errors.passkeyInvalid',
  passkey_unknown: 'errors.passkeyInvalid',
  passkey_challenge_expired: 'errors.tryAgainFresh',
  two_step_expired: 'errors.twoStepExpired',
  weak_pin: 'errors.weakPin',
  email_not_verified: 'errors.emailNotVerified',
  community_full: 'errors.communityFull',
  too_many_groups: 'errors.tooManyGroups',
  group_full: 'errors.groupFull',
  last_admin: 'errors.lastAdmin',
  community_owner: 'errors.lastAdmin',
  you_blocked: 'errors.youBlocked',
};

/** Text for a failed call: known codes translated; otherwise the server's reason on an English phone, else
 *  `fallback` (default: a generic "something went wrong"). `local`: other errors carry the app's own (translated) text. */
export function errorText(e: unknown, fallback?: string, opts?: { local?: boolean }): string {
  const fb = fallback ?? translate('common.somethingWrong');
  if (!(e instanceof ApiError)) return opts?.local && e instanceof Error && e.message ? e.message : fb;
  const key = CODE_TEXT[e.code] ?? (e.isNetwork ? CODE_TEXT.network : undefined);
  if (key) return translate(key);
  return getLocale() === 'en' && e.message ? e.message : fb;
}

/** Codes meaning "this session is over" → clear it. Anything else keeps the user signed in. */
const DEAD_SESSION = new Set([
  'invalid_refresh', 'refresh_expired', 'refresh_reused', 'invalid_refresh_token', 'refresh_token_reused', 'session_revoked', 'unauthorized',
  /** single-device login: this phone was replaced by a newer sign-in */
  'signed_in_elsewhere',
]);
/** Codes meaning "the access token needs a refresh". */
const STALE_ACCESS = new Set(['token_expired', 'invalid_token', 'session_revoked']);

export interface ApiClientOptions {
  baseUrl: string;
  storage: TokenStorage;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** called once when the server ends the session (not on network failures). `userId` is the account the session
   *  belonged to (read before the stored session is cleared), e.g. to wipe its local data. */
  onSessionEnded?: (reason: string, userId?: string) => void;
  /** Refresh tokens whose server-side revoke couldn't be sent (logout while offline). They're retried on the next
   *  login and by flushRevokes(), so a token from a lost/sold phone doesn't stay valid. */
  revokeQueue?: { get(): Promise<string[]>; set(tokens: string[]): Promise<void> };
  device?: { name?: string; platform?: 'ios' | 'android' | 'web' | 'other' };
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** default true: attach the access token (and refresh it if needed) */
  auth?: boolean;
  signal?: AbortSignal;
}

export function createApiClient(opts: ApiClientOptions) {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, '') + '/api/v1';
  let accessToken: string | null = null;
  let accessExp = 0;
  let refreshing: Promise<string> | null = null;

  const setAccess = (token: string | null, expiresIn = 0) => {
    accessToken = token;
    // refresh a minute early so requests don't race the expiry
    accessExp = token ? Date.now() + Math.max(0, expiresIn - 60) * 1000 : 0;
  };

  async function raw<T>(path: string, o: RequestOptions, token: string | null): Promise<T> {
    const qs = o.query
      ? '?' + Object.entries(o.query).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
      : '';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15_000);
    o.signal?.addEventListener('abort', () => ctrl.abort());
    let res: Response;
    try {
      res = await doFetch(base + path + qs, {
        method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
        headers: {
          Accept: 'application/json',
          ...(o.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
        signal: ctrl.signal,
      });
    } catch {
      throw new ApiError(0, 'network', translate('auth.cantReachPingUp'));
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 204) return undefined as T;
    const json = (await res.json().catch(() => null)) as { error?: { code: string; message: string; details?: ApiError['details'] } } | null;
    if (!res.ok) {
      const e = json?.error;
      throw new ApiError(res.status, e?.code ?? `http_${res.status}`, e?.message ?? translate('common.somethingWrong'), e?.details);
    }
    return json as T;
  }

  let ending: Promise<void> | null = null;
  /** Idempotent: force_logout + session:revoked + a failed refresh can all report the same end. */
  function endSession(reason: string): Promise<void> {
    ending ??= (async () => {
      setAccess(null);
      const userId = (await opts.storage.get().catch(() => null))?.userId;
      await opts.storage.clear();
      opts.onSessionEnded?.(reason, userId);
    })().finally(() => { ending = null; });
    return ending;
  }

  /** Single-flight: concurrent callers share one refresh (the server rotates the token each time). */
  function refresh(): Promise<string> {
    refreshing ??= (async () => {
      try {
        // unreadable just now: tried again later like being offline, never a sign-out
        const stored = await opts.storage.get().catch(() => { throw new ApiError(0, 'storage', translate('auth.cantReachPingUp')); });
        if (!stored) throw new ApiError(401, 'no_session', 'Please log in');
        const r = await raw<AuthPayload>('/auth/refresh', { body: { refreshToken: stored.refreshToken, device: opts.device } }, null);
        await opts.storage.set({ refreshToken: r.refreshToken, deviceId: r.deviceId, userId: r.user.id });
        setAccess(r.accessToken, r.expiresIn);
        return r.accessToken;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) await endSession(err.code);
        throw err;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function validAccess(): Promise<string> {
    if (accessToken && Date.now() < accessExp) return accessToken;
    return refresh();
  }

  async function request<T>(path: string, o: RequestOptions = {}): Promise<T> {
    if (o.auth === false) return raw<T>(path, o, null);
    const token = await validAccess();
    try {
      return await raw<T>(path, o, token);
    } catch (err) {
      // the token went stale between our check and the server's: refresh once and retry
      if (err instanceof ApiError && err.status === 401 && STALE_ACCESS.has(err.code)) {
        if (accessToken === token) setAccess(null);
        const fresh = await refresh();
        return raw<T>(path, o, fresh);
      }
      throw err;
    }
  }

  /** Store a fresh login/signup/reset result. */
  async function adopt(r: AuthPayload) {
    await opts.storage.set({ refreshToken: r.refreshToken, deviceId: r.deviceId, userId: r.user.id });
    setAccess(r.accessToken, r.expiresIn);
    void flushRevokes(); // we're evidently online: revoke tokens from an earlier offline logout
    return r;
  }

  /** the server didn't act on it (offline, down, too many requests): the token still works */
  const notRevoked = (err: unknown) => err instanceof ApiError && (err.isNetwork || err.status >= 500 || err.status === 429);

  let flushing: Promise<void> | null = null;
  /** Retry the server-side revoke of tokens from offline logouts. Kept only while the server can't be asked. */
  function flushRevokes(): Promise<void> {
    const q = opts.revokeQueue;
    if (!q) return Promise.resolve();
    flushing ??= (async () => {
      const pending = await q.get().catch(() => [] as string[]);
      if (!pending.length) return;
      const keep: string[] = [];
      for (const refreshToken of pending) {
        try {
          await raw('/auth/logout', { body: { refreshToken } }, null);
        } catch (err) {
          // any other 4xx means the token is already dead (expired / revoked): nothing left to do
          if (notRevoked(err)) keep.push(refreshToken);
        }
      }
      await q.set(keep).catch(() => {});
    })().finally(() => { flushing = null; });
    return flushing;
  }

  return {
    request,
    adopt,
    refresh,
    /** for the socket handshake */
    getAccessToken: validAccess,
    /** (true when it can't be read just now: someone may well be signed in) */
    hasSession: () => opts.storage.get().then((s) => !!s, () => true),
    /** server id of the signed-in user (stored with the session) */
    currentUserId: async () => (await opts.storage.get().catch(() => null))?.userId,
    /** Logout this device: the server revokes its refresh token. Local state is cleared even offline. */
    async logout() {
      const stored = await opts.storage.get().catch(() => null);
      try {
        if (stored) await raw('/auth/logout', { body: { refreshToken: stored.refreshToken } }, null);
      } catch (err) {
        // offline (or the server refused for now): still sign out locally, and revoke the token later
        if (stored && opts.revokeQueue && notRevoked(err)) {
          const q = opts.revokeQueue;
          await q.get().then((list) => q.set([...list.filter((t) => t !== stored.refreshToken), stored.refreshToken].slice(-10))).catch(() => {});
        }
      }
      await endSession('logged_out');
    },
    endSession,
    flushRevokes,
    isDeadSessionCode: (code: string) => DEAD_SESSION.has(code),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
