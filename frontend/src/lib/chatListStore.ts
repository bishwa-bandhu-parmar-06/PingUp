/**
 * The user's chat lists, pill order and removed presets, saved in this phone's local prefs
 * (`chatLists`) — lists never leave the phone. Observable: the Chats tab, the list pages and the
 * reorder screen update together.
 */
import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';
import { EMPTY_PREFS, listFilter, MAX_LISTS, parsePrefs, removeFilter, restorePreset, serializePrefs, upsertList, type ChatList, type ListPrefs, type PresetKey } from './chatLists';

const KEY = 'chatLists';
const listeners = new Set<() => void>();
let prefs: ListPrefs = EMPTY_PREFS;
let loaded = false;
let loading = false;

function emit() {
  listeners.forEach((f) => f());
}
async function load() {
  if (loaded || loading) return;
  loading = true;
  try {
    prefs = parsePrefs(await getCatalog().getPref(KEY));
  } catch {
    prefs = EMPTY_PREFS;
  }
  loaded = true;
  loading = false;
  emit();
}
function commit(next: ListPrefs) {
  prefs = next;
  emit();
  void getCatalog().setPref(KEY, serializePrefs(prefs)).catch(() => undefined);
}

export const chatListStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    void load();
    return () => { listeners.delete(fn); };
  },
  prefs: () => prefs,
  get: () => prefs.lists,
  get full() {
    return prefs.lists.length >= MAX_LISTS;
  },
  find: (id: string) => prefs.lists.find((l) => l.id === id),
  save(list: ChatList) {
    commit({ ...prefs, lists: upsertList(prefs.lists, list) });
  },
  remove(id: string) {
    commit(removeFilter(prefs, listFilter(id)));
  },
  /** delete a custom list or take a preset off the Chats tab */
  removeFilter(key: string) {
    commit(removeFilter(prefs, key));
  },
  restorePreset(key: PresetKey) {
    commit(restorePreset(prefs, key));
  },
  /** Favorites › Edit: the order of the favourite chats */
  setFavOrder(ids: string[]) {
    commit({ ...prefs, favOrder: [...new Set(ids)] });
  },
  /** the reorder screen saves its whole result at once (✓) */
  apply(next: ListPrefs) {
    commit(next);
  },
};

export function useListPrefs(): ListPrefs {
  return useSyncExternalStore(chatListStore.subscribe, chatListStore.prefs);
}
export function useChatLists(): ChatList[] {
  return useListPrefs().lists;
}
