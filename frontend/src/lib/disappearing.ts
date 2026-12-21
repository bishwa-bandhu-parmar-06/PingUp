/**
 * Disappearing messages — one place for the timer rules (pure, unit-tested).
 *
 * - Each chat has a timer (`Chat.disappearingSeconds`, 0 = off) that both sides keep in step.
 * - A message I send while it's on gets `expiresAt = createdAt + timer`. The duration travels inside
 *   the end-to-end encrypted payload (`ttl`), so the receiver computes the same expiry from the send time.
 * - Messages sent before the timer was turned on have no `expiresAt` and never expire.
 * - Once expired, a message is hidden at once and deleted from this phone (row and media file) —
 *   starred messages included: there's no "keep", and the timer means the message is gone.
 * - System notices (who changed the timer) never expire.
 */
import type { Message } from '@/data/types';

export const TIMER_SECONDS = [86_400, 604_800, 7_776_000] as const;
export type TimerSeconds = 0 | (typeof TIMER_SECONDS)[number];
export const TIMER_CHOICES: { seconds: TimerSeconds; label: string }[] = [
  { seconds: 86_400, label: '24 hours' },
  { seconds: 604_800, label: '7 days' },
  { seconds: 7_776_000, label: '90 days' },
  { seconds: 0, label: 'Off' },
];
export const isTimer = (s: unknown): s is TimerSeconds => s === 0 || (TIMER_SECONDS as readonly unknown[]).includes(s);
export const timerLabel = (s?: number) => TIMER_CHOICES.find((c) => c.seconds === (s ?? 0))?.label ?? 'Off';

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
/** The centred notice line: "You turned on disappearing messages. New messages will…" */
export const timerNotice = (actor: string, seconds: number) => `${actor} ${timerNoticeText(seconds)}`;
