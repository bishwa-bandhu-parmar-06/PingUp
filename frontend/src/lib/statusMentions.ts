/**
 * The status being composed: who's mentioned (@). Shared between the composer and its full-screen
 * "Mention people" picker, so the picker can open as its own page and hand the selection back.
 */
import { useSyncExternalStore } from 'react';
import type { UserId } from '@/data/types';

/** The server takes at most this many (validators/status.ts → MAX_STATUS_MENTIONS). */
export const MAX_STATUS_MENTIONS = 20;

let mentions: UserId[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((s) => s());

export const statusMentions = {
  get: () => mentions,
  set(next: UserId[]) {
    mentions = [...new Set(next)].slice(0, MAX_STATUS_MENTIONS);
    emit();
  },
  /** a fresh composer starts with nobody mentioned */
  clear() {
    if (!mentions.length) return;
    mentions = [];
    emit();
  },
  subscribe(cb: () => void) {
    subs.add(cb);
    return () => { subs.delete(cb); };
  },
};

export function useStatusMentions(): UserId[] {
  return useSyncExternalStore(statusMentions.subscribe, statusMentions.get);
}
