/** Two-pane Settings on wide windows: which screens open in the right pane, and its little stack. Pure, unit-tested. */

export interface PaneEntry { path: string; params: Record<string, string> }
export type PaneHref = string | { pathname: string; params?: Record<string, unknown> };

/** Settings screens that work inside the pane (their own links open there too). Anything else pushes as usual. */
export const PANE_ROUTES: ReadonlySet<string> = new Set([
  '/account', '/privacy', '/manage-lists', '/chat-settings', '/appearance', '/app-language', '/notifications', '/storage', '/help',
  '/profile', '/sign-in-methods', '/privacy-option', '/disappearing', '/app-lock', '/blocked', '/app-theme', '/wallpaper',
  '/chat-backup', '/free-up-storage', '/network-usage', '/legal', '/diagnostics', '/status-privacy', '/privacy-calls',
  '/contact-settings', '/notification-tone', '/chat-theme', '/app-icon', '/my-reports', '/chat-history', '/default-reactions',
  '/notification-badge',
]);

/** Behind a lock check, or a full-screen flow: never in the pane, so the check always runs first. */
export const NEVER_IN_PANE: ReadonlySet<string> = new Set(['/chat-unlock', '/chat-lock-settings', '/locked-chats', '/camera', '/delete-account']);

/** the pane deepest it goes; older screens drop off the bottom */
export const MAX_PANE_DEPTH = 8;

export function paneEntry(href: PaneHref): PaneEntry | null {
  const raw = typeof href === 'string' ? href : href.pathname;
  const [path, query = ''] = raw.split('?');
  if (NEVER_IN_PANE.has(path) || !PANE_ROUTES.has(path)) return null;
  const params: Record<string, string> = {};
  for (const part of query.split('&')) {
    if (!part) continue;
    const [k, v = ''] = part.split('=');
    params[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  if (typeof href !== 'string') {
    for (const [k, v] of Object.entries(href.params ?? {})) if (v !== undefined && v !== null) params[k] = String(v);
  }
  return { path, params };
}

/** A link inside the pane: on top of the stack (the same screen again replaces the top). */
export function pushEntry(stack: readonly PaneEntry[], e: PaneEntry): PaneEntry[] {
  const top = stack[stack.length - 1];
  const base = top && sameEntry(top, e) ? stack.slice(0, -1) : stack;
  return [...base, e].slice(-MAX_PANE_DEPTH);
}

/** Back in the pane: the top screen closes; null when there's nothing to close (back works as usual then). */
export function popEntry(stack: readonly PaneEntry[]): PaneEntry[] | null {
  return stack.length ? stack.slice(0, -1) : null;
}

export const sameEntry = (a: PaneEntry, b: PaneEntry) =>
  a.path === b.path && JSON.stringify(Object.entries(a.params).sort()) === JSON.stringify(Object.entries(b.params).sort());

/** Folding the window with screens open in the pane: the top one moves to its own full screen. */
export function onPaneWidthChange(wasWide: boolean, wide: boolean, stack: readonly PaneEntry[]): PaneEntry | null {
  return wasWide && !wide && stack.length ? stack[stack.length - 1] : null;
}
