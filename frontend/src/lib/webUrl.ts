/** Vaanio's own website: shared links open here, with an "Open in Vaanio" button. */
export const WEB_URL = 'https://ping-up-five-psi.vercel.app';
export const WEB_HOST = WEB_URL.slice('https://'.length);

/** Vaanio's own links. pingup:// is the old name: still opened, never created. */
export const SCHEME = 'vaanio';
export const OLD_SCHEME = 'pingup';

const LINK = new RegExp(`^(?:(?:${SCHEME}|${OLD_SCHEME})://|https://${WEB_HOST.replace(/\./g, '\\.')}/|(?:https://)?pingup\\.app/)([gclu])/([A-Za-z0-9._]+)/?$`);

/** The code in a Vaanio link of this kind (g = group, c = community, l = call, u = person): our website, vaanio://, pingup:// or the older
 *  pingup.app text. Null for anything else. */
export function linkCode(raw: string, kind: 'g' | 'c' | 'l' | 'u'): string | null {
  if (!raw || raw.length > 200) return null;
  const m = LINK.exec(raw.trim().split(/[?#]/)[0]);
  return m && m[1] === kind ? m[2] : null;
}
