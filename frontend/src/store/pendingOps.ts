/** Offline-first account actions: what the user changed while the server couldn't be reached. */
import type { ChatId, UserId } from '@/data/types';

export type ChatActionName = 'pin' | 'unpin' | 'mute' | 'unmute' | 'archive' | 'unarchive' | 'read' | 'unread' | 'favorite' | 'unfavorite';

export interface SettingsPatch { keepArchived?: boolean; readReceipts?: boolean; defaultDisappearingSeconds?: number }

export type PendingOp =
  /** mute: `until` = when it ends (epoch ms; null / omitted = Always). The seconds sent are worked out
   *  from it when the op really goes out, so a mute queued offline still ends when the user chose. */
  | { kind: 'chat'; ids: ChatId[]; action: ChatActionName; muteSeconds?: number; until?: number | null }
  /** at: when I deleted it (phone clock), so what arrives after that stays */
  | { kind: 'deleteChat'; chatId: ChatId; at?: number }
  | { kind: 'exitGroup'; chatId: ChatId }
  | { kind: 'block'; userId: UserId; block: boolean }
  | { kind: 'settings'; patch: SettingsPatch }
  | { kind: 'profile'; name?: string; about?: string }
  | { kind: 'statusMute'; userId: UserId; muted: boolean }
  | { kind: 'deleteStatus'; id: string }
  /** I saw someone's status */
  | { kind: 'viewStatus'; id: string }
  /** message request accepted */
  | { kind: 'acceptChat'; chatId: ChatId }
  /** a status posted offline (the files are on this phone); `input` is live.ts's StatusPost */
  | { kind: 'postStatus'; input: unknown };

/** a long offline stretch can't grow the queue (and the saved copy) without bound */
export const MAX_PENDING = 300;

const FAMILY: Record<ChatActionName, string> = {
  pin: 'pin', unpin: 'pin', mute: 'mute', unmute: 'mute', archive: 'archive', unarchive: 'archive',
  read: 'read', unread: 'read', favorite: 'favorite', unfavorite: 'favorite',
};

/** Add an op, folding it into what's already queued so only the latest intent is replayed (pin then unpin offline →
 *  just unpin; a deleted chat's earlier flags are dropped). */
export function addOp(list: PendingOp[], op: PendingOp, busy?: PendingOp): PendingOp[] {
  let out = list.slice();
  const editable = (o: PendingOp) => o !== busy;
  if (op.kind === 'chat') {
    if (!op.ids.length) return list;
    const ids = new Set(op.ids);
    out = out
      .map((o) => (o.kind === 'chat' && editable(o) && FAMILY[o.action] === FAMILY[op.action] ? { ...o, ids: o.ids.filter((id) => !ids.has(id)) } : o))
      .filter((o) => o.kind !== 'chat' || o.ids.length > 0);
  } else if (op.kind === 'deleteChat') {
    out = out
      .map((o) => (o.kind === 'chat' && editable(o) ? { ...o, ids: o.ids.filter((id) => id !== op.chatId) } : o))
      .filter((o) => !(o.kind === 'chat' && o.ids.length === 0) && !(o.kind === 'deleteChat' && o.chatId === op.chatId && editable(o)));
  } else if (op.kind === 'block' || op.kind === 'statusMute') {
    out = out.filter((o) => !(o.kind === op.kind && o.userId === op.userId && editable(o)));
  } else if (op.kind === 'settings') {
    const i = out.findIndex((o) => o.kind === 'settings' && editable(o));
    if (i >= 0) {
      const prev = out[i] as Extract<PendingOp, { kind: 'settings' }>;
      out[i] = { kind: 'settings', patch: { ...prev.patch, ...op.patch } };
      return out;
    }
  } else if (op.kind === 'profile') {
    const i = out.findIndex((o) => o.kind === 'profile' && editable(o));
    if (i >= 0) {
      const prev = out[i] as Extract<PendingOp, { kind: 'profile' }>;
      out[i] = { kind: 'profile', name: op.name ?? prev.name, about: op.about ?? prev.about };
      return out;
    }
  } else if (op.kind === 'exitGroup' || op.kind === 'acceptChat' || op.kind === 'deleteStatus' || op.kind === 'viewStatus') {
    const target = (o: PendingOp) => ('chatId' in o ? o.chatId : 'id' in o ? o.id : undefined);
    const dup = out.some((o) => o.kind === op.kind && target(o) === target(op));
    if (dup) return out;
  }
  out.push(op);
  // oldest first out if the user did hundreds of things offline (newer intent wins)
  return out.length > MAX_PENDING ? out.slice(out.length - MAX_PENDING) : out;
}

/** Reducer actions (idempotent) that re-apply the queued chat changes over a freshly loaded chat list. `hasNew`: messages
 *  came in after I deleted the chat (deleting emptied it on this phone), so it stays. */
export type ChatOverlay =
  | { type: 'PIN_CHATS'; ids: ChatId[]; pinned: boolean }
  | { type: 'MUTE_CHATS'; ids: ChatId[]; muted: boolean; until?: number | null }
  | { type: 'ARCHIVE_CHATS'; ids: ChatId[]; archived: boolean }
  | { type: 'MARK_CHATS'; ids: ChatId[]; read: boolean }
  | { type: 'FAVORITE_CHATS'; ids: ChatId[]; favorite: boolean }
  | { type: 'DELETE_CHATS'; ids: ChatId[] }
  | { type: 'UPDATE_CHAT'; chatId: ChatId; patch: { left: true; pinned: false } | { accepted: true } };

export function chatOverlay(ops: PendingOp[], hasNew: (id: ChatId) => boolean = () => false): ChatOverlay[] {
  const out: ChatOverlay[] = [];
  for (const o of ops) {
    if (o.kind === 'chat') {
      const ids = o.ids;
      switch (o.action) {
        case 'pin': case 'unpin': out.push({ type: 'PIN_CHATS', ids, pinned: o.action === 'pin' }); break;
        case 'mute': out.push({ type: 'MUTE_CHATS', ids, muted: true, until: o.until ?? null }); break;
        case 'unmute': out.push({ type: 'MUTE_CHATS', ids, muted: false }); break;
        case 'archive': case 'unarchive': out.push({ type: 'ARCHIVE_CHATS', ids, archived: o.action === 'archive' }); break;
        case 'read': case 'unread': out.push({ type: 'MARK_CHATS', ids, read: o.action === 'read' }); break;
        case 'favorite': case 'unfavorite': out.push({ type: 'FAVORITE_CHATS', ids, favorite: o.action === 'favorite' }); break;
      }
    } else if (o.kind === 'deleteChat') {
      if (!hasNew(o.chatId)) out.push({ type: 'DELETE_CHATS', ids: [o.chatId] });
    } else if (o.kind === 'exitGroup') out.push({ type: 'UPDATE_CHAT', chatId: o.chatId, patch: { left: true, pinned: false } });
    else if (o.kind === 'acceptChat') out.push({ type: 'UPDATE_CHAT', chatId: o.chatId, patch: { accepted: true } });
  }
  return out;
}

/** The server's blocked list with my queued blocks / unblocks applied. */
export function blockedOverlay(serverIds: UserId[], ops: PendingOp[]): UserId[] {
  const set = new Set(serverIds);
  for (const o of ops) if (o.kind === 'block') { if (o.block) set.add(o.userId); else set.delete(o.userId); }
  return [...set];
}

/** Muted-updates list with queued mutes applied. */
export function mutedOverlay(serverIds: UserId[], ops: PendingOp[]): UserId[] {
  const set = new Set(serverIds);
  for (const o of ops) if (o.kind === 'statusMute') { if (o.muted) set.add(o.userId); else set.delete(o.userId); }
  return [...set];
}

/** My profile + account settings from the server with queued edits applied (nothing else changes). */
export function meOverlay<T extends { name: string; about: string; settings: SettingsPatch & { readReceipts: boolean; keepArchived: boolean } }>(me: T, ops: PendingOp[]): T {
  let out = me;
  for (const o of ops) {
    if (o.kind === 'profile') out = { ...out, name: o.name ?? out.name, about: o.about ?? out.about };
    else if (o.kind === 'settings') out = { ...out, settings: { ...out.settings, ...o.patch } };
  }
  return out;
}

/** Statuses I deleted offline (hidden from a reloaded "My status"). */
export const deletedStatuses = (ops: PendingOp[]) => ops.flatMap((o) => (o.kind === 'deleteStatus' ? [o.id] : []));

/** Parse a saved queue; anything unreadable is dropped rather than crashing the start-up. */
export function parseOps(json: string | null | undefined): PendingOp[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v.filter((o) => o && typeof o === 'object' && typeof (o as { kind?: unknown }).kind === 'string') as PendingOp[]) : [];
  } catch {
    return [];
  }
}
