/** Photo sizing rules (pure — unit tested). Applied on the phone before a photo is encrypted + uploaded. */

/** Standard quality: like WhatsApp, long side ≤ 1600 px at JPEG ~0.78 — sharp on a phone, a fraction of the bytes. */
export const STANDARD = { maxSide: 1600, quality: 0.78 } as const;
/** "HD" toggle: much closer to the original. */
export const HD = { maxSide: 4096, quality: 0.92 } as const;
/** Profile photos: square, small. */
export const AVATAR = { maxSide: 640, quality: 0.82 } as const;

/** Size that fits inside `maxSide` × `maxSide`, keeping the aspect ratio (never upscales). */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number; resized: boolean } {
  if (!(width > 0) || !(height > 0)) return { width, height, resized: false };
  const long = Math.max(width, height);
  if (long <= maxSide) return { width, height, resized: false };
  const k = maxSide / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), resized: true };
}

/** Animated GIFs are sent as they are (re-encoding would freeze them). */
export const keepAsIs = (mimeType?: string) => mimeType === 'image/gif';

/**
 * Album layout for consecutive photos: 1 → single, 2 → side by side, 3 → one big + two,
 * 4+ → 2×2 with "+N" on the last tile.
 */
export function albumTiles(count: number): { shown: number; more: number } {
  // the 4th tile is still a photo of its own; "+N" on it counts the photos not shown (7 → +3)
  const shown = Math.min(count, 4);
  return { shown, more: count > 4 ? count - 4 : 0 };
}

/** The centred square of a w×h photo (profile / group photos from the viewer, like WhatsApp's default crop). */
export function centerSquare(w: number, h: number) {
  const side = Math.min(w, h);
  return { originX: Math.floor((w - side) / 2), originY: Math.floor((h - side) / 2), width: side, height: side };
}

/** Next clockwise quarter turn (0 → 90 → 180 → 270 → 0). */
export const rotateCw = (deg: number) => (deg + 90) % 360;
