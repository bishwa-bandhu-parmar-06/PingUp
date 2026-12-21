/**
 * Pure geometry for the photo editor. Every drawing / sticker / text position is stored relative to
 * the photo (0..1 on each side, sizes as a fraction of the photo's width), so it lines up the same on
 * screen and in the full-size exported file, and survives rotating / cropping the photo.
 */

/** WhatsApp's vertical colour bar, top → bottom */
export const SLIDER_COLORS = ['#FFFFFF', '#FFEB3B', '#FF3B30', '#34C759', '#00E5FF', '#2979FF', '#E040FB', '#000000'] as const;

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');

/** colour at t (0 = top … 1 = bottom) of the bar */
export function colorAt(t: number, stops: readonly string[] = SLIDER_COLORS): string {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = hex(stops[i]);
  const b = hex(stops[i + 1]);
  return `#${a.map((v, k) => toHex(v + (b[k] - v) * f)).join('')}`.toUpperCase();
}

export type BrushId = 'thin' | 'medium' | 'thick' | 'blur';
/** stroke width as a fraction of the photo's width (≈3 / 7 / 14 px on a 390-pt-wide phone) */
export const BRUSH_WIDTH: Record<BrushId, number> = { thin: 0.008, medium: 0.018, thick: 0.036, blur: 0.075 };

/** a flat [x0, y0, x1, y1, …] list in photo units (0..1) */
export type Points = number[];

/** Smooth SVG path through the points (quadratic curves through mid-points), in a w×h box. */
export function smoothPath(p: Points, w: number, h: number): string {
  if (p.length < 2) return '';
  const X = (i: number) => +(p[i] * w).toFixed(1);
  const Y = (i: number) => +(p[i + 1] * h).toFixed(1);
  if (p.length === 2) return `M${X(0)} ${Y(0)} L${X(0) + 0.1} ${Y(0)}`; // a dot
  let d = `M${X(0)} ${Y(0)}`;
  for (let i = 2; i < p.length - 2; i += 2) {
    const mx = +((X(i) + X(i + 2)) / 2).toFixed(1);
    const my = +((Y(i) + Y(i + 2)) / 2).toFixed(1);
    d += ` Q${X(i)} ${Y(i)} ${mx} ${my}`;
  }
  const n = p.length - 2;
  return `${d} L${X(n)} ${Y(n)}`;
}

/** Fit a w×h photo inside a box (like resizeMode="contain"). */
export function fitContain(w: number, h: number, boxW: number, boxH: number) {
  if (!w || !h || !boxW || !boxH) return { width: boxW, height: boxH };
  const s = Math.min(boxW / w, boxH / h);
  return { width: Math.round(w * s), height: Math.round(h * s) };
}

/** Where an edited photo point lands after turning the photo 90° clockwise. */
export const rotatePointCw = (x: number, y: number): [number, number] => [1 - y, x];

export interface NormRect { x: number; y: number; w: number; h: number }
/** Where a photo point lands after cropping to `r` (may fall outside 0..1 — it is then cut off). */
export const cropPoint = (x: number, y: number, r: NormRect): [number, number] => [(x - r.x) / r.w, (y - r.y) / r.h];

/** Keep a crop rectangle inside the photo and at least `min` big on each side. */
export function clampRect(r: NormRect, min = 0.08): NormRect {
  const w = Math.max(min, Math.min(1, r.w));
  const h = Math.max(min, Math.min(1, r.h));
  return { x: Math.max(0, Math.min(1 - w, r.x)), y: Math.max(0, Math.min(1 - h, r.y)), w, h };
}

/** Drag one corner of the crop box by (dx, dy) photo units. */
export function dragCorner(r: NormRect, corner: 'tl' | 'tr' | 'bl' | 'br', dx: number, dy: number, min = 0.08): NormRect {
  let { x, y, w, h } = r;
  const right = x + w;
  const bottom = y + h;
  if (corner === 'tl' || corner === 'bl') x = Math.max(0, Math.min(right - min, x + dx));
  if (corner === 'tl' || corner === 'tr') y = Math.max(0, Math.min(bottom - min, y + dy));
  const nr = corner === 'tr' || corner === 'br' ? Math.max(x + min, Math.min(1, right + dx)) : right;
  const nb = corner === 'bl' || corner === 'br' ? Math.max(y + min, Math.min(1, bottom + dy)) : bottom;
  w = nr - x;
  h = nb - y;
  return { x, y, w, h };
}

/**
 * The biggest centred square crop of a photo `aspect` (= width / height) wide, in photo units —
 * where a profile photo / group icon crop starts.
 */
export function centredSquare(aspect: number): NormRect {
  if (!(aspect > 0)) return { x: 0, y: 0, w: 1, h: 1 };
  if (aspect >= 1) {
    const w = 1 / aspect;
    return { x: (1 - w) / 2, y: 0, w, h: 1 };
  }
  const h = aspect;
  return { x: 0, y: (1 - h) / 2, w: 1, h };
}

/**
 * Drag one corner of a square crop (square on screen, i.e. in the photo's real pixels) by (dx, dy)
 * photo units; the opposite corner stays put and the square stays inside the photo.
 */
export function dragSquareCorner(r: NormRect, corner: 'tl' | 'tr' | 'bl' | 'br', dx: number, dy: number, aspect: number, minPx = 0.15): NormRect {
  // work in "height units": x · aspect, so one unit is the same length across and down
  const sx = corner[1] === 'r' ? 1 : -1;
  const sy = corner[0] === 'b' ? 1 : -1;
  const ax = sx > 0 ? r.x * aspect : (r.x + r.w) * aspect; // anchor (opposite corner), height units
  const ay = sy > 0 ? r.y : r.y + r.h;
  const side = r.h;
  const grow = (sx * dx * aspect + sy * dy) / 2;
  const roomX = sx > 0 ? aspect - ax : ax;
  const roomY = sy > 0 ? 1 - ay : ay;
  const min = Math.min(minPx, roomX, roomY);
  const s = Math.max(min, Math.min(side + grow, roomX, roomY));
  const left = sx > 0 ? ax : ax - s;
  const top = sy > 0 ? ay : ay - s;
  return { x: left / aspect, y: top, w: s / aspect, h: s };
}

/** The crop in the photo's real pixels (what the image manipulator needs). */
export function rectToPixels(r: NormRect, w: number, h: number) {
  const originX = Math.max(0, Math.round(r.x * w));
  const originY = Math.max(0, Math.round(r.y * h));
  return { originX, originY, width: Math.max(1, Math.min(w - originX, Math.round(r.w * w))), height: Math.max(1, Math.min(h - originY, Math.round(r.h * h))) };
}

/** Size of the flattened file: the photo's own size, capped (standard 1600 px / HD 2560 px long side). */
export function exportSize(w: number, h: number, hd: boolean) {
  const cap = hd ? 2560 : 1600;
  const long = Math.max(w, h);
  if (!w || !h) return { width: cap, height: cap };
  const s = long > cap ? cap / long : 1;
  return { width: Math.round(w * s), height: Math.round(h * s) };
}
