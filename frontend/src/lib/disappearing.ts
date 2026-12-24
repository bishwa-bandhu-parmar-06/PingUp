/** Disappearing messages — one place for the timer rules (pure, unit-tested). */
import type { Message } from '@/data/types';
import { t } from '@/i18n/core';

export const TIMER_SECONDS = [86_400, 604_800, 7_776_000] as const;
export type TimerSeconds = 0 | (typeof TIMER_SECONDS)[number];
export const TIMER_CHOICES: { seconds: TimerSeconds; label: string }[] = [
  { seconds: 86_400, get label() { return t('chat.hours', { count: 24 }); } },
  { seconds: 604_800, get label() { return t('chat.days', { count: 7 }); } },
  { seconds: 7_776_000, get label() { return t('chat.days', { count: 90 }); } },
  { seconds: 0, get label() { return t('common.off'); } },
];
export const isTimer = (s: unknown): s is TimerSeconds => s === 0 || (TIMER_SECONDS as readonly unknown[]).includes(s);
export const timerLabel = (s?: number) => TIMER_CHOICES.find((c) => c.seconds === (s ?? 0))?.label ?? t('common.off');

/** The Privacy › Default message timer setting ('24h' | '7d' | '90d' | 'off') ↔ seconds */
const DEFAULTS = { off: 0, '24h': 86_400, '7d': 604_800, '90d': 7_776_000 } as const;
export type DefaultTimer = keyof typeof DEFAULTS;
export const defaultToSeconds = (v: DefaultTimer): TimerSeconds => DEFAULTS[v];
export const secondsToDefault = (s: number): DefaultTimer => (Object.entries(DEFAULTS).find(([, v]) => v === s)?.[0] as DefaultTimer | undefined) ?? 'off';

/** A new message of mine in a chat with this timer: stamped with its expiry (system notices never). */
export function stampExpiry(m: Message, timerSeconds?: number): Message {
  if (m.expiresAt || m.kind === 'system' || !timerSeconds || !isTimer(timerSeconds)) return m;
  return { ...m, expiresAt: m.createdAt + timerSeconds * 1000 };
}

/** The duration to put in the encrypted payload — only one of the allowed timers. */
export function ttlOf(m: Pick<Message, 'createdAt' | 'expiresAt'>): TimerSeconds | undefined {
  if (!m.expiresAt) return undefined;
  const s = Math.round((m.expiresAt - m.createdAt) / 1000);
  return (TIMER_SECONDS as readonly number[]).includes(s) ? (s as TimerSeconds) : undefined;
}

export const isExpired = (m: Pick<Message, 'expiresAt'>, now: number) => !!m.expiresAt && m.expiresAt <= now;
/** The newest message a chat list shows (no system lines, nothing expired). Looks from the end, so a long chat costs
 *  no more than a short one. */
export function lastShown<T extends Pick<Message, 'expiresAt' | 'kind'>>(list: readonly T[] | undefined, now: number): T | undefined {
  for (let i = (list?.length ?? 0) - 1; i >= 0; i--) {
    const m = list![i];
    if (m.kind !== 'system' && !isExpired(m, now)) return m;
  }
  return undefined;
}

/** what may be shown: expired messages never flash on screen, even before the cleanup runs */
export const visibleMessages = <T extends Pick<Message, 'expiresAt'>>(list: T[], now: number) => (list.some((m) => isExpired(m, now)) ? list.filter((m) => !isExpired(m, now)) : list);

/** The soonest expiry still ahead (to schedule the next cleanup), or undefined. */
export function nextExpiry(lists: Iterable<Message[]>, now: number): number | undefined {
  let next: number | undefined;
  for (const list of lists) for (const m of list) if (m.expiresAt && m.expiresAt > now && (next === undefined || m.expiresAt < next)) next = m.expiresAt;
  return next;
}

/** The notice as the server posts it (the actor is shown in front: "You …", "Rahul …"). */
export const timerNoticeText = (seconds: number) =>
  seconds ? `turned on disappearing messages. New messages will disappear from this chat after ${timerLabel(seconds)}.` : 'turned off disappearing messages.';
/** a system message about the timer (also the older "(24 hours)" wording) */
export const isTimerNotice = (text?: string) => /^turned (on|off) disappearing messages/.test(text ?? '');
