/**
 * Sliding-window rate limiter + minimum gap between actions.
 * Used to stop rapid-fire sends / double taps. UX protection only — the server
 * must rate-limit too (a scripted client never touches this code).
 */
export interface RateLimiter {
  /** Returns true if the action may proceed (and records it). */
  tryAcquire(key?: string, now?: number): boolean;
  reset(key?: string): void;
}

export function createRateLimiter({ max, windowMs, minGapMs = 0 }: { max: number; windowMs: number; minGapMs?: number }): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    tryAcquire(key = '_', now = Date.now()) {
      const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      const last = list[list.length - 1];
      if (list.length >= max || (last !== undefined && now - last < minGapMs)) {
        hits.set(key, list);
        return false;
      }
      list.push(now);
      hits.set(key, list);
      return true;
    },
    reset(key) {
      if (key === undefined) hits.clear();
      else hits.delete(key);
    },
  };
}

/** Wraps a callback so repeat calls within `ms` are ignored (double-tap guard). */
export function throttleLeading<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let last = -Infinity;
  return (...args: A) => {
    const now = Date.now();
    if (now - last < ms) return;
    last = now;
    fn(...args);
  };
}
