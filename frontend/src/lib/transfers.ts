/**
 * Uploads / downloads that are running right now (pure, observable — unit tested). A bubble shows a
 * loader only while its transfer is registered here, so a loader can never outlive the work: every
 * transfer ends (done, failed, cancelled or timed out) by calling `end`.
 */
export interface Transfer {
  /** 0…1 when known (uploads), undefined → indeterminate arc */
  progress?: number;
  /** stops the transfer (the caller then marks the message failed / not downloaded) */
  cancel?: () => void;
}

const running = new Map<string, Transfer>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => { version++; listeners.forEach((f) => f()); };

export const transfers = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  version: () => version,
  get: (id: string): Transfer | undefined => running.get(id),
  start(id: string, t: Transfer = {}) {
    running.set(id, t);
    changed();
  },
  progress(id: string, p: number) {
    const t = running.get(id);
    if (!t) return;
    const v = Math.max(0, Math.min(1, p));
    // repaint at most every 2% (no render storm on fast networks)
    if (t.progress !== undefined && Math.abs(v - t.progress) < 0.02 && v < 1) return;
    running.set(id, { ...t, progress: v });
    changed();
  },
  end(id: string) {
    if (running.delete(id)) changed();
  },
  /** ✕ on a bubble */
  cancel(id: string) {
    running.get(id)?.cancel?.();
  },
  clear() {
    running.clear();
    changed();
  },
};

/** Rejects with `timeout` if `p` takes longer than `ms` (the work itself can't always be stopped). */
export function withTimeout<T>(p: Promise<T>, ms: number, code = 'timeout'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(code)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
