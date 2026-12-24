/** Try again later: 3 s, 6 s, 12 s … up to a minute between tries. */
export function createBackoff(run: () => void, opts: { first?: number; max?: number } = {}) {
  const first = opts.first ?? 3_000;
  const max = opts.max ?? 60_000;
  let delay = first;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    /** plan the next try (one at a time) */
    later() {
      if (timer) return;
      timer = setTimeout(() => { timer = undefined; run(); }, delay);
      delay = Math.min(max, delay * 2);
    },
    /** something worked: the next wait is short again */
    reset() { delay = first; },
    stop() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      delay = first;
    },
  };
}
