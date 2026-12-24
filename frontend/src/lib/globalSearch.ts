/** Chats › Search: the filter pills and how each one matches. Pure — the screen feeds it messages from the phone's
 *  own database (or memory in demo mode); message content never goes to the server. */
import type { Message, MessageKind } from '@/data/types';
import { t, type TKey } from '@/i18n';
import { messageText } from './contactSearch';

/** Filters that pick messages (photos, links…) vs. ones that pick chats / people. */
export type MessageFilter = 'photos' | 'videos' | 'links' | 'gifs' | 'audio' | 'documents' | 'polls';
export type PeopleFilter = 'unread' | 'contacts' | 'nonContacts';
export type SearchFilter = MessageFilter | PeopleFilter;

/** The pills, in WhatsApp's order. Stickers and Events aren't message types PingUp has yet, so they're left out
 *  rather than shown as pills that can never match anything. */
const FILTER_LABEL: Record<SearchFilter, TKey> = {
  unread: 'contacts.presetUnread', photos: 'contacts.filterPhotos', videos: 'contacts.filterVideos', links: 'contacts.filterLinks',
  gifs: 'contacts.filterGifs', audio: 'groups.audio', documents: 'contacts.filterDocuments', polls: 'contacts.filterPolls',
  contacts: 'contacts.contacts', nonContacts: 'contacts.filterNonContacts',
};
const filter = (key: SearchFilter) => ({ key, get label() { return t(FILTER_LABEL[key]); } });
// `label` is read at render, so it follows the app language
export const SEARCH_FILTERS: { readonly key: SearchFilter; readonly label: string }[] = (
  ['unread', 'photos', 'videos', 'links', 'gifs', 'audio', 'documents', 'polls', 'contacts', 'nonContacts'] as const
).map(filter);

export const isMessageFilter = (f: SearchFilter | null | undefined): f is MessageFilter =>
  !!f && f !== 'unread' && f !== 'contacts' && f !== 'nonContacts';

/** Which stored kinds a filter can match (narrows the SQL; `matchesFilter` makes the final call). */
export const KINDS_FOR: Record<MessageFilter, MessageKind[]> = {
  photos: ['image'],
  videos: ['video'],
  gifs: ['video'],
  audio: ['voice', 'document'],
  documents: ['document'],
  polls: ['poll'],
  links: ['text', 'image', 'video', 'document'],
};

const LINK_RE = /(?:https?:\/\/|www\.)[^\s]+|\b[a-z0-9-]+\.(?:com|in|org|net|io|dev|app|co|me|ly|gg|tv)\b(?:\/[^\s]*)?/i;
const isAudioMime = (m?: string) => !!m && m.startsWith('audio/');

/** The first link in a message, if any (for the result's subtitle). */
export function firstLink(m: Message): string | null {
  const hit = LINK_RE.exec(`${m.text ?? ''} ${m.caption ?? ''}`);
  return hit ? hit[0] : null;
}

export function matchesFilter(m: Message, f: MessageFilter): boolean {
  if (m.deleted || m.kind === 'system' || m.kind === 'call') return false;
  switch (f) {
    case 'photos': return m.kind === 'image';
    case 'videos': return m.kind === 'video' && !m.media?.gif;
    case 'gifs': return m.kind === 'video' && !!m.media?.gif;
    case 'audio': return m.kind === 'voice' || (m.kind === 'document' && isAudioMime(m.media?.mimeType));
    case 'documents': return m.kind === 'document' && !isAudioMime(m.media?.mimeType);
    case 'polls': return m.kind === 'poll';
    case 'links': return !!firstLink(m);
  }
}

/** Text the term is matched against (body, caption, poll question, file name — as the SQLite index). */
export const searchableText = messageText;

/** Memory fallback (demo mode / no database): newest first. */
export function filterMessages(all: Record<string, Message[]>, opts: { term?: string; filter?: MessageFilter | null; limit?: number }): Message[] {
  const t = opts.term?.trim().toLowerCase() ?? '';
  const out: Message[] = [];
  for (const list of Object.values(all)) {
    for (const m of list) {
      if (m.deleted || m.kind === 'system' || m.kind === 'call') continue;
      if (opts.filter && !matchesFilter(m, opts.filter)) continue;
      if (t && !searchableText(m).toLowerCase().includes(t)) continue;
      if (!opts.filter && !t) continue;
      out.push(m);
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, opts.limit ?? 200);
}

/** Splits `text` around case-insensitive hits of `term` (for bold highlighting). */
export function highlightParts(text: string, term: string): { text: string; hit: boolean }[] {
  const t = term.trim();
  if (!t) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const needle = t.toLowerCase();
  const out: { text: string; hit: boolean }[] = [];
  let i = 0;
  for (;;) {
    const j = lower.indexOf(needle, i);
    if (j < 0) break;
    if (j > i) out.push({ text: text.slice(i, j), hit: false });
    out.push({ text: text.slice(j, j + needle.length), hit: true });
    i = j + needle.length;
  }
  if (i < text.length) out.push({ text: text.slice(i), hit: false });
  return out.length ? out : [{ text, hit: false }];
}
