/** PingUp's own website: shared links open here, with an "Open in PingUp" button. */
export const WEB_URL = 'https://ping-up-five-psi.vercel.app';
export const WEB_HOST = WEB_URL.slice('https://'.length);

const LINK = new RegExp(`^(?:pingup://|https://${WEB_HOST.replace(/\./g, '\\.')}/|(?:https://)?pingup\\.app/)([gclu])/([A-Za-z0-9._]+)/?$`);

/** The code in a PingUp link of this kind (g = group, c = community, l = call, u = person): our website, pingup:// or the older
 *  pingup.app text. Null for anything else. */
export function linkCode(raw: string, kind: 'g' | 'c' | 'l' | 'u'): string | null {
  if (!raw || raw.length > 200) return null;
  const m = LINK.exec(raw.trim().split(/[?#]/)[0]);
  return m && m[1] === kind ? m[2] : null;
}
