/**
 * Per-account brute-force lockout for password login (on top of the per-IP HTTP limits, which a
 * botnet spreads out). Keyed by the *normalised identifier* (email / E.164 mobile / username), not by
 * user id, so an unknown identifier is throttled exactly like a real one — the lockout never tells an
 * attacker whether an account exists.
 *
 * Held in memory and mirrored to the `login_lockouts` table (see `persistLoginGuard`), so a restart
 * doesn't hand an attacker a fresh set of tries. Entries are keyed by a SHA-256 of the identifier, so
 * neither memory dumps nor the table hold the email / number itself. Several instances still each keep
 * their own copy between restarts — use a shared store (Redis) for that.
 */
import { createHash } from 'node:crypto';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { loginLockouts } from '../db/schema.js';
import { logger } from '../utils/logger.js';
export interface LoginGuardOptions {
  maxFailures: number;
  lockoutMs: number;
  now?: () => number;
}

export interface GuardEntry { failures: number; firstAt: number; lockedUntil: number }
type Entry = GuardEntry;

/** stored / map key: never the identifier itself */
export const guardKey = (key: string) => createHash('sha256').update(key).digest('hex');

export class LoginGuard {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  /** called after every change (entry = null: forgotten), to mirror it to the database */
  onChange?: (hash: string, entry: GuardEntry | null) => void;

  constructor(private readonly opts: LoginGuardOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Seconds until this identifier may try again (0 = not locked). */
  lockedFor(id: string): number {
    const key = guardKey(id);
    const e = this.entries.get(key);
    if (!e) return 0;
    const t = this.now();
    if (e.lockedUntil > t) return Math.ceil((e.lockedUntil - t) / 1000);
    if (t - e.firstAt > this.opts.lockoutMs) this.forget(key); // window over: start fresh
    return 0;
  }

  /** Records a failed attempt; returns the lockout in seconds if this failure triggered one. */
  fail(id: string): number {
    const key = guardKey(id);
    const t = this.now();
    let e = this.entries.get(key);
    if (!e || (e.lockedUntil <= t && t - e.firstAt > this.opts.lockoutMs)) {
      e = { failures: 0, firstAt: t, lockedUntil: 0 };
      this.entries.set(key, e);
    }
    e.failures++;
    if (e.failures >= this.opts.maxFailures) {
      e.lockedUntil = t + this.opts.lockoutMs;
      e.failures = 0;
      e.firstAt = t;
      this.onChange?.(key, { ...e });
      return Math.ceil(this.opts.lockoutMs / 1000);
    }
    this.onChange?.(key, { ...e });
    this.prune(t);
    return 0;
  }

  /** A successful login (or a password reset) clears the identifier's history. */
  clear(id: string) {
    this.forget(guardKey(id));
  }

  /** Loads entries saved before a restart (already-expired ones are skipped). */
  hydrate(rows: { hash: string; entry: GuardEntry }[]) {
    const t = this.now();
    for (const r of rows) {
      if (r.entry.lockedUntil <= t && t - r.entry.firstAt > this.opts.lockoutMs) continue;
      if (!this.entries.has(r.hash)) this.entries.set(r.hash, { ...r.entry });
    }
  }

  private forget(key: string) {
    if (this.entries.delete(key)) this.onChange?.(key, null);
  }

  /** Keep memory bounded under a spray of random identifiers. */
  private prune(t: number) {
    if (this.entries.size < 50_000) return;
    for (const [k, e] of this.entries) if (e.lockedUntil <= t && t - e.firstAt > this.opts.lockoutMs) this.forget(k);
  }
}

const guards = new WeakMap<object, LoginGuard>();
/** One guard per server (keyed by its config object, so every test server starts clean). */
export function loginGuardFor(config: { login: { maxFailures: number; lockoutMinutes: number } }): LoginGuard {
  let g = guards.get(config);
  if (!g) {
    g = new LoginGuard({ maxFailures: config.login.maxFailures, lockoutMs: config.login.lockoutMinutes * 60_000 });
    guards.set(config, g);
  }
  return g;
}

/**
 * Mirrors a server's login guard to the `login_lockouts` table: loads what was saved before a restart,
 * then writes each change (best effort — a failed write only costs the lockout its restart-survival).
 */
export async function persistLoginGuard(ctx: AppContext): Promise<void> {
  const guard = loginGuardFor(ctx.config);
  const rows = await ctx.db.select().from(loginLockouts);
  guard.hydrate(rows.map((r) => ({ hash: r.keyHash, entry: { failures: r.failures, firstAt: r.firstAt.getTime(), lockedUntil: r.lockedUntil?.getTime() ?? 0 } })));
  guard.onChange = (hash, e) => {
    const write = e
      ? ctx.db
          .insert(loginLockouts)
          .values({ keyHash: hash, failures: e.failures, firstAt: new Date(e.firstAt), lockedUntil: e.lockedUntil ? new Date(e.lockedUntil) : null })
          .onConflictDoUpdate({
            target: loginLockouts.keyHash,
            set: { failures: e.failures, firstAt: new Date(e.firstAt), lockedUntil: e.lockedUntil ? new Date(e.lockedUntil) : null },
          })
      : ctx.db.delete(loginLockouts).where(eq(loginLockouts.keyHash, hash));
    void Promise.resolve(write).catch((err: unknown) => logger.warn('login lockout not saved', { error: String(err) }));
  };
}

/** Housekeeping: rows whose lockout and failure window have both passed. */
export async function purgeLoginLockouts(ctx: AppContext, now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - ctx.config.login.lockoutMinutes * 60_000);
  await ctx.db
    .delete(loginLockouts)
    .where(and(lt(loginLockouts.firstAt, cutoff), or(isNull(loginLockouts.lockedUntil), lt(loginLockouts.lockedUntil, now))));
}
