/** Broadcast lists on this phone (message database, chat backup) and who on a list can receive. */
import { t } from '@/i18n/core';
import { getMessageDb } from '@/lib/e2ee/device';
import { storageSupported } from '@/lib/storage/expo';
import { api, isApiConfigured } from '@/services/api';
import { createLocalStore, useLocalStore } from './localExtras';
import type { MessageStatus } from '@/data/types';
import { MAX_BROADCAST, MAX_LISTS, membersProblem, parseBroadcasts, withPerson, type BroadcastData, type BroadcastList, type BroadcastSend } from './broadcasts';

const EMPTY: BroadcastData = { lists: [], sends: {} };
export const broadcastStore = createLocalStore<BroadcastData>('broadcasts', parseBroadcasts, EMPTY, () => (storageSupported ? getMessageDb() : null));
export const useBroadcasts = () => useLocalStore(broadcastStore);
const newId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export async function createList(name: string, members: string[]): Promise<BroadcastList> {
  const problem = membersProblem(members);
  if (problem) throw new Error(problem);
  const cur = await broadcastStore.loaded();
  if (cur.lists.length >= MAX_LISTS) throw new Error(t('msgExtras.maxLists', { max: MAX_LISTS }));
  const list: BroadcastList = { id: newId(), name: name.trim().slice(0, 60), members: [...new Set(members)], createdAt: Date.now() };
  await broadcastStore.set((d) => ({ ...d, lists: [list, ...d.lists] }));
  return list;
}
export async function updateList(id: string, patch: { name?: string; members?: string[] }) {
  if (patch.members) {
    const problem = membersProblem(patch.members);
    if (problem) throw new Error(problem);
  }
  await broadcastStore.set((d) => ({ ...d, lists: d.lists.map((l) => (l.id === id ? { ...l, ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 60) } : {}), ...(patch.members ? { members: [...new Set(patch.members)] } : {}) } : l)) }));
}
export async function deleteList(id: string) {
  await broadcastStore.set((d) => {
    const sends = { ...d.sends };
    delete sends[id];
    return { lists: d.lists.filter((l) => l.id !== id), sends };
  });
}
export async function recordSend(listId: string, send: BroadcastSend) {
  await broadcastStore.set((d) => ({ ...d, sends: { ...d.sends, [listId]: [...(d.sends[listId] ?? []), send].slice(-500) } }));
}
export const newSendId = newId;

/** Saved as each person's copy goes out, so an interrupted send knows who already has it. */
export async function recordPerson(listId: string, sendId: string, person: string, chatId: string | null) {
  await broadcastStore.set((d) => ({ ...d, sends: { ...d.sends, [listId]: (d.sends[listId] ?? []).map((s) => (s.id === sendId ? withPerson(s, person, chatId) : s)) } }));
}

/** Each copy's status from the message database (older chats aren't loaded on screen): chat → status. */
export async function copyStatuses(send: BroadcastSend): Promise<Record<string, MessageStatus | 'failed'>> {
  if (!storageSupported) return {};
  const copies = await getMessageDb().broadcastCopies(send.id, Object.values(send.sent));
  return Object.fromEntries(copies.map((m) => [m.chatId, m.failed ? 'failed' : (m.status ?? 'pending')]));
}

/** Who on the list has me as a contact (asked each time: it changes). Offline: nobody is assumed reachable. */
export async function reachable(members: string[]): Promise<string[]> {
  if (!isApiConfigured || !members.length) return members;
  const r = await api.request<{ reachable: string[] }>('/broadcasts/reach', { method: 'POST', body: { userIds: members.slice(0, MAX_BROADCAST) } });
  return r.reachable;
}
