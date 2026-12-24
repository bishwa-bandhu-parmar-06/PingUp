/** Home-screen widget: what it may show. Pure (no React Native), unit tested. Never message text. */
export interface WidgetChat { id: string; title: string; unread: number; markedUnread?: boolean; archived?: boolean; left?: boolean; isSelf?: boolean; pinned?: boolean; lastActivity?: number }
export interface WidgetRow { id: string; initial: string; name: string; unread: number }
/** skip: archived chats, whose pushes must not raise the count while PingUp is closed (PingUpMessagingService) */
export type WidgetSnapshot =
  | { v: 1; mode: 'list'; total: number; chats: WidgetRow[]; skip?: string[] }
  /** App lock is on: only how many unread messages, no names */
  | { v: 1; mode: 'total'; total: number; skip?: string[] }
  /** signed out / cleared */
  | { v: 1; mode: 'empty' };

export const WIDGET_ROWS = 4;
export const WIDGET_SKIP_MAX = 100;
const NAME_MAX = 30;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** First letter (or emoji / digit) of a name, upper-cased; "#" when there is none. */
export function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toLocaleUpperCase() : '#';
}

/** Locked, archived and left chats never appear (nor count). App lock on: just the total. */
export function buildWidgetSnapshot(
  chats: readonly WidgetChat[],
  opts: { locked: ReadonlySet<string>; appLockOn: boolean; signedIn: boolean; nameOf?: (c: WidgetChat) => string; max?: number },
): WidgetSnapshot {
  if (!opts.signedIn) return { v: 1, mode: 'empty' };
  const visible = chats.filter((c) => !c.archived && !c.left && !opts.locked.has(c.id) && ID_RE.test(c.id));
  const total = visible.reduce((n, c) => n + Math.max(0, c.unread | 0), 0);
  const archived = chats.filter((c) => c.archived && !c.left && ID_RE.test(c.id)).slice(0, WIDGET_SKIP_MAX).map((c) => c.id);
  const skip = archived.length ? { skip: archived } : {};
  if (opts.appLockOn) return { v: 1, mode: 'total', total, ...skip };
  const byRecent = [...visible].sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0));
  const unreadFirst = [...byRecent.filter((c) => c.unread > 0 || c.markedUnread), ...byRecent.filter((c) => !(c.unread > 0 || c.markedUnread))];
  const rows = unreadFirst.slice(0, opts.max ?? WIDGET_ROWS).map((c) => {
    const name = ((opts.nameOf?.(c) ?? c.title).trim() || 'Chat').slice(0, NAME_MAX);
    return { id: c.id, initial: initialOf(name), name, unread: Math.max(0, c.unread | 0) };
  });
  return { v: 1, mode: 'list', total, chats: rows, ...skip };
}

/** Pushes to the widget at most once per `ms`, and only when the snapshot changed. */
export function createWidgetPusher(push: (json: string) => void, ms = 1500, timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout }) {
  let last = '';
  let next: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (next !== null && next !== last) { last = next; push(next); }
    next = null;
  };
  return {
    update(s: WidgetSnapshot) {
      next = JSON.stringify(s);
      if (!timer) timer = timers.set(flush, ms);
    },
    /** native code may have changed the widget (a push while closed): push the next snapshot even if unchanged */
    resync() { last = ''; },
    /** logout: clear at once, and forget what was shown */
    reset() {
      if (timer) timers.clear(timer);
      timer = null;
      next = null;
      last = '';
    },
  };
}
