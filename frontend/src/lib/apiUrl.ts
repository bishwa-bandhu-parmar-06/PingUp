/** The live PingUp API (Render). Release builds use it unless EXPO_PUBLIC_API_URL names another https server. */
export const LIVE_API_URL = 'https://pingup-l3dl.onrender.com';

const clean = (v: string | undefined) => (v ?? '').trim().replace(/\/+$/, '');

/** The backend on the PC that serves this dev build; `hostUri` is Expo's address for it ("192.168.1.3:8081").
 *  '' for a tunnel address, which only reaches Expo and not the backend. */
export function devApiUrl(hostUri: string | undefined): string {
  const host = clean(hostUri).replace(/^[a-z]+:\/\//i, '').split(/[:/]/)[0];
  return /^(\d{1,3}(\.\d{1,3}){3}|localhost)$/.test(host) ? `http://${host}:4000` : '';
}

/** Which server this build talks to (pure, unit tested). In development an empty value means "the PC running Expo"
 *  and `demo` means the offline demo (''). */
export function pickApiUrl(value: string | undefined, dev: boolean, hostUri?: string): string {
  const url = clean(value);
  if (dev) {
    if (url.toLowerCase() === 'demo') return '';
    return url && url.toLowerCase() !== LIVE_API_URL ? url : devApiUrl(hostUri);
  }
  return /^https:\/\//i.test(url) ? url : LIVE_API_URL;
}
