/**
 * Per-account brute-force lockout for password login (on top of the per-IP HTTP limits, which a
 * botnet spreads out). Keyed by the *normalised identifier* (email / E.164 mobile / username), not by
 * user id, so an unknown identifier is throttled exactly like a real one — the lockout never tells an
 * attacker whether an account exists.
 *
 * In-memory, like the HTTP rate limits: use a shared store (Redis) when running several instances.
 */
export interface LoginGuardOptions {
  maxFailures: number;
  lockoutMs: number;
  now?: () => number;
}

interface Entry { failures: number; firstAt: number; lockedUntil: number }

export class LoginGuard {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;

  constructor(private readonly opts: LoginGuardOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Seconds until this identifier may try again (0 = not locked). */
  lockedFor(key: string): number {
    const e = this.entries.get(key);
    if (!e) return 0;
    const t = this.now();
    if (e.lockedUntil > t) return Math.ceil((e.lockedUntil - t) / 1000);
    if (t - e.firstAt > this.opts.lockoutMs) this.entries.delete(key); // window over: start fresh
    return 0;
  }

  /** Records a failed attempt; returns the lockout in seconds if this failure triggered one. */
  fail(key: string): number {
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
      return Math.ceil(this.opts.lockoutMs / 1000);
    }
    this.prune(t);
    return 0;
  }

  /** A successful login (or a password reset) clears the identifier's history. */
  clear(key: string) {
    this.entries.delete(key);
  }

  /** Keep memory bounded under a spray of random identifiers. */
  private prune(t: number) {
    if (this.entries.size < 50_000) return;
    for (const [k, e] of this.entries) if (e.lockedUntil <= t && t - e.firstAt > this.opts.lockoutMs) this.entries.delete(k);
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
