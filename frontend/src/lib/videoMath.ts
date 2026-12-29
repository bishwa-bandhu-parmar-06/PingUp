/** Pure helpers for the video send preview (trim timeline, size estimate). */

/** WhatsApp-like caps: 32 MB per video, GIFs up to 7 s. */
export const MAX_VIDEO_BYTES = 32 * 1024 * 1024;
export const GIF_MAX_SEC = 7;
/** the shortest clip the trim handles allow */
export const MIN_CLIP_SEC = 1;

export interface Trim { start: number; end: number }

/** Move one trim handle by `delta` seconds, keeping the clip inside 0..total, at least minLen and at most maxLen
 *  long (GIFs). */
export function moveHandle(t: Trim, handle: 'start' | 'end', delta: number, total: number, maxLen = Infinity, minLen = MIN_CLIP_SEC): Trim {
  const min = Math.min(minLen, total);
  if (handle === 'start') return { start: Math.max(0, t.end - maxLen, Math.min(t.end - min, t.start + delta)), end: t.end };
  return { start: t.start, end: Math.min(total, t.start + maxLen, Math.max(t.start + min, t.end + delta)) };
}

/** Clip a trim to at most maxLen seconds, keeping its start. */
export const capTrim = (t: Trim, maxLen: number): Trim => (t.end - t.start > maxLen ? { start: t.start, end: t.start + maxLen } : t);

/** Video upload quality (the send preview's HD button cycles these, starting from Settings › Storage and data). */
export type VideoQuality = 'standard' | 'hd' | 'original';
export const STANDARD_VIDEO_BPS = 2_000_000;
export const HD_VIDEO_BPS = 5_000_000;
const AUDIO_BPS = 128_000;

/** `true` / `false` are the old HD switch (on = the source as recorded). */
const asQuality = (q: boolean | VideoQuality): VideoQuality => (q === true ? 'original' : q === false ? 'standard' : q);

/** What the sent file will weigh: original keeps the source bit rate; HD / standard re-encode to ~5 / ~2 Mbps (+ audio). */
export function sentBytes(trimmedBytes: number, lenSec: number, quality: boolean | VideoQuality): number {
  const q = asQuality(quality);
  if (q === 'original') return trimmedBytes;
  const cap = Math.round((lenSec * ((q === 'hd' ? HD_VIDEO_BPS : STANDARD_VIDEO_BPS) + AUDIO_BPS)) / 8);
  return trimmedBytes ? Math.min(trimmedBytes, cap) : cap;
}

/** The source's average bit rate (bits/s) from its size and length; 0 when unknown. */
export const sourceBitrate = (bytes: number, durationSec: number) => (bytes > 0 && durationSec > 0 ? Math.round((bytes * 8) / durationSec) : 0);

/** HD: does the source already fit HD (≤ 1920 px, ≤ ~5 Mbps)? Then it is sent as recorded — re-encoding it would
 *  only lose quality (and could make it bigger). */
export function fitsHd(w: number | undefined, h: number | undefined, bitrate: number): boolean {
  if (!w || !h || !bitrate) return false;
  return Math.max(w, h) <= 1920 && bitrate <= HD_VIDEO_BPS + AUDIO_BPS;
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

/** Long side capped at `maxSide` (1280 for standard quality, 1920 for HD), never upscaled. -1 = keep. */
export function standardVideoSize(w?: number, h?: number, maxSide = 1280): { width: number; height: number } {
  if (!w || !h) return { width: -1, height: -1 };
  const long = Math.max(w, h);
  if (long <= maxSide) return { width: -1, height: -1 };
  return w >= h ? { width: maxSide, height: -1 } : { width: -1, height: maxSide };
}

/** a place inside the video, whatever was asked for */
export const seekTo = (sec: number, total: number): number => Math.max(0, Math.min(total > 0 ? total : 0, Number.isFinite(sec) ? sec : 0));
