/** Calls shown inside a chat (WhatsApp's call bubbles): this chat's call history, turned into rows that sit between
 *  the messages in time order. */
import type { CallLog, Chat, Message } from '@/data/types';
import { t } from '@/i18n';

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
  if (s < 60) return t('calls.secs', { count: s });
  const m = Math.floor(s / 60);
  if (m < 60) return t('calls.mins', { count: m });
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${t('calls.hrs', { count: h })}${rest ? ` ${t('calls.mins', { count: rest })}` : ''}`;
}

/** Title / subtitle of a call bubble, and whether it is shown as missed (red). */
export function callEventText(c: CallEvent): { title: string; subtitle: string; missed: boolean } {
  const What = t(c.media === 'video' ? 'calls.videoCall' : 'calls.voiceCall');
  if (!c.outgoing && (c.state === 'missed' || c.state === 'cancelled' || c.state === 'busy')) {
    return { title: t(c.media === 'video' ? 'calls.missedVideo' : 'calls.missedVoice'), subtitle: t('calls.tapCallBack'), missed: true };
  }
  if (!c.outgoing && c.state === 'declined') return { title: What, subtitle: t('calls.declinedCallBack'), missed: true };
  if (c.state === 'ongoing' || c.state === 'ringing') return { title: What, subtitle: t('calls.ongoing'), missed: false };
  if (c.outgoing) {
    if (c.state === 'missed' || c.state === 'cancelled') return { title: What, subtitle: t('calls.noAnswer'), missed: false };
    if (c.state === 'declined') return { title: What, subtitle: t('calls.declined'), missed: false };
    if (c.state === 'busy') return { title: What, subtitle: t('calls.busy'), missed: false };
  }
  return { title: What, subtitle: c.durationSec > 0 ? callDuration(c.durationSec) : t('calls.tapCallAgain'), missed: false };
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
