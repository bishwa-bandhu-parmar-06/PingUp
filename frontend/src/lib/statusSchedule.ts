/** Scheduled statuses: the allowed time window and labels (pure, so it's unit-tested). */
import { t } from '@/i18n/core';
import { clockTime, fmtDate } from '@/i18n/format';
import { cleanStatusStyle, type StatusTextStyle } from '@/lib/statusStyle';

/** Keep in step with SCHEDULE_MIN_MS / SCHEDULE_MAX_MS in backend status.service.ts (it allows a little slack). */
export const SCHEDULE_MIN_MS = 5 * 60_000;
export const SCHEDULE_MAX_MS = 7 * 24 * 3_600_000;
/** A queued (offline) scheduled post this close to its time is simply posted now. */
export const SCHEDULE_SEND_NOW_MS = 4.5 * 60_000;

export function scheduleProblem(at: number, now: number): string | null {
  if (!Number.isFinite(at)) return t('status.pickDateTime');
  if (at - now < SCHEDULE_MIN_MS) return t('status.pickAtLeast5');
  if (at - now > SCHEDULE_MAX_MS) return t('status.upTo7Days');
  return null;
}

/** First suggestion: an hour from now, on the next 5 minutes. */
export function defaultScheduleTime(now: number): number {
  const step = 5 * 60_000;
  return Math.ceil((now + 3_600_000) / step) * step;
}

/** A picked date / time kept inside the window (date pick keeps the time, time pick keeps the date). */
export function clampSchedule(at: number, now: number): number {
  const min = Math.ceil((now + SCHEDULE_MIN_MS) / 60_000) * 60_000;
  return Math.min(Math.max(at, min), now + SCHEDULE_MAX_MS);
}

const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** "Today, 9:41 pm" / "Tomorrow, 8:00 am" / "Mon 28 Dec, 7:30 pm" */
export function scheduleWhen(at: number, now: number): string {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  const day = days === 0 ? t('common.today') : days === 1 ? t('common.tomorrow')
    : fmtDate(at, { weekday: 'short', day: 'numeric', month: 'short' });
  return t('status.whenAt', { day, time: clockTime(at) });
}

export const scheduledLabel = (at: number, now: number) => t('status.scheduledLabel', { when: scheduleWhen(at, now) });

/** When to really send a queued post: its time, or now (undefined) if that's already too close. */
export function sendAt(scheduleAt: number | undefined, now: number): number | undefined {
  return scheduleAt && scheduleAt - now > SCHEDULE_SEND_NOW_MS ? scheduleAt : undefined;
}

/* ---------- the server's scheduled rows ---------- */
export interface ScheduledStatusDTO {
  id: string;
  clientId: string | null;
  kind: 'text' | 'image' | 'video' | 'voice';
  text?: string;
  caption?: string;
  background?: string;
  font?: string;
  style?: unknown;
  media?: { url: string; mimeType: string; durationSec?: number };
  audience?: 'contacts' | 'close_friends';
  mentions?: string[];
  publishAt: string;
}
export interface ScheduledStatus {
  id: string;
  clientId?: string;
  kind: ScheduledStatusDTO['kind'];
  text?: string;
  caption?: string;
  background?: string;
  font?: string;
  style?: StatusTextStyle;
  mediaUrl?: string;
  closeFriends?: boolean;
  publishAt: number;
}

export const toScheduled = (d: ScheduledStatusDTO): ScheduledStatus => ({
  id: d.id, clientId: d.clientId ?? undefined, kind: d.kind, text: d.text, caption: d.caption, background: d.background, font: d.font,
  style: cleanStatusStyle(d.style), mediaUrl: d.media?.url, closeFriends: d.audience === 'close_friends' || undefined, publishAt: Date.parse(d.publishAt),
});


/** Server id → archive id of my scheduled posts, kept on the phone so a failure after a restart can still drop
 *  its archive entry (the list may not be loaded). */
export type ScheduledClientMap = Record<string, string>;
export function parseClientMap(raw: string | null | undefined): ScheduledClientMap {
  try {
    const v = JSON.parse(raw ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}
export function clientMapPut(m: ScheduledClientMap, id: string, clientId: string, max = 100): ScheduledClientMap {
  const entries = Object.entries(m).filter(([k]) => k !== id);
  return Object.fromEntries([...entries, [id, clientId]].slice(-max));
}
export function clientMapTake(m: ScheduledClientMap, id: string): { clientId?: string; rest: ScheduledClientMap } {
  const { [id]: clientId, ...rest } = m;
  return { clientId, rest };
}
