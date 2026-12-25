import { ipKeyGenerator, rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import type { Config } from '../config/env.js';
import { classifyIdentifier } from '../utils/identity.js';

/** HTTP rate limits (in-memory store — swap for `rate-limit-redis` when running several instances). Auth endpoints
 *  are tight per IP; the general API limit is per signed-in user. */
/** Single-number lookups allowed per user per 15 minutes (before RATE_LIMIT_MULTIPLIER). */
export const NUMBER_LOOKUP_LIMIT = 30;

/** The caller's address (an IPv6 home network counts as one). */
export const clientIp = (req: Request) => ipKeyGenerator(req.ip ?? '0.0.0.0');

export function createLimiters(config: Config) {
  const m = config.rateLimitMultiplier;
  const make = (windowMs: number, limit: number, keyBy: 'ip' | 'user' | 'account' = 'ip'): RateLimitRequestHandler =>
    rateLimit({
      windowMs,
      limit: Math.max(1, Math.round(limit * m)),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (req: Request) => (keyBy === 'user' && req.auth ? `u:${req.auth.userId}` : `${(keyBy === 'account' && accountKey(req)) || ''}${clientIp(req)}`),
      handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests — try again in a little while' } }),
    });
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
    /** coarse DoS guard for everything */
    global: make(60_000, 1000),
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
    refresh: make(60_000, 30),
    // its own bucket: a refused logout would leave the session valid, and people share an address
    logout: make(60_000, 120),
    /** delivery confirmations from pushes: signed, one per push; many phones share a mobile network's address */
    pushDelivered: make(60_000, 600),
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
