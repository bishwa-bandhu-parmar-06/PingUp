/** Mirrors the store's messages into the phone's message database (end-to-end encrypted mode). The reducer stays
 *  the single place where message logic lives; this only writes what changed. */
import type { ChatId, Message } from '@/data/types';
import type { MessageDb } from '@/lib/storage/messageDb';
import { toStored } from '@/lib/storage/messageDb';
import type { Action, AppState } from './reducer';

/** These only load from (or reset) local state — nothing new to write. */
const READ_ONLY = new Set<Action['type']>(['RESET', 'SET_MESSAGES', 'PREPEND_MESSAGES', 'SET_HISTORY', 'TYPING_EVENT', 'PRESENCE', 'TOAST', 'BANNER']);

export function createPersister(db: Pick<MessageDb, 'upsert' | 'remove' | 'clearChat' | 'setUnread'>, onError: (e: unknown) => void = () => {}) {
  const lastJson = new Map<string, string>();
  const key = (m: Message) => `${m.chatId}|${m.id}`;
  /** writes stay in order (a delete never overtakes the upsert before it) */
  let chain: Promise<unknown> = Promise.resolve();
  const enqueue = (fn: () => Promise<unknown>) => {
    chain = chain.then(fn).catch(onError);
    return chain;
  };

  /** Remember what's already stored (rows loaded from the db) so they aren't rewritten. */
  function known(list: Message[]) {
    for (const m of list) lastJson.set(key(m), JSON.stringify(toStored(m)));
  }

  function apply(a: Action, prev: AppState, next: AppState) {
    if (a.type === 'RESET') lastJson.clear(); // another account, or this one with an emptied database
    if (a.type === 'SET_MESSAGES' || a.type === 'PREPEND_MESSAGES') return known(a.messages);
    if (READ_ONLY.has(a.type) || prev === next) return;

    if (a.type === 'DELETE_CHATS') {
      for (const id of a.ids) {
        enqueue(() => db.clearChat(id, false));
        enqueue(() => db.setUnread(id, 0)); // if it comes back, it starts from zero
      }
    }
    if (a.type === 'CLEAR_CHAT') enqueue(() => db.clearChat(a.chatId, a.keepStarred));

    if (prev.messages !== next.messages) {
      const upserts: Message[] = [];
      const removals: { chatId: ChatId; ids: string[] }[] = [];
      for (const [chatId, list] of Object.entries(next.messages)) {
        const before = prev.messages[chatId];
        if (before === list) continue;
        const seen = new Set(before);
        for (const m of list) {
          // the very same object as before: already compared (messages are never changed in place)
          if (seen.has(m) && lastJson.has(key(m))) continue;
          const json = JSON.stringify(toStored(m));
          if (lastJson.get(key(m)) !== json) {
            lastJson.set(key(m), json);
            upserts.push(m);
          }
        }
        // explicit deletions only
        if (before && (a.type === 'DELETE' || a.type === 'REMOTE_HIDE')) {
          const still = new Set(list.map((m) => m.id));
          const gone = before.filter((m) => !still.has(m.id)).map((m) => m.id);
          if (gone.length) removals.push({ chatId, ids: gone });
        }
      }
      if (upserts.length) enqueue(() => db.upsert(upserts));
      for (const r of removals) {
        for (const id of r.ids) lastJson.delete(`${r.chatId}|${id}`);
        enqueue(() => db.remove(r.chatId, r.ids));
      }
    }

    // server chat snapshots carry the server's idea of unread (it can't see E2EE messages): ignore it
    if (prev.chats !== next.chats && a.type !== 'HYDRATE_CHATS' && a.type !== 'MERGE_CHATS') {
      const old = new Map(prev.chats.map((c) => [c.id, c.unread]));
      for (const c of next.chats) {
        if (old.get(c.id) !== c.unread) enqueue(() => db.setUnread(c.id, c.unread));
      }
    }
  }

  return { apply, known, flush: () => chain };
}
