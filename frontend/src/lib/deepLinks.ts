/** Filters every deep link (pingup://…, https://pingup.app/…, Expo Go exp://…/--/…) before Expo Router sees it
 *  (used by app/+native-intent.tsx). */
const MAX_LEN = 512;
const ID = '[A-Za-z0-9_-]{1,64}';
const ALLOWED: RegExp[] = [
  /^\/$/,
  new RegExp(`^/chat/${ID}$`),
  new RegExp(`^/group-info/${ID}$`),
  new RegExp(`^/status/${ID}$`),
  // my-status: a status-reaction notification opens who reacted to my status
  /^\/(chats|updates|calls|settings|starred|privacy|appearance|new-chat|my-status)$/,
  // group invite (QR / pingup://g/<code>): shows the group first, joining needs a tap
  /^\/g\/[A-Za-z0-9]{6,24}$/,
  // call link (pingup://l/<code>): shows who's calling first, joining needs a tap
  /^\/l\/[A-Za-z0-9]{6,24}$/,
];

/** Google Sign-In's redirect back into the app. expo-web-browser reads it itself; the router must not navigate on
 *  it. */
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

/** Auth gate for links (used by app/+native-intent.tsx). Only the splash screen knows whether this phone has a
 *  session, so a link must never jump straight past it. */
let pendingLink: string | null = null;

export function gateRoute(route: string, opts: { initial: boolean; signedIn: boolean }): string {
  if (route === '/' || !opts.signedIn) return '/';
  if (opts.initial) {
    pendingLink = route;
    return '/';
  }
  return route;
}

/** The screen a cold-start link asked for (re-checked against the allow-list), once. */
export function takePendingLink(): string | null {
  const r = pendingLink;
  pendingLink = null;
  if (!r) return null;
  const safe = toSafeRoute(r);
  return safe === '/' || safe === '/chats' ? null : safe;
}
