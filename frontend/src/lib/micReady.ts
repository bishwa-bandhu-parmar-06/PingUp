const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The microphone was allowed just now: wait until the screen knows (`on`) and the camera had a moment to unmute,
 *  or the first video has no sound. */
export async function micReady(on: () => boolean, maxMs = 2000, settleMs = 150): Promise<void> {
  for (let waited = 0; !on() && waited < maxMs; waited += 30) await pause(30);
  await pause(settleMs);
}
