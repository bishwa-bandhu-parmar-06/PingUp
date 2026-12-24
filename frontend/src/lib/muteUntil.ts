/** Chat mute with a duration, like WhatsApp: 8 hours / 1 week / Always. */
import type { Chat } from '@/data/types';
import { t } from '@/i18n/core';
import { clockTime, fmtDate } from '@/i18n/format';

export interface MuteChoice {
  key: '8h' | '1w' | 'always';
  label: string;
  /** null = always */
  seconds: number | null;
}

export const MUTE_CHOICES: readonly MuteChoice[] = [
  { key: '8h', get label() { return t('chat.hours', { count: 8 }); }, seconds: 8 * 3600 },
  { key: '1w', get label() { return t('chat.weeks', { count: 1 }); }, seconds: 7 * 24 * 3600 },
  { key: 'always', get label() { return t('chat.muteAlways'); }, seconds: null },
];

/** the longest timed mute the server takes (anything longer is "Always") */
export const MAX_MUTE_SECONDS = 7 * 24 * 3600;

/** a mute that ends after this is "Always" (the server's far-future date) */
const ALWAYS_AFTER = Date.UTC(9000, 0, 1);

/** A choice → the store's `until`: epoch ms, or null for Always. */
export const muteUntilFor = (c: MuteChoice, now: number): number | null => (c.seconds == null ? null : now + c.seconds * 1000);

/** The server's `mutedUntil` (ISO, null when not muted) → epoch ms / null (Always) / undefined (not muted). */
export function parseMutedUntil(iso: string | null | undefined, muted: boolean): number | null | undefined {
  if (!muted) return undefined;
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || t >= ALWAYS_AFTER) return null;
  return t;
}

/** Is this chat muted right now (a timed mute that has run out isn't)? */
export const isMutedNow = (c: Pick<Chat, 'muted' | 'mutedUntil'>, now: number) => !!c.muted && (c.mutedUntil == null || c.mutedUntil > now);

/** Seconds to send the server for a mute ending at `until` (null = Always → undefined); ≤ 0 = already over. */
export function muteSecondsLeft(until: number | null | undefined, now: number): number | undefined {
  if (until == null) return undefined;
  return Math.min(MAX_MUTE_SECONDS, Math.round((until - now) / 1000));
}

/** Chats whose timed mute has ended, unmuted; the same array when nothing changed. */
export function expireMutes<T extends Pick<Chat, 'muted' | 'mutedUntil'>>(chats: T[], now: number): T[] {
  let changed = false;
  const out = chats.map((c) => {
    if (!c.muted || c.mutedUntil == null || c.mutedUntil > now) return c;
    changed = true;
    return { ...c, muted: false, mutedUntil: undefined };
  });
  return changed ? out : chats;
}

/** When the next timed mute ends (ms), or null if none. */
export function nextMuteEnd(chats: Pick<Chat, 'muted' | 'mutedUntil'>[], now: number): number | null {
  let next: number | null = null;
  for (const c of chats) {
    if (c.muted && c.mutedUntil != null && c.mutedUntil > now && (next == null || c.mutedUntil < next)) next = c.mutedUntil;
  }
  return next;
}

/** "Muted until 18:30" / "Muted until Tue 9:00" / "Muted" (Always) — for info screens. */
export function mutedLabel(c: Pick<Chat, 'muted' | 'mutedUntil'>, now: number): string | null {
  if (!isMutedNow(c, now)) return null;
  if (c.mutedUntil == null) return t('chat.muted');
  const d = new Date(c.mutedUntil);
  const time = clockTime(c.mutedUntil);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  if (sameDay) return t('chat.mutedUntil', { time });
  return t('chat.mutedUntil', { time: t('chat.dayAndTime', { day: fmtDate(d, { weekday: 'short', day: 'numeric', month: 'short' }), time }) });
}
