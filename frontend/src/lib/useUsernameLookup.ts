import { useEffect, useRef, useState } from 'react';
import { getPerson } from '@/data/people';
import type { UserId } from '@/data/types';
import { useApp } from '@/store/AppStore';
import { NUMBER_LOOKUP_DEBOUNCE_MS } from './useNumberLookup';

/**
 * New contact › username: is this exact PingUp username a real user? Debounced, using the same user
 * search as New chat; only an exact (case-insensitive) username match counts.
 * Returns the user's id, `null` (not found), or `undefined` (nothing to check / still checking).
 */
export function useUsernameLookup(username: string): UserId | null | undefined {
  const { state, searchUsers } = useApp();
  const search = useRef(searchUsers);
  useEffect(() => { search.current = searchUsers; }, [searchUsers]);
  const [res, setRes] = useState<{ q: string; id: UserId | null } | null>(null);

  useEffect(() => {
    if (!username || !state.live) return;
    let cancelled = false;
    const h = setTimeout(() => {
      search.current(username).then(
        (ids) => {
          const id = ids.find((x) => getPerson(x).username.toLowerCase() === username) ?? null;
          if (!cancelled) setRes({ q: username, id });
        },
        () => { if (!cancelled) setRes({ q: username, id: null }); },
      );
    }, NUMBER_LOOKUP_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(h); };
  }, [username, state.live]);

  if (!username || !state.live) return undefined;
  return res && res.q === username ? res.id : undefined;
}
