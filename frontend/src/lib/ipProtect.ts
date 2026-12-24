import { useSyncExternalStore } from 'react';
import { getProtectIp, setProtectIpLoading, setProtectIpValue, subscribeProtectIp } from '@/lib/rtc/ipProtectCore';
import { getCatalog } from '@/lib/storage/expo';

/** Settings › Privacy › Calls › Protect IP address in calls (this phone only, default off). */
const KEY = 'calls.protectIp';
setProtectIpLoading(
  Promise.resolve(getCatalog()?.getPref(KEY)).then((v) => { if (v === '1') setProtectIpValue(true); }).catch(() => undefined),
);

export async function setProtectIp(on: boolean) {
  setProtectIpValue(on);
  await getCatalog()?.setPref(KEY, on ? '1' : '').catch(() => undefined);
}
export const useProtectIp = () => useSyncExternalStore(subscribeProtectIp, getProtectIp, getProtectIp);
