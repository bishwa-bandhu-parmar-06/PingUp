/**
 * Offline-first: screens always open (from this phone's data); only the action that really needs the
 * server — starting a call, downloading a file, retrying an upload, syncing contacts, looking up a
 * number — checks the connection and says so in one friendly message.
 */
export const OFFLINE_MESSAGE = 'No internet connection. Please connect to the internet and try again.';

let live = false;
let online = true;
let toast: (msg: string) => void = () => {};

/** AppStore keeps this current (live mode + socket connected). */
export function setConnectivity(next: { live: boolean; online: boolean; toast?: (msg: string) => void }) {
  live = next.live;
  online = next.online;
  if (next.toast) toast = next.toast;
}

/** Offline (live mode only — the demo has no server). */
export const isOffline = () => live && !online;

/** For a final network action: true when it can go ahead, otherwise shows the offline message. */
export function requireOnline(): boolean {
  if (!isOffline()) return true;
  toast(OFFLINE_MESSAGE);
  return false;
}
