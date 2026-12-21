/**
 * Calls shown inside a chat (WhatsApp's call bubbles): this chat's call history, turned into rows that
 * sit between the messages in time order. Nothing here is stored as a message — it is derived from the
 * call log the server keeps.
 */
import type { CallLog, Chat, Message } from '@/data/types';

export interface CallEvent {
  logId: string;
  media: 'voice' | 'video';
  outgoing: boolean;
  /** server state: ended · missed · declined · cancelled · busy · ongoing · ringing */
  state: string;
  durationSec: number;
  /** who to call back (a person, or the group for group calls) */
  callbackId: string;
}

/** "8 secs", "1 min", "10 mins", "1 hr 5 mins" */
export function callDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} sec${s === 1 ? '' : 's'}`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${h} hr${h === 1 ? '' : 's'}${rest ? ` ${rest} min${rest === 1 ? '' : 's'}` : ''}`;
}

/** Title / subtitle of a call bubble, and whether it is shown as missed (red). */
export function callEventText(c: CallEvent): { title: string; subtitle: string; missed: boolean } {
  const what = c.media === 'video' ? 'video call' : 'voice call';
  const What = c.media === 'video' ? 'Video call' : 'Voice call';
  if (!c.outgoing && (c.state === 'missed' || c.state === 'cancelled' || c.state === 'busy')) {
    return { title: `Missed ${what}`, subtitle: 'Tap to call back', missed: true };
  }
  if (!c.outgoing && c.state === 'declined') return { title: What, subtitle: 'Declined · tap to call back', missed: true };
  if (c.state === 'ongoing' || c.state === 'ringing') return { title: What, subtitle: 'Ongoing', missed: false };
  if (c.outgoing) {
    if (c.state === 'missed' || c.state === 'cancelled') return { title: What, subtitle: 'No answer', missed: false };
    if (c.state === 'declined') return { title: What, subtitle: 'Declined', missed: false };
    if (c.state === 'busy') return { title: What, subtitle: 'Busy', missed: false };
  }
  return { title: What, subtitle: c.durationSec > 0 ? callDuration(c.durationSec) : 'Tap to call again', missed: false };
}

/** This chat's calls as rows for the message list (oldest first, only calls with a known time). */
export function callRowsFor(chat: Pick<Chat, 'id' | 'type' | 'avatarId' | 'isSelf'>, logs: readonly CallLog[]): Message[] {
  if (chat.isSelf) return [];
  return logs
    .filter((l) => l.at !== undefined && (l.chatId === chat.id || (chat.type === 'direct' && !l.isGroup && !l.chatId && l.personId === chat.avatarId)))
    .map((l): Message => ({
      id: `call-${l.id}`,
      chatId: chat.id,
      senderId: l.outgoing ? 'me' : l.personId,
      kind: 'call',
      createdAt: l.at!,
      server: true,
      call: {
        logId: l.id, media: l.media, outgoing: !!l.outgoing, state: l.state ?? (l.direction === 'missed' ? 'missed' : 'ended'),
        durationSec: l.durationSec ?? 0, callbackId: l.isGroup && l.chatId ? l.chatId : l.personId,
      },
    }))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Messages and call rows together, in time order. */
export function mergeByTime(messages: readonly Message[], calls: readonly Message[]): Message[] {
  if (!calls.length) return messages as Message[];
  const out: Message[] = [];
  let j = 0;
  for (const m of messages) {
    while (j < calls.length && calls[j].createdAt <= m.createdAt) out.push(calls[j++]);
    out.push(m);
  }
  while (j < calls.length) out.push(calls[j++]);
  return out;
}
