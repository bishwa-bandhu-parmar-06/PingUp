/** One queue per account for every key / session change in this JavaScript runtime. The open app and a headless
 *  run each make their own E2ee instance on the same key store; this keeps their ratchet writes from interleaving. */
export interface Serial { run<T>(fn: () => Promise<T>): Promise<T> }

export function createSerial(): Serial {
  let chain: Promise<unknown> = Promise.resolve();
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const run = chain.then(fn, fn);
      chain = run.catch(() => undefined);
      return run;
    },
  };
}

const locks = new Map<string, Serial>();

/** the shared queue for this account (same id → same queue, across every instance) */
export function cryptoLock(owner: string): Serial {
  let l = locks.get(owner);
  if (!l) {
    l = createSerial();
    locks.set(owner, l);
  }
  return l;
}
