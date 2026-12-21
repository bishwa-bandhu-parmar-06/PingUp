import { useEffect, useRef, useState } from 'react';
import type { UserId } from '@/data/types';
import { OFFLINE_MESSAGE } from '@/lib/connectivity';
import { ApiError } from '@/services/api/client';
import { useApp } from '@/store/AppStore';

/** Wait this long after the last keystroke before asking the server about a typed number. */
export const NUMBER_LOOKUP_DEBOUNCE_MS = 400;
/** Answers are reused for a few minutes, so retyping a number doesn't spend the (rate-limited) lookup again. */
const CACHE_MS = 5 * 60 * 1000;

export type NumberHit =
  | { state: 'searching'; number: string }
  | { state: 'found'; number: string; userId: UserId }
  | { state: 'self'; number: string }
  | { state: 'invite'; number: string }
  | { state: 'error'; number: string; message: string };

type Settled = Exclude<NumberHit, { state: 'searching' }>;
const cache = new Map<string, { hit: Settled; at: number }>();
const fresh = (number: string): Settled | undefined => {
  const c = cache.get(number);
  return c && Date.now() - c.at < CACHE_MS ? c.hit : undefined;
};

/**
 * New chat search: when the term is a full phone number that isn't in my phonebook (`target`, E.164),
 * ask the server — debounced — whether it's on PingUp. Only that one number is sent; nothing is stored.
 */
export function useNumberLookup(target: string | undefined): NumberHit | null {
  const { state, lookupNumber } = useApp();
  const lookup = useRef(lookupNumber);
  useEffect(() => { lookup.current = lookupNumber; }, [lookupNumber]);
  const [hit, setHit] = useState<Settled | null>(null);

  useEffect(() => {
    if (!target || !state.live) return;
    if (fresh(target)) return; // answered a moment ago: read straight from the cache below
    let cancelled = false;
    const h = setTimeout(() => {
      lookup.current(target).then(
        (r) => {
          const res: Settled = !r ? { state: 'invite', number: target }
            : r.self ? { state: 'self', number: r.number }
            : r.userId ? { state: 'found', number: r.number, userId: r.userId }
            : { state: 'invite', number: r.number };
          cache.set(target, { hit: res, at: Date.now() });
          if (!cancelled) setHit(res);
        },
        (e: unknown) => {
          const message = e instanceof ApiError && e.status === 429
            ? 'Too many number lookups — try again in a few minutes'
            : e instanceof ApiError && e.status === 400 ? 'That isn’t a valid phone number' : OFFLINE_MESSAGE;
          if (!cancelled) setHit({ state: 'error', number: target, message });
        },
      );
    }, NUMBER_LOOKUP_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(h); };
  }, [target, state.live]);

  if (!target || !state.live) return null;
  const cached = fresh(target);
  if (cached) return cached;
  return hit && hit.number === target ? hit : { state: 'searching', number: target };
}
