/** Group slow mode on this phone: when I last sent in each group (drives the composer countdown). */
import { useEffect, useState } from 'react';
import { slowModeWait } from './messageExtras';

const lastSent = new Map<string, number>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export const slowMode = {
  sent(chatId: string, at = Date.now()) {
    lastSent.set(chatId, at);
    changed();
  },
  /** the server said "wait N more seconds": line the countdown up with it */
  refused(chatId: string, seconds: number, retryAfter: number, now = Date.now()) {
    lastSent.set(chatId, now - Math.max(0, seconds - retryAfter) * 1000);
    changed();
  },
  lastSent: (chatId: string) => lastSent.get(chatId),
  clear() {
    lastSent.clear();
    changed();
  },
};

/** Seconds left before I may send again in this group (0 = now), ticking every second. */
export function useSlowModeWait(chatId: string, seconds: number | undefined, exempt: boolean): number {
  const calc = () => (exempt ? 0 : slowModeWait(seconds, lastSent.get(chatId), Date.now()));
  const [wait, setWait] = useState(calc);
  useEffect(() => {
    const update = () => setWait(exempt ? 0 : slowModeWait(seconds, lastSent.get(chatId), Date.now()));
    update();
    if (!seconds || exempt) return;
    listeners.add(update);
    const t = setInterval(update, 1000);
    return () => { listeners.delete(update); clearInterval(t); };
  }, [chatId, seconds, exempt]);
  return wait;
}
