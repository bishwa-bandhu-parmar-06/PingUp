import { useSyncExternalStore } from 'react';

/** The in-call reaction set (the server accepts only these). */
export const CALL_REACTIONS = ['👍', '❤️', '😂', '😮', '💀', '👏', '🎉'] as const;
export type CallReaction = (typeof CALL_REACTIONS)[number];
export interface FloatingReaction { key: number; userId: string; emoji: string }
/** how long a reaction floats on a tile */
export const REACTION_MS = 2_600;

/** Reactions floating on a 1-to-1 call screen (mine and the other person's). */
let items: (FloatingReaction & { callId: string })[] = [];
let key = 0;
const subs = new Set<() => void>();
const emit = () => { for (const s of subs) s(); };

export function pushCallReaction(callId: string, userId: string, emoji: string) {
  const k = ++key;
  items = [...items.slice(-11), { key: k, callId, userId, emoji }];
  emit();
  setTimeout(() => { items = items.filter((r) => r.key !== k); emit(); }, REACTION_MS);
}

const subscribe = (l: () => void) => { subs.add(l); return () => void subs.delete(l); };
const snapshot = () => items;
export const callReactionsNow = snapshot;
export function useCallReactions(callId: string | undefined) {
  const all = useSyncExternalStore(subscribe, snapshot, snapshot);
  return callId ? all.filter((r) => r.callId === callId) : [];
}
