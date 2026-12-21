/** Pure helpers for the video send preview (trim timeline, size estimate). */

/** WhatsApp-like caps: 32 MB per video, GIFs up to 7 s. */
export const MAX_VIDEO_BYTES = 32 * 1024 * 1024;
export const GIF_MAX_SEC = 7;
/** the shortest clip the trim handles allow */
export const MIN_CLIP_SEC = 1;

export interface Trim { start: number; end: number }

/**
 * Move one trim handle by `delta` seconds, keeping the clip inside 0..total, at least minLen and at
 * most maxLen long (GIFs).
 */
export function moveHandle(t: Trim, handle: 'start' | 'end', delta: number, total: number, maxLen = Infinity, minLen = MIN_CLIP_SEC): Trim {
  const min = Math.min(minLen, total);
  if (handle === 'start') return { start: Math.max(0, t.end - maxLen, Math.min(t.end - min, t.start + delta)), end: t.end };
  return { start: t.start, end: Math.min(total, t.start + maxLen, Math.max(t.start + min, t.end + delta)) };
}

/** Clip a trim to at most maxLen seconds, keeping its start. */
export const capTrim = (t: Trim, maxLen: number): Trim => (t.end - t.start > maxLen ? { start: t.start, end: t.start + maxLen } : t);

/** What the sent file will weigh: HD keeps the source bit rate; standard re-encodes to ~2 Mbps (+ audio). */
export function sentBytes(trimmedBytes: number, lenSec: number, hd: boolean): number {
  if (hd) return trimmedBytes;
  const cap = Math.round((lenSec * (2_000_000 + 128_000)) / 8);
  return trimmedBytes ? Math.min(trimmedBytes, cap) : cap;
}

/** Is anything cut off? (a hair at either end doesn't count) */
export const isTrimmed = (t: Trim, total: number) => t.start > 0.05 || t.end < total - 0.05;

/** Rough size of the trimmed clip: the same bit rate over a shorter time. */
export function estimateBytes(totalBytes: number, total: number, t: Trim): number {
  if (!totalBytes || !total) return 0;
  return Math.round((totalBytes * Math.max(0, t.end - t.start)) / total);
}

/** Times (s) of the frames shown along the timeline: the middle of each of n equal slices. */
export function timelineTimes(total: number, n: number): number[] {
  if (total <= 0 || n <= 0) return [];
  return Array.from({ length: n }, (_, i) => +((total * (i + 0.5)) / n).toFixed(3));
}

/** "0:05", "1:20" */
export function clipTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Long side capped at 1280 for standard quality (HD keeps the original), never upscaled. */
export function standardVideoSize(w?: number, h?: number): { width: number; height: number } {
  if (!w || !h) return { width: -1, height: -1 };
  const long = Math.max(w, h);
  if (long <= 1280) return { width: -1, height: -1 };
  return w >= h ? { width: 1280, height: -1 } : { width: -1, height: 1280 };
}
