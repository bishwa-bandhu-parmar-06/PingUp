/** Leaving for Log in when the session ends. Pure (no React Native), so it is unit-tested.
 *  expo-router refuses any action that would remove a guarded screen, so the guards go off first, then we navigate. */
export function createSessionEnd(goLogin: (ended?: string) => void, later: (fn: () => void, ms: number) => void = setTimeout) {
  const listeners = new Set<() => void>();
  let ending = false;
  let run = 0;
  let tries = 0;
  let reason: string | undefined;
  const set = (v: boolean) => {
    if (ending === v) return;
    ending = v;
    listeners.forEach((f) => f());
  };
  const go = (wait: number) => {
    const mine = ++run;
    later(() => { if (run === mine) goLogin(reason); }, wait);
    later(() => {
      if (run !== mine) return;
      set(false);
      reason = undefined;
    }, 2000);
  };
  return {
    subscribe: (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; },
    ending: () => ending,
    start(ended?: string) {
      reason = ended ?? reason;
      set(true);
      tries = 0;
      go(0);
    },
    /** a guard wasn't off yet: go again shortly (its own `repeat` could close Log in) */
    retry() {
      if (tries++ < 20) go(50);
    },
  };
}
