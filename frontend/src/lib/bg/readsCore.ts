/** Chats marked read from a notification ("Mark as read") that the app's state may not show as read yet: the
 *  launcher badge must not bring their old counts back meanwhile. Pure, unit-tested. */
import type { BadgeSync } from './noticeCore';

/** after this the app's own count wins again (a new message may have come) */
export const READ_HOLD_MS = 2 * 60_000;

export function createReadMemo(holdMs = READ_HOLD_MS) {
  const at = new Map<string, number>();
  return {
    add(ids: readonly string[], now: number) {
      for (const id of ids) at.set(id, now);
    },
    /** zero the counts of chats read natively; a chat the app now shows as read (or that's old) is forgotten */
    apply(sync: BadgeSync, chats: readonly { id: string; unread: number }[], now: number): BadgeSync {
      if (!at.size) return sync;
      const counts = { ...sync.counts };
      for (const [id, t] of [...at]) {
        const c = chats.find((x) => x.id === id);
        if (now - t >= holdMs || (c && !c.unread)) { at.delete(id); continue; }
        delete counts[id];
      }
      return { counts, skip: sync.skip };
    },
    has: (id: string) => at.has(id),
  };
}

/** this runtime's memo (notifier adds, WidgetHost applies) */
export const nativeReads = createReadMemo();
