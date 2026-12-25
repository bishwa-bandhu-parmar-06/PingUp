/** Offline-first: screens always open; only actions that need the server check the connection and say so. */
import { t, translate } from '@/i18n/core';

/** English, for code that compares; show offlineMessage() to people. */
export const OFFLINE_MESSAGE = translate('onboarding.noInternet', undefined, 'en');
export const offlineMessage = () => t('onboarding.noInternet');

let live = false;
let online = true;
let toast: (msg: string) => void = () => {};
const backOnline = new Set<() => void>();
/** Runs each time the connection comes back. */
export const onBackOnline = (fn: () => void) => { backOnline.add(fn); return () => { backOnline.delete(fn); }; };

/** AppStore keeps this current (live mode + socket connected). */
export function setConnectivity(next: { live: boolean; online: boolean; toast?: (msg: string) => void }) {
  const back = next.live && next.online && !(live && online);
  live = next.live;
  online = next.online;
  if (next.toast) toast = next.toast;
  if (back) backOnline.forEach((f) => f());
}

/** Offline (live mode only — the demo has no server). */
export const isOffline = () => live && !online;

/** For a final network action: true when it can go ahead, otherwise shows the offline message. */
export function requireOnline(): boolean {
  if (!isOffline()) return true;
  toast(offlineMessage());
  return false;
}
