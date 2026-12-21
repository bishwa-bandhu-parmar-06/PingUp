import { useState } from 'react';

/**
 * One action at a time, decided synchronously. A `busy` *state* flag can't stop a double tap: both taps
 * run before React re-renders, so both see `busy === false` and both hit the server (two sessions, two
 * OTP emails, a used reset token). This lock flips in the same tick.
 */
export interface FlightLock {
  /** Runs `fn` unless another action is still running; a call made meanwhile is dropped (resolves undefined). */
  run<T>(fn: () => Promise<T>): Promise<T | undefined>;
  readonly busy: boolean;
}

export function createFlightLock(): FlightLock {
  let busy = false;
  return {
    async run(fn) {
      if (busy) return undefined;
      busy = true;
      try {
        return await fn();
      } finally {
        busy = false;
      }
    },
    get busy() {
      return busy;
    },
  };
}

/** A FlightLock that lives as long as the component (shared by every action on the screen). */
export function useFlightLock(): FlightLock {
  // created once per component; its busy flag lives in a closure, not React state, so it flips instantly
  const [lock] = useState(createFlightLock);
  return lock;
}
