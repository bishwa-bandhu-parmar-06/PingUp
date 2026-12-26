import { createHash } from 'node:crypto';
import { ipKeyGenerator, rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Config } from '../config/env.js';
import type { AppContext } from '../context.js';
import { verifyAccess } from '../services/token.service.js';
import { bearer } from './auth.js';
import { classifyIdentifier } from '../utils/identity.js';

/** HTTP rate limits (in-memory store — swap for `rate-limit-redis` when running several instances). Auth endpoints
 *  are tight per IP; the general API limit is per signed-in user. */
/** Single-number lookups allowed per user per 15 minutes (before RATE_LIMIT_MULTIPLIER). */
export const NUMBER_LOOKUP_LIMIT = 30;

/** The caller's address (an IPv6 home network counts as one). */
export const clientIp = (req: Request) => ipKeyGenerator(req.ip ?? '0.0.0.0');

/** Finds who a signed request is for (null = bad token). The token is the proof, so its owner gets the bucket. */
export type SignedKey = (req: Request) => string | null;
type Keyed = Request & { rlKey?: string | null; rlUser?: string | null };
const safeKey = (key: SignedKey, req: Request) => { try { const k = key(req); return k ? k.slice(0, 200) : null; } catch { return null; } };

export function createLimiters(config: Config) {
  const m = config.rateLimitMultiplier;
  const scaled = (n: number) => Math.max(1, Math.round(n * m));
  const handler = (_req: Request, res: Response) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests — try again in a little while' } });
  const custom = (windowMs: number, limit: number, keyGenerator: (req: Request) => string, extra: { skip?: (req: Request) => boolean; skipSuccessfulRequests?: boolean } = {}) =>
    rateLimit({ windowMs, limit: scaled(limit), standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator, handler, ...extra });
  const make = (windowMs: number, limit: number, keyBy: 'ip' | 'user' | 'account' = 'ip'): RateLimitRequestHandler =>
    custom(windowMs, limit, (req: Request) => (keyBy === 'user' && req.auth ? `u:${req.auth.userId}` : `${(keyBy === 'account' && accountKey(req)) || ''}${clientIp(req)}`));
  /** Signed links (no sign-in): a bucket per token owner, a small per-address budget for bad tokens, and a high
   *  per-address ceiling (one mobile-network address can carry thousands of phones). */
  const signed = (perOwner: number, badPerIp: number, ipCeiling: number) => {
    const owner = custom(60_000, perOwner, (req) => `s:${(req as Keyed).rlKey}`, { skip: (req) => !(req as Keyed).rlKey });
    const bad = custom(60_000, badPerIp, clientIp, { skip: (req) => !!(req as Keyed).rlKey });
    const ceiling = custom(60_000, ipCeiling, clientIp);
    return (key: SignedKey) => [
      (req: Request, _res: Response, next: NextFunction) => { (req as Keyed).rlKey = safeKey(key, req); next(); },
      ceiling, bad, owner,
    ];
  };
  /** the signed-in user of a valid access token (signature only: this just picks a bucket) */
  const tokenUser = (req: Request) => {
    const r = req as Keyed;
    if (r.rlUser !== undefined) return r.rlUser;
    const t = bearer(req.headers.authorization);
    try { r.rlUser = t ? verifyAccess({ config } as AppContext, t).sub : null; } catch { r.rlUser = null; }
    return r.rlUser;
  };
  const globalUser = custom(60_000, 1000, (req) => `u:${tokenUser(req)}`, { skip: (req) => !tokenUser(req) });
  const globalIp = custom(60_000, 3000, clientIp, { skip: (req) => !!tokenUser(req) });
  const refreshTokenKey = (req: Request) => {
    const t = (req.body as { refreshToken?: unknown } | undefined)?.refreshToken;
    return typeof t === 'string' && t.length >= 16 && t.length <= 512 ? createHash('sha256').update(t).digest('base64url').slice(0, 22) : null;
  };
  /** the account a signed-out request names, whichever way it is typed */
  const accountKey = (req: Request) => {
    const b = req.body as { identifier?: unknown; email?: unknown; challengeToken?: unknown } | undefined;
    // Forgot PIN names the account by its sign-in token (only a key here: the service checks the token itself)
    const sub = typeof b?.challengeToken === 'string' ? jwt.decode(b.challengeToken)?.sub : undefined;
    if (typeof sub === 'string') return `a:user:${sub.slice(0, 64)}|`;
    const typed = b?.identifier ?? b?.email;
    const id = typeof typed === 'string' ? classifyIdentifier(typed, config.defaultCountry) : undefined;
    return id && `a:${id.kind}:${id.value}|`;
  };
  return {
    /** coarse DoS guard for everything: per signed-in user, else per address (higher: shared mobile networks) */
    global: [globalUser, globalIp],
    signup: make(60 * 60_000, 10),
    login: make(15 * 60_000, 20),
    // sign-in steps after the password: their own buckets (each attempt is also limited per account)
    twoStepVerify: make(15 * 60_000, 20),
    passkeyLogin: make(15 * 60_000, 40),
    // signed out: few codes per account + address, so a stranger can't use up the owner's, and more per address
    // (people share one on a mobile network). ACCOUNT_CODES in auth.service caps one inbox over all addresses.
    otpSend: [make(15 * 60_000, 60), make(15 * 60_000, 5, 'account')],
    otpSendIp: make(15 * 60_000, 60),
    otpVerify: make(15 * 60_000, 60),
    // signed in: per user, whatever network they are on
    otpSendUser: make(15 * 60_000, 10, 'user'),
    otpVerifyUser: make(15 * 60_000, 20, 'user'),
    availability: make(60_000, 60),
    // per refresh token (one device), a high per-address ceiling, and failed refreshes on a small per-address budget
    refresh: [
      custom(60_000, 20, (req) => `r:${refreshTokenKey(req)}`, { skip: (req) => !refreshTokenKey(req) }),
      custom(60_000, 600, clientIp),
      custom(60_000, 60, clientIp, { skipSuccessfulRequests: true }),
    ],
    // its own bucket: a refused logout would leave the session valid, and people share an address
    logout: make(60_000, 120),
    /** delivery confirmations from pushes: per signed recipient; many phones share a mobile network's address */
    pushDelivered: signed(600, 60, 6000),
    /** Decline / Ringing from a call notification: per call and person (the push's token) */
    callPush: signed(30, 30, 600),
    /** per user, after authentication */
    api: make(60_000, 300, 'user'),
    search: make(60_000, 30, 'user'),
    upload: make(60_000, 30, 'user'),
    // identity-key lookups (contact sync, new chats): its own bucket so media sends never starve it
    identities: make(60_000, 60, 'user'),
    /** Google sign-in: per IP, like login */
    google: make(15 * 60_000, 20),
    /** mobile / username setup: per user */
    profileSetup: make(15 * 60_000, 10, 'user'),
    /** hashed contact sync: 20 batches of ≤500 per 15 min per user (≈10k numbers) — limits enumeration */
    contactSync: make(15 * 60_000, 20, 'user'),
    /** "is this one typed number on PingUp?" (New chat search, debounced): 30 per 15 min per user, so it can't walk number ranges */
    numberLookup: make(15 * 60_000, NUMBER_LOOKUP_LIMIT, 'user'),
    /** abuse reports: 20 per hour per user — enough for real use, too few to flood the queue */
    report: make(60 * 60_000, 20, 'user'),
    /** opt-in crash reports: 20 uploads (≤5 each) per hour per user */
    crashReport: make(60 * 60_000, 20, 'user'),
    /** GIF search (cached 10 min) and the file proxy (a grid of previews per page) */
    gifSearch: make(60_000, 60, 'user'),
    gifMedia: make(60_000, 300, 'user'),
    /** account deletion attempts (password / code checks): per user */
    accountDelete: make(15 * 60_000, 10, 'user'),
  };
}
export type Limiters = ReturnType<typeof createLimiters>;
