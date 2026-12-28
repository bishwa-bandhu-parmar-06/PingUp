import { useEffect, useState } from 'react';
import type { Chat, ChatId } from '@/data/types';
import { getCatalog } from '@/lib/storage/expo';
export { hiddenAfterClear } from './clearedChatsCore';

/** Chats cleared on this phone: chat id → its last activity when cleared. Hidden from Chats until something newer. */
const KEY = 'chats.cleared';
let marks: Record<ChatId, number> = {};
let loaded: Promise<void> | null = null;
const subs = new Set<(v: Record<ChatId, number>) => void>();

function load() {
  loaded ??= getCatalog().getPref(KEY).then((raw) => {
    const v = raw ? (JSON.parse(raw) as unknown) : {};
    if (v && typeof v === 'object') marks = { ...(v as Record<ChatId, number>), ...marks };
  }).catch(() => undefined).then(() => { for (const s of subs) s(marks); });
  return loaded;
}

function save(next: Record<ChatId, number>) {
  marks = next;
  for (const s of subs) s(marks);
  void load().then(() => getCatalog().setPref(KEY, JSON.stringify(marks))).catch(() => undefined);
}

export function markChatsCleared(chats: Pick<Chat, 'id' | 'lastActivity'>[]) {
  if (!chats.length) return;
  save({ ...marks, ...Object.fromEntries(chats.map((c) => [c.id, c.lastActivity ?? 0])) });
}

export function useClearedChats(): Record<ChatId, number> {
  const [v, setV] = useState(marks);
  useEffect(() => {
    subs.add(setV);
    void load();
    return () => { subs.delete(setV); };
  }, []);
  return v;
}
