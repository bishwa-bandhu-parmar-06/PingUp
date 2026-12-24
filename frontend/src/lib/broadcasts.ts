/** Broadcast lists: one message, sent to each person as their own encrypted 1-to-1 message. Like WhatsApp, only
 *  people who have me as a contact get it: here that means they wrote to me, opened or accepted our chat, so a
 *  broadcast never lands as a stranger's message request. The list lives on this phone and in the chat backup. */
import type { Message, MessageStatus } from '@/data/types';
import { t } from '@/i18n/core';

export const MAX_BROADCAST = 256;
export const MAX_LISTS = 50;

export interface BroadcastList { id: string; name: string; members: string[]; createdAt: number }
/** one send to the list */
export interface BroadcastSend {
  id: string; kind: Message['kind']; text?: string; caption?: string; at: number;
  /** person → our 1-to-1 chat (the copy there carries broadcastId = this id) */
  sent: Record<string, string>;
  skipped: string[];
  /** still to go (the send was interrupted): sending the same text again finishes it */
  left?: string[];
}
export interface BroadcastData { lists: BroadcastList[]; sends: Record<string, BroadcastSend[]> }
const EMPTY: BroadcastData = { lists: [], sends: {} };
const ID_RE = /^[A-Za-z0-9_-]{4,40}$/;

export function parseBroadcasts(raw: unknown): BroadcastData {
  const r = raw as Partial<BroadcastData> | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.lists)) return EMPTY;
  const lists = r.lists.filter((l): l is BroadcastList => !!l && typeof l.id === 'string' && ID_RE.test(l.id) && typeof l.name === 'string' && Array.isArray(l.members)
    && l.members.every((m) => typeof m === 'string')).map((l) => ({ ...l, members: [...new Set(l.members)].slice(0, MAX_BROADCAST) })).slice(0, MAX_LISTS);
  const sends: Record<string, BroadcastSend[]> = {};
  for (const l of lists) {
    const s = (r.sends as Record<string, unknown> | undefined)?.[l.id];
    if (Array.isArray(s)) sends[l.id] = s.filter((x): x is BroadcastSend => !!x && typeof x.id === 'string' && typeof x.at === 'number' && !!x.sent && typeof x.sent === 'object').slice(-500);
  }
  return { lists, sends };
}

export function listNameOf(l: Pick<BroadcastList, 'name' | 'members'>, nameOf: (id: string) => string): string {
  if (l.name.trim()) return l.name.trim();
  const names = l.members.slice(0, 3).map(nameOf);
  return l.members.length > 3 ? `${names.join(', ')} +${l.members.length - 3}` : names.join(', ') || t('msgExtras.broadcastList');
}

export function membersProblem(members: readonly string[]): string | null {
  if (members.length < 1) return t('msgExtras.pickOnePerson');
  if (members.length > MAX_BROADCAST) return t('msgExtras.maxPeople', { max: MAX_BROADCAST });
  return null;
}

/** Split who gets it: reachable (has me as a contact, no block) vs skipped. */
export function splitReach(members: readonly string[], reachable: readonly string[], blocked: readonly string[]): { to: string[]; skipped: string[] } {
  const ok = new Set(reachable);
  const to: string[] = [];
  const skipped: string[] = [];
  for (const m of members) (ok.has(m) && !blocked.includes(m) ? to : skipped).push(m);
  return { to, skipped };
}

const RANK: Record<MessageStatus, number> = { pending: 0, sent: 1, delivered: 2, read: 3 } as Record<MessageStatus, number>;
/** "Delivered to 4 of 6 · read by 2" from each person's copy of the message */
export function deliverySummary(send: BroadcastSend, statusOf: (person: string, chatId: string) => MessageStatus | 'failed' | undefined) {
  const people = Object.entries(send.sent);
  let delivered = 0;
  let read = 0;
  let failed = 0;
  let pending = 0;
  const perPerson: { id: string; status: MessageStatus | 'failed' | 'unknown' }[] = [];
  for (const [person, chatId] of people) {
    const st = statusOf(person, chatId);
    if (st === 'failed') failed++;
    else if (st && (RANK[st] ?? 0) >= RANK.read) { read++; delivered++; }
    else if (st && (RANK[st] ?? 0) >= RANK.delivered) delivered++;
    else if (!st || st === 'pending') pending++;
    perPerson.push({ id: person, status: st ?? 'unknown' });
  }
  return { total: people.length, delivered, read, failed, pending, skipped: send.skipped.length, perPerson };
}

/** The interrupted send that sending this text again should finish (only those it didn't reach get it). */
export function resumableSend(sends: readonly BroadcastSend[] | undefined, what: { text?: string; kind: Message['kind'] }): BroadcastSend | undefined {
  const last = sends?.at(-1);
  return last && last.left?.length && what.kind === 'text' && last.kind === 'text' && last.text === what.text ? last : undefined;
}

/** A recorded send with one more person reached (or skipped). */
export function withPerson(s: BroadcastSend, person: string, chatId: string | null): BroadcastSend {
  const left = (s.left ?? []).filter((p) => p !== person);
  const next: BroadcastSend = chatId ? { ...s, sent: { ...s.sent, [person]: chatId } } : { ...s, skipped: s.skipped.includes(person) ? s.skipped : [...s.skipped, person] };
  return { ...next, left: left.length ? left : undefined };
}
