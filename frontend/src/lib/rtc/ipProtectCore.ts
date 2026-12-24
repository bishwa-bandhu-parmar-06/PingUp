/** "Protect IP address in calls" as the call code sees it; ipProtect.ts loads and saves it on the phone. */
let value = false;
let ready: Promise<unknown> = Promise.resolve();
const subs = new Set<() => void>();

export function setProtectIpValue(v: boolean) {
  value = v;
  for (const s of subs) s();
}
export const getProtectIp = () => value;
/** the saved choice, once loaded (a call never starts on the default by mistake) */
export async function protectIpNow() {
  await ready.catch(() => undefined);
  return value;
}
export function setProtectIpLoading(p: Promise<unknown>) { ready = p; }
export function subscribeProtectIp(l: () => void) { subs.add(l); return () => void subs.delete(l); }
