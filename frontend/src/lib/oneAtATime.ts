/** Voice notes in the chat: starting one pauses the one that was playing. */
export function createOneAtATime<P extends { pause(): void }>() {
  let current: P | null = null;
  return {
    started(p: P) {
      const before = current;
      current = p;
      if (!before || before === p) return;
      // its bubble may be gone already (a released player throws)
      try { before.pause(); } catch { /* nothing left to pause */ }
    },
    gone(p: P) { if (current === p) current = null; },
  };
}
