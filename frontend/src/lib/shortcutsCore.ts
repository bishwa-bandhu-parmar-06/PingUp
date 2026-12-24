/** Home-screen app shortcuts (long-press the icon): which chats get one. Pure, unit tested. */
import { t } from '@/i18n';
export interface ShortcutChat { id: string; title: string; pinned?: boolean; favorite?: boolean; archived?: boolean; left?: boolean; lastActivity?: number }
/** launcher false: a share-sheet target only (hidden from long-press where Android allows) */
export interface ChatShortcut { id: string; label: string; uri: string; launcher?: false }

/** the launcher shows about 4–5 in total; 3 static ones are already there */
export const MAX_CHAT_SHORTCUTS = 3;
/** recent chats added as Direct Share targets, on top of the long-press ones */
export const MAX_SHARE_EXTRA = 4;
const LABEL_MAX = 25;

/** A chat that may have a shortcut at all (also a pinned one already on the home screen). */
export function shortcutAllowed(c: ShortcutChat, locked: ReadonlySet<string>) {
  return !c.archived && !c.left && !locked.has(c.id) && /^[A-Za-z0-9_-]{1,64}$/.test(c.id);
}

/** Pinned chats first, then favourites, never locked / archived ones; none while App lock is on or signed out. */
export function pickChatShortcuts(
  chats: readonly ShortcutChat[],
  opts: { locked: ReadonlySet<string>; appLockOn: boolean; signedIn: boolean; max?: number },
): ChatShortcut[] {
  if (!opts.signedIn || opts.appLockOn) return [];
  const ok = chats.filter((c) => (c.pinned || c.favorite) && shortcutAllowed(c, opts.locked));
  const ordered = [...ok.filter((c) => c.pinned), ...ok.filter((c) => !c.pinned)];
  return ordered.slice(0, opts.max ?? MAX_CHAT_SHORTCUTS).map((c) => ({
    id: c.id,
    label: (c.title.trim() || t('contacts.chat')).slice(0, LABEL_MAX),
    uri: `pingup://chat/${c.id}`,
  }));
}

/** Chats whose shortcut (pinned on the home screen too) may stay; any other chat shortcut is disabled. */
export function keepableChatIds(chats: readonly ShortcutChat[], opts: { locked: ReadonlySet<string>; signedIn: boolean }): string[] {
  return opts.signedIn ? chats.filter((c) => shortcutAllowed(c, opts.locked)).map((c) => c.id) : [];
}

/** Direct Share: every long-press chat, plus the most recent chats PingUp can send to. Same rules (none while
 *  App lock is on), since `launcher` comes from pickChatShortcuts. */
export function withShareTargets(
  launcher: readonly ChatShortcut[],
  chats: readonly ShortcutChat[],
  opts: { locked: ReadonlySet<string>; appLockOn: boolean; signedIn: boolean; canSend?: (c: ShortcutChat) => boolean; max?: number },
): ChatShortcut[] {
  if (!opts.signedIn || opts.appLockOn) return [];
  const have = new Set(launcher.map((s) => s.id));
  const recent = chats
    .filter((c) => !have.has(c.id) && shortcutAllowed(c, opts.locked) && (opts.canSend?.(c) ?? true))
    .sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0))
    .slice(0, opts.max ?? MAX_SHARE_EXTRA);
  return [...launcher, ...recent.map((c) => ({
    id: c.id,
    label: (c.title.trim() || t('contacts.chat')).slice(0, LABEL_MAX),
    uri: `pingup://chat/${c.id}`,
    launcher: false as const,
  }))];
}

/** The chat a Direct Share tap picked ("chat:<id>"), when the picker may list it; else none. */
export function shareShortcutChat(shortcutId: string | null | undefined, listed: readonly { id: string }[]): string | null {
  const m = /^chat:([A-Za-z0-9_-]{1,64})$/.exec(shortcutId ?? '');
  return m && listed.some((c) => c.id === m[1]) ? m[1] : null;
}
