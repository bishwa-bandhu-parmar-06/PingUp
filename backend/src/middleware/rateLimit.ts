import { ipKeyGenerator, rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import type { Request } from 'express';
import type { Config } from '../config/env.js';

/**
 * HTTP rate limits (in-memory store — swap for `rate-limit-redis` when running several instances).
 * Auth endpoints are tight per IP; the general API limit is per signed-in user.
 */
/** Single-number lookups allowed per user per 15 minutes (before RATE_LIMIT_MULTIPLIER). */
export const NUMBER_LOOKUP_LIMIT = 30;

export function createLimiters(config: Config) {
  const m = config.rateLimitMultiplier;
  const make = (windowMs: number, limit: number, keyBy: 'ip' | 'user' = 'ip'): RateLimitRequestHandler =>
    rateLimit({
      windowMs,
      limit: Math.max(1, Math.round(limit * m)),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (req: Request) => (keyBy === 'user' && req.auth ? `u:${req.auth.userId}` : ipKeyGenerator(req.ip ?? '0.0.0.0')),
      handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests — try again in a little while' } }),
    });
  return {
    /** coarse DoS guard for everything */
    global: make(60_000, 1000),
    signup: make(60 * 60_000, 10),
    login: make(15 * 60_000, 20),
    otpSend: make(15 * 60_000, 5),
    otpVerify: make(15 * 60_000, 20),
    availability: make(60_000, 60),
    refresh: make(60_000, 30),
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
    /** account deletion attempts (password / code checks): per user */
    accountDelete: make(15 * 60_000, 10, 'user'),
  };
}
export type Limiters = ReturnType<typeof createLimiters>;
