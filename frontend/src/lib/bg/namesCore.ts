/** Names as the open app shows them (phonebook names first), kept on this phone for background notifications.
 *  Never sent anywhere. Pure, unit-tested; the app saves it (WidgetHost), the headless run reads it. */
import type { Chat } from '@/data/types';

export const NAMES_PREF = 'bgNames';
const MAX_CHATS = 1_000;
const MAX_PEOPLE = 3_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface NameMap { owner: string; chats: Record<string, string>; people: Record<string, string> }

/** chats: a 1-to-1 chat's shown name; people: group members I saved in my phonebook */
export function buildNameMap(
  owner: string,
  chats: readonly Pick<Chat, 'id' | 'type' | 'title' | 'avatarId' | 'memberIds' | 'isSelf'>[],
  shownName: (chat: Pick<Chat, 'id' | 'type' | 'title' | 'avatarId'>) => string,
  savedNameOf: (userId: string) => string | undefined,
): NameMap {
  const map: NameMap = { owner, chats: {}, people: {} };
  let nChats = 0;
  let nPeople = 0;
  for (const c of chats) {
    if (!ID.test(c.id) || c.isSelf) continue;
    if (c.type === 'direct' && nChats < MAX_CHATS) {
      const n = shownName(c).trim();
      if (n) { map.chats[c.id] = n.slice(0, 80); nChats++; }
    }
    if (c.type !== 'group') continue;
    for (const u of c.memberIds ?? []) {
      if (nPeople >= MAX_PEOPLE || u === 'me' || !ID.test(u) || map.people[u]) continue;
      const n = savedNameOf(u)?.trim();
      if (n) { map.people[u] = n.slice(0, 80); nPeople++; }
    }
  }
  return map;
}

export function parseNameMap(json: string | null | undefined, owner: string | undefined): NameMap | null {
  if (!json || !owner) return null;
  try {
    const m = JSON.parse(json) as NameMap;
    // another account's names never show
    if (m?.owner !== owner || typeof m.chats !== 'object' || typeof m.people !== 'object') return null;
    return m;
  } catch {
    return null;
  }
}

/** The background notification's names: the app's names win, the server's profile name is the fallback. */
export function bgNames(map: NameMap | null, chatId: string, from: string, group: boolean, fallback: { title: string; sender: string }): { title: string; sender: string } {
  if (!map) return fallback;
  if (group) return { title: fallback.title, sender: map.people[from] ?? fallback.sender };
  const n = map.chats[chatId] ?? fallback.title;
  return { title: n, sender: n };
}
