/** App-wide font size (Settings › Chat settings › Font size). Pure so it can be tested: the text components flatten
 *  their style and pass it through `scaleFont`. */
export interface FontMetrics { fontSize?: number; lineHeight?: number }

const round = (n: number) => Math.round(n * 10) / 10;

/** A bigger `fontSize` on a type style keeps that style's small line height, which cuts letters off on Android and
 *  overlaps wrapped lines. Returns a line height that fits, or the given one when it already does. */
export function fitLineHeight(fontSize: number | undefined, lineHeight: number | undefined): number | undefined {
  if (!fontSize || !lineHeight || lineHeight >= fontSize * 1.2) return lineHeight;
  return Math.ceil(fontSize * 1.25);
}

/** Multiplies fontSize and lineHeight by `k`; everything else in the style is kept as is. */
export function scaleFont<T extends FontMetrics>(style: T, k: number): T;
export function scaleFont<T extends FontMetrics>(style: T | null | undefined, k: number): T | null | undefined;
export function scaleFont<T extends FontMetrics>(style: T | null | undefined, k: number): T | null | undefined {
  if (!style || k === 1 || !Number.isFinite(k) || k <= 0) return style;
  const out = { ...style };
  if (typeof style.fontSize === 'number') out.fontSize = round(style.fontSize * k);
  if (typeof style.lineHeight === 'number') out.lineHeight = round(style.lineHeight * k);
  return out;
}
