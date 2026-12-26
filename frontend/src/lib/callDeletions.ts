import { useEffect, useState } from 'react';
import type { CallLog, Chat, ChatId } from '@/data/types';
import { deletedCallNotes } from '@/lib/chatCallCore';
import { getCatalog } from '@/lib/storage/expo';

/** "Call log deleted" notes (this phone): chat id → when its newest deleted call was. */
const KEY = 'calls.deletedNotes';
let notes: Record<ChatId, number> = {};
let loaded: Promise<void> | null = null;
const subs = new Set<(v: Record<ChatId, number>) => void>();

function load() {
  loaded ??= getCatalog().getPref(KEY).then((raw) => {
    const v = raw ? (JSON.parse(raw) as unknown) : {};
    if (v && typeof v === 'object') notes = { ...(v as Record<ChatId, number>), ...notes };
  }).catch(() => undefined).then(() => { for (const s of subs) s(notes); });
  return loaded;
}

/** Calls were removed from the call log: their chats show "Call log deleted" where they were. */
export function noteCallsDeleted(deleted: CallLog[], chats: Chat[]) {
  const next = deletedCallNotes(deleted, chats, notes);
  if (Object.keys(next).length === Object.keys(notes).length && Object.keys(next).every((k) => next[k] === notes[k])) return;
  notes = next;
  for (const s of subs) s(notes);
  void load().then(() => getCatalog().setPref(KEY, JSON.stringify(notes))).catch(() => undefined);
}

export function useCallDeletions(): Record<ChatId, number> {
  const [v, setV] = useState(notes);
  useEffect(() => {
    subs.add(setV);
    void load();
    return () => { subs.delete(setV); };
  }, []);
  return v;
}
