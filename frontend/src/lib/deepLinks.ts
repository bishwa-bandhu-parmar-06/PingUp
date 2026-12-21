/**
 * Filters every deep link (pingup://…, https://pingup.app/…, Expo Go exp://…/--/…) before
 * Expo Router sees it (used by app/+native-intent.tsx).
 *
 * Only an allow-list of routes may be opened from outside the app, and ids must be simple
 * tokens. Anything else (unknown paths, call/lock/profile screens, encoded tricks such as
 * %2e%2e, very long URLs) lands on the splash screen. Query strings are dropped: no screen
 * takes params from outside the app, so a link can't pre-fill or auto-trigger anything.
 * (Parsed by hand — the Hermes URL polyfill doesn't implement every getter.)
 */
const MAX_LEN = 512;
const ID = '[A-Za-z0-9_-]{1,64}';
const ALLOWED: RegExp[] = [
  /^\/$/,
  new RegExp(`^/chat/${ID}$`),
  new RegExp(`^/group-info/${ID}$`),
  new RegExp(`^/status/${ID}$`),
  /^\/(chats|updates|calls|settings|starred|privacy|appearance|new-chat)$/,
  // group invite (QR / pingup://g/<code>): shows the group first, joining needs a tap
  /^\/g\/[A-Za-z0-9]{6,24}$/,
  // call link (pingup://l/<code>): shows who's calling first, joining needs a tap
  /^\/l\/[A-Za-z0-9]{6,24}$/,
];

/**
 * Google Sign-In's redirect back into the app (`app.pingup.mobile:/oauthredirect?code=…`, the
 * redirect expo-auth-session's Google provider uses in native builds). expo-web-browser reads it
 * from its own Linking listener; the router must not navigate on it.
 */
export function isOAuthRedirect(input: string): boolean {
  return /^app\.pingup\.mobile:\/{1,3}oauthredirect(?:[/?#]|$)/i.test((input ?? '').trim());
}

export function toSafeRoute(input: string): string {
  if (!input || input.length > MAX_LEN) return '/';
  const s = input.trim();
  let raw: string;
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i.exec(s);
  if (m) {
    const scheme = m[1].toLowerCase();
    const host = m[2].toLowerCase();
    const rest = m[3] ?? '';
    if (scheme === 'pingup') raw = host ? `/${host}${rest}` : rest; // pingup://chat/priya or pingup:///chat/priya
    else if (scheme === 'https' && host === 'pingup.app') raw = rest;
    else if (scheme === 'exp' || scheme === 'exps') raw = rest.includes('/--/') ? rest.slice(rest.indexOf('/--/') + 3) : '/'; // Expo Go dev links
    else return '/';
  } else if (s.startsWith('/')) {
    raw = s.split(/[?#]/)[0];
  } else {
    return '/';
  }
  let clean: string;
  try {
    clean = decodeURIComponent(raw);
  } catch {
    return '/';
  }
  clean = clean.replace(/\/+$/, '') || '/';
  return ALLOWED.some((re) => re.test(clean)) ? clean : '/';
}
