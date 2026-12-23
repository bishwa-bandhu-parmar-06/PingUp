/** Status viewer helpers (pure): client-side expiry and the "play the next contact" queue. */
import { safeId } from './validation';

/** Same lifetime as the server's STATUS_TTL_MS. */
export const STATUS_TTL_MS = 24 * 3_600_000;

/** Still inside its 24 hours? Items without a timestamp (demo data) never expire here. */
export const isStatusLive = (at: number | undefined, now: number) => !at || !Number.isFinite(at) || now - at < STATUS_TTL_MS;

/** Only the updates that haven't expired yet. */
export function liveStatusItems<T extends { at: number }>(items: T[] | undefined, now: number): T[] | undefined {
  return items?.filter((i) => isStatusLive(i.at, now));
}

/** The longest queue we pass in a route param (each id is a UUID). */
const MAX_QUEUE = 40;

/** Ids after `id` in the section the row was opened from → the `next` route param ("a,b,c"). */
export function queueAfter(ids: string[], id: string): string {
  const i = ids.indexOf(id);
  return (i < 0 ? [] : ids.slice(i + 1, i + 1 + MAX_QUEUE)).join(',');
}

/** Parse the `next` param: valid ids only, never the one on screen, no repeats. */
export function parseQueue(raw: string | string[] | undefined, current?: string): string[] {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (!s) return [];
  const out: string[] = [];
  for (const part of s.split(',').slice(0, MAX_QUEUE)) {
    const id = safeId(part.trim());
    if (id && id !== current && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Which way a finished drag goes: down closes, left plays the next contact, right goes back one update. */
export function swipeAction(dx: number, dy: number): 'close' | 'next' | 'prev' | null {
  if (dy > 110 && dy > Math.abs(dx)) return 'close';
  if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'next' : 'prev';
  return null;
}
