/** WhatsApp-style multi-select rules for the chat screen (pure — unit tested). */
import type { Message } from '@/data/types';

/** Same window the server enforces for "Delete for everyone" (backend DELETE_FOR_EVERYONE_WINDOW_MS). */
export const DELETE_FOR_EVERYONE_MS = 60 * 60 * 60_000; // 60 h
export const MAX_FORWARD = 10;

/** Date dividers, "security code changed" and other notices are never selectable. */
export const isSelectable = (m: Message) => m.kind !== 'system' && m.kind !== 'call';

/** Tap / long-press on a row (an album row passes all its photos): if every id is already selected they are all
 *  removed, otherwise all are added. An empty selection ends selection mode (null). */
export function toggleSelection(current: readonly string[] | null, ids: readonly string[]): string[] | null {
  const base = current ?? [];
  const all = ids.length > 0 && ids.every((id) => base.includes(id));
  const next = all ? base.filter((id) => !ids.includes(id)) : [...base, ...ids.filter((id) => !base.includes(id))];
  return next.length ? next : null;
}

export interface SelectionActions {
  count: number;
  reply: boolean;
  copy: boolean;
  /** 'star' when any selected message isn't starred yet, else 'unstar' */
  star: 'star' | 'unstar' | null;
  forward: boolean;
  deleteForEveryone: boolean;
  /** ⋮ menu: Message info (one of my messages) */
  info: boolean;
  /** ⋮ menu: Share — one text, photo or file */
  share: boolean;
  /** ⋮ menu: Pin / Unpin (one message) */
  pin: boolean;
  /** ⋮ menu: Edit (one of my text messages, first 15 minutes) */
  edit: boolean;
  /** the floating reaction bar (one message) */
  react: boolean;
}

export const EDIT_WINDOW_MS = 15 * 60_000;

/** Which buttons the top action bar shows for these selected messages. */
export function selectionActions(selected: readonly Message[], now: number, opts: { canSend?: boolean; /** new messages allowed (not in an admins-only group) */ canReply?: boolean; moderate?: (m: Message) => boolean } = {}): SelectionActions {
  const live = selected.filter((m) => isSelectable(m));
  const alive = live.filter((m) => !m.deleted);
  const count = live.length;
  return {
    count,
    reply: count === 1 && alive.length === 1 && opts.canSend !== false && opts.canReply !== false,
    // WhatsApp: Copy only when every selected item has text (a photo/video/file without caption hides it)
    copy: alive.length > 0 && alive.length === count && alive.every((m) => !!(m.text || m.caption)),
    star: alive.length === 0 ? null : alive.every((m) => m.starred) ? 'unstar' : 'star',
    forward: alive.length > 0 && alive.length === count && count <= MAX_FORWARD && alive.every((m) => !m.viewOnce),
    // my own within the window; a group admin / moderator also someone else's (`moderate`)
    deleteForEveryone: count > 0 && live.every((m) => !m.deleted && (m.senderId === 'me' ? now - m.createdAt <= DELETE_FOR_EVERYONE_MS : !!opts.moderate?.(m))),
    info: count === 1 && alive.length === 1 && alive[0].senderId === 'me',
    // ⋮ items (Info, Edit, Share, Pin) are single-message only, so the ⋮ menu disappears at 2+
    share: count === 1 && alive.length === 1 && !alive[0].viewOnce && (!!alive[0].media || !!alive[0].text),
    pin: count === 1 && alive.length === 1,
    edit: count === 1 && alive.length === 1 && alive[0].senderId === 'me' && alive[0].kind === 'text' && now - alive[0].createdAt < EDIT_WINDOW_MS && opts.canSend !== false,
    react: count === 1 && alive.length === 1 && opts.canSend !== false,
  };
}

/** Messages in the order they appear in the chat (selection order doesn't matter, like WhatsApp). */
export function selectedInOrder(all: readonly Message[], ids: readonly string[]): Message[] {
  const set = new Set(ids);
  return all.filter((m) => set.has(m.id));
}

const two = (n: number) => String(n).padStart(2, '0');
function stamp(t: number) {
  const d = new Date(t);
  const h = d.getHours();
  return `${h % 12 || 12}:${two(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}, ${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** Clipboard text. One message → just its text. Several → WhatsApp's format, one per line: `[10:32 AM, 20/12/2026]
 *  Asha: text`. Messages without text (photos without caption…) are skipped. */
export function copyText(selected: readonly Message[], nameOf: (senderId: string) => string): string {
  const withText = selected.filter((m) => isSelectable(m) && !m.deleted && (m.text || m.caption));
  if (withText.length === 1) return (withText[0].text || withText[0].caption)!;
  return withText.map((m) => `[${stamp(m.createdAt)}] ${nameOf(m.senderId)}: ${m.text || m.caption}`).join('\n');
}
