import { useEffect, useMemo, useRef, useState } from 'react';
import { contactIds, getPerson } from '@/data/people';
import type { UserId } from '@/data/types';
import { useApp } from '@/store/AppStore';

/**
 * People to pick from (new chat, new group).
 * Demo: the mock contacts. Live: people you already have a 1-to-1 chat with, plus — once you type
 * 2+ characters — PingUp users matching the name / @username (server search, debounced 300 ms).
 */
export function usePeople(term: string): { ids: UserId[]; searching: boolean } {
  const { state, searchUsers } = useApp();
  const t = term.trim().toLowerCase();
  const q = t.replace(/^@/, '');
  const [found, setFound] = useState<{ q: string; ids: UserId[] }>({ q: '', ids: [] });
  const search = useRef(searchUsers);
  useEffect(() => { search.current = searchUsers; }, [searchUsers]);

  useEffect(() => {
    if (!state.live || q.length < 2) return;
    let cancelled = false;
    const h = setTimeout(() => {
      search.current(t).then(
        (ids) => { if (!cancelled) setFound({ q, ids }); },
        () => { if (!cancelled) setFound({ q, ids: [] }); },
      );
    }, 300);
    return () => { cancelled = true; clearTimeout(h); };
  }, [q, t, state.live]);

  const known = useMemo(
    () => (state.live ? [...new Set(state.chats.filter((c) => c.type === 'direct').map((c) => c.avatarId))] : contactIds),
    [state.live, state.chats],
  );

  const ids = useMemo(() => {
    const match = (id: UserId) => { const p = getPerson(id); return !q || p.name.toLowerCase().includes(q) || p.username.toLowerCase().includes(q); };
    const fromServer = state.live && found.q === q && q.length >= 2 ? found.ids : [];
    return [...new Set([...known.filter(match), ...fromServer])].sort((a, b) => getPerson(a).name.localeCompare(getPerson(b).name));
  }, [known, found, q, state.live]);

  return { ids, searching: state.live && q.length >= 2 && found.q !== q };
}
