/**
 * Search on the phone (pure, unit tested): contacts by saved name, PingUp name, @username or number,
 * and messages by text. Nothing here talks to the server — message search never leaves the phone.
 */
import type { Message } from '@/data/types';
import type { SyncResult } from './contactSync';
import { normalizeE164 } from './phone';

export type OnPingUpRow = SyncResult['onPingUp'][number];
export type InviteRow = SyncResult['invite'][number];

/** Lowercase, accents stripped, spaces collapsed: "  Ré  NA " → "re na". */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export const digitsOf = (s: string) => s.replace(/\D/g, '');

/** A search term, prepared once per keystroke. */
export interface Query {
  text: string;
  /** without a leading @ */
  handle: string;
  /** digits, when the term looks like part of a phone number (3+ digits, nothing else but separators) */
  digits?: string;
}

export function makeQuery(raw: string): Query | null {
  const text = fold(raw);
  if (!text) return null;
  const onlyNumberish = /^[+\d\s().-]+$/.test(raw.trim());
  const d = digitsOf(raw);
  return { text, handle: text.replace(/^@/, ''), digits: onlyNumberish && d.length >= 3 ? d.replace(/^0+/, '') : undefined };
}

/** Does any word of `name` start with the term, or the term appear inside it? (WhatsApp-like: "ra" finds "Rahul", "Sita Ram") */
const nameHit = (name: string | undefined, q: Query) => !!name && fold(name).includes(q.text);
const numberHit = (e164: string | undefined, q: Query) => !!q.digits && !!e164 && digitsOf(e164).includes(q.digits);

export function matchOnPingUp(r: OnPingUpRow, q: Query): boolean {
  return (
    nameHit(r.contactName, q) ||
    nameHit(r.user.name, q) ||
    (!!r.user.username && fold(r.user.username).startsWith(q.handle)) ||
    numberHit(r.number, q)
  );
}

export function matchInvite(r: InviteRow, q: Query): boolean {
  return nameHit(r.contactName, q) || numberHit(r.number, q);
}

/** Filter both sections of the synced address book. An empty term returns everything. */
export function searchBook(book: Pick<SyncResult, 'onPingUp' | 'invite'> | null | undefined, raw: string) {
  if (!book) return { onPingUp: [] as OnPingUpRow[], invite: [] as InviteRow[] };
  const q = makeQuery(raw);
  if (!q) return { onPingUp: book.onPingUp, invite: book.invite };
  return { onPingUp: book.onPingUp.filter((r) => matchOnPingUp(r, q)), invite: book.invite.filter((r) => matchInvite(r, q)) };
}

/**
 * The number to ask the server about, when the search term is a complete phone number that isn't
 * already in my synced phonebook ("9876543210", "09876543210", "+91 98765 43210" → "+919876543210").
 * Anything else (a name, a partial number, a number I already have saved) → undefined: no lookup.
 */
export function numberLookupTarget(
  raw: string,
  book: Pick<SyncResult, 'onPingUp' | 'invite'> | null | undefined,
  opts: { callingCode?: string; myNumber?: string | null } = {},
): string | undefined {
  const t = raw.trim();
  if (!/^[+\d\s().-]+$/.test(t) || digitsOf(t).length < 8) return undefined;
  const e164 = normalizeE164(t, opts.callingCode);
  if (!e164 || e164 === opts.myNumber) return undefined;
  if (book && (book.onPingUp.some((r) => r.number === e164) || book.invite.some((r) => r.number === e164))) return undefined;
  return e164;
}

/** Text a message can be found by (same fields the SQLite index stores). */
export const messageText = (m: Message) =>
  m.deleted || m.kind === 'system' ? '' : [m.text, m.caption, m.poll?.question, m.media?.fileName].filter(Boolean).join(' ');

/** In-memory message search (demo mode / not-yet-persisted): newest first. */
export function searchMessages(all: Record<string, Message[]>, raw: string, limit = 50): Message[] {
  const q = makeQuery(raw);
  if (!q) return [];
  const out: Message[] = [];
  for (const list of Object.values(all)) for (const m of list) if (fold(messageText(m)).includes(q.text)) out.push(m);
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
}

/** "…ordered the cake for Saturday…" — a snippet around the first hit. */
export function snippet(text: string, raw: string, width = 60): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const i = fold(flat).indexOf(fold(raw));
  if (i < 0 || flat.length <= width) return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
  const start = Math.max(0, i - Math.floor(width / 3));
  const end = Math.min(flat.length, start + width);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}
