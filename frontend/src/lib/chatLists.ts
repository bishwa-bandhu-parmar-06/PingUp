/** Custom chat lists (WhatsApp "Lists"): a name plus the chats in it. Each list becomes a filter pill on the Chats
 *  tab. Pure rules here (unit-tested); the saved copy lives in `chatListStore`. */
import { t } from '@/i18n';
import { sanitizeText } from './validation';

export interface ChatList { id: string; name: string; chatIds: string[] }

export const LIST_NAME_MAX = 30;
export const MAX_LISTS = 20;
export const MAX_LIST_CHATS = 500;
/** names the built-in filters already use */
const RESERVED = ['all', 'unread', 'favorites', 'favourites', 'groups'];

export function cleanListName(raw: string): string {
  return sanitizeText(raw, LIST_NAME_MAX).replace(/\s+/g, ' ').trim();
}

/** The name's length as it would be saved (code points, spaces collapsed), before the cut to LIST_NAME_MAX. */
export const listNameLength = (raw: string) => Array.from(sanitizeText(raw, 10_000).replace(/\s+/g, ' ').trim()).length;

/** Why a name can't be used ('' = fine). */
export function listNameProblem(raw: string, lists: ChatList[], editingId?: string): string {
  const name = cleanListName(raw);
  if (!name) return t('contacts.listNameEmpty');
  // never cut a name silently on save: say it's too long while it's being typed
  if (listNameLength(raw) > LIST_NAME_MAX) return t('contacts.listNameLong', { max: LIST_NAME_MAX });
  const lower = name.toLocaleLowerCase();
  if (RESERVED.includes(lower)) return t('contacts.listNameReserved', { name });
  if (lists.some((l) => l.id !== editingId && l.name.toLocaleLowerCase() === lower)) return t('contacts.listNameDup');
  return '';
}

/** Read the saved JSON defensively: drop anything malformed, duplicates and out-of-range values. */
export function parseLists(raw: string | null | undefined): ChatList[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const out: ChatList[] = [];
  for (const x of data) {
    if (!x || typeof x !== 'object') continue;
    const { id, name, chatIds } = x as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(id) || seen.has(id)) continue;
    const clean = typeof name === 'string' ? cleanListName(name) : '';
    if (!clean || !Array.isArray(chatIds)) continue;
    seen.add(id);
    out.push({ id, name: clean, chatIds: [...new Set(chatIds.filter((c): c is string => typeof c === 'string' && c.length <= 128))].slice(0, MAX_LIST_CHATS) });
    if (out.length >= MAX_LISTS) break;
  }
  return out;
}

/** Add or replace a list (keeps the order lists were created in). */
export function upsertList(lists: ChatList[], list: ChatList): ChatList[] {
  const i = lists.findIndex((l) => l.id === list.id);
  const clean = { ...list, name: cleanListName(list.name), chatIds: [...new Set(list.chatIds)].slice(0, MAX_LIST_CHATS) };
  return i < 0 ? [...lists, clean].slice(0, MAX_LISTS) : lists.map((l, j) => (j === i ? clean : l));
}

/** The filter key a list's pill uses */
export const listFilter = (id: string) => `list:${id}` as const;
export const listIdOf = (filter: string) => (filter.startsWith('list:') ? filter.slice(5) : null);

export const serializeLists = (lists: ChatList[]) => JSON.stringify(lists.map(({ id, name, chatIds }) => ({ id, name, chatIds })));

/* ---------------- filter order + presets (WhatsApp "Reorder lists") ---------------- */

export type PresetKey = 'unread' | 'favorites' | 'groups';
// `label` is read at render, so it follows the app language
export const PRESETS: { readonly key: PresetKey; readonly label: string }[] = [
  { key: 'unread', get label() { return t('contacts.presetUnread'); } },
  { key: 'favorites', get label() { return t('contacts.presetFavorites'); } },
  { key: 'groups', get label() { return t('contacts.presetGroups'); } },
];
/** presets the user can take off the Chats tab (and add back from "Available presets"); Favorites stays */
export const REMOVABLE: PresetKey[] = ['unread', 'groups'];
export const isPreset = (k: string): k is PresetKey => PRESETS.some((p) => p.key === k);

/** Everything saved about lists: the lists, pill order, removed presets and the Favorites order. */
export interface ListPrefs { lists: ChatList[]; order: string[]; hidden: PresetKey[]; favOrder?: string[] }
export const EMPTY_PREFS: ListPrefs = { lists: [], order: [], hidden: [] };

/** Reads the saved prefs (also the older plain-array format, which held only the lists). */
export function parsePrefs(raw: string | null | undefined): ListPrefs {
  if (!raw) return EMPTY_PREFS;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return EMPTY_PREFS;
  }
  if (Array.isArray(data)) return { lists: parseLists(raw), order: [], hidden: [] };
  if (!data || typeof data !== 'object') return EMPTY_PREFS;
  const o = data as Record<string, unknown>;
  const lists = parseLists(JSON.stringify(Array.isArray(o.lists) ? o.lists : []));
  const order = Array.isArray(o.order) ? [...new Set(o.order.filter((k): k is string => typeof k === 'string' && k.length <= 60))] : [];
  const hidden = Array.isArray(o.hidden) ? [...new Set(o.hidden.filter((k): k is PresetKey => typeof k === 'string' && (REMOVABLE as string[]).includes(k)))] : [];
  const favOrder = Array.isArray(o.favOrder) ? [...new Set(o.favOrder.filter((k): k is string => typeof k === 'string' && k.length <= 128))].slice(0, MAX_LIST_CHATS) : [];
  return favOrder.length ? { lists, order, hidden, favOrder } : { lists, order, hidden };
}
export const serializePrefs = (p: ListPrefs) =>
  JSON.stringify({ v: 2, lists: JSON.parse(serializeLists(p.lists)), order: p.order, hidden: p.hidden, ...(p.favOrder?.length ? { favOrder: p.favOrder } : {}) });

/** Favorites in the order set in Favorites › Edit; favourites not placed yet (starred elsewhere) follow in the
 *  order they came in (`chats` is already sorted, newest first). */
export function orderFavorites<T extends { id: string }>(chats: T[], favOrder: string[] = []): T[] {
  const at = new Map(favOrder.map((id, i) => [id, i]));
  const placed = chats.filter((c) => at.has(c.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!);
  return [...placed, ...chats.filter((c) => !at.has(c.id))];
}

/** The list page's Mute switch: on only when every chat in the list is muted; the line under it says how many are. */
export function listMuteState(chats: { muted?: boolean }[]): { on: boolean; muted: number; label: string } {
  const n = chats.length;
  const muted = chats.filter((c) => c.muted).length;
  const label = !n ? t('contacts.muteNone')
    : muted === n ? t('contacts.muteAll', { count: n })
      : muted ? t('contacts.muteSome', { muted, count: n })
        : t('contacts.muteFor', { count: n });
  return { on: n > 0 && muted === n, muted, label };
}

/** "Add to list" from a chat selection: appends the chats not in it yet (up to MAX_LIST_CHATS). */
export function addChatsToList(list: ChatList, ids: string[]): { list: ChatList; added: string[] } {
  const have = new Set(list.chatIds);
  const room = Math.max(0, MAX_LIST_CHATS - list.chatIds.length);
  const added = [...new Set(ids)].filter((id) => !have.has(id)).slice(0, room);
  return { list: { ...list, chatIds: [...list.chatIds, ...added] }, added };
}

/** Chats added by an edit that should be muted: when every chat already in the list was muted, the list counts as muted. */
export function chatsToMuteOnAdd(before: { id: string; muted?: boolean }[], afterIds: string[]): string[] {
  if (!before.length || !before.every((c) => c.muted)) return [];
  const had = new Set(before.map((c) => c.id));
  return afterIds.filter((id) => !had.has(id));
}

/** The pills after "All", in the user's order: saved order first (dropping removed presets and deleted lists), then
 *  anything new (presets in their default order, lists in creation order). */
export function filterOrder(p: ListPrefs): string[] {
  const all: string[] = [...PRESETS.map((x) => x.key).filter((k) => !p.hidden.includes(k)), ...p.lists.map((l) => listFilter(l.id))];
  const valid = new Set(all);
  const head = p.order.filter((k) => valid.has(k));
  return [...head, ...all.filter((k) => !head.includes(k))];
}

/** Move one item of a list from index `from` to index `to` (clamped). */
export function moveItem<T>(arr: T[], from: number, to: number): T[] {
  if (from < 0 || from >= arr.length) return arr;
  const t = Math.max(0, Math.min(arr.length - 1, to));
  if (t === from) return arr;
  const out = arr.slice();
  const [x] = out.splice(from, 1);
  out.splice(t, 0, x);
  return out;
}

/** One step of dragging a row by ≡ (rows `rowHeight` tall): past half a row it swaps with its neighbour. `dy` is
 *  the finger's total movement since the drag began, `shift` how far earlier swaps already moved it. */
export function dragStep(keys: string[], key: string, dy: number, shift: number, rowHeight: number): { keys: string[]; shift: number; offset: number } {
  const i = keys.indexOf(key);
  const offset = dy - shift;
  if (offset > rowHeight / 2 && i >= 0 && i < keys.length - 1) return { keys: moveItem(keys, i, i + 1), shift: shift + rowHeight, offset: offset - rowHeight };
  if (offset < -rowHeight / 2 && i > 0) return { keys: moveItem(keys, i, i - 1), shift: shift - rowHeight, offset: offset + rowHeight };
  return { keys, shift, offset };
}

/** Remove a preset or a custom list from the pills. */
export function removeFilter(p: ListPrefs, key: string): ListPrefs {
  const id = listIdOf(key);
  if (id) return { ...p, lists: p.lists.filter((l) => l.id !== id), order: p.order.filter((k) => k !== key) };
  if ((REMOVABLE as string[]).includes(key)) return { ...p, hidden: [...new Set([...p.hidden, key as PresetKey])], order: p.order.filter((k) => k !== key) };
  return p;
}
/** Put a removed preset back (at the end). */
export function restorePreset(p: ListPrefs, key: PresetKey): ListPrefs {
  return { ...p, hidden: p.hidden.filter((k) => k !== key), order: [...filterOrder(p).filter((k) => k !== key), key] };
}
