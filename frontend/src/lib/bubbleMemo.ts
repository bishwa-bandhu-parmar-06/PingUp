/** When may a chat bubble skip a redraw? Messages are never changed in place, so the same object means the same
 *  content. */
const sameList = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/** Same props; lists (an album's photos, the picked ids) are compared by their items, as they're rebuilt on every change. */
export function sameBubble(a: object, b: object): boolean {
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    const p = x[k], q = y[k];
    if (Object.is(p, q)) continue;
    if (Array.isArray(p) && Array.isArray(q) && sameList(p, q)) continue;
    return false;
  }
  return true;
}

/** Same for a chat list row; its preview line is worked out again each time, so that is compared by its parts. */
export function sameRow<T extends { preview: object }>(a: T, b: T): boolean {
  return sameBubble(a.preview, b.preview) && sameBubble({ ...a, preview: null }, { ...b, preview: null });
}
