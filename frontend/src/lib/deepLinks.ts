import { USERNAME } from './profileLink';
import { OLD_SCHEME, SCHEME, WEB_HOST } from './webUrl';

/** Filters every deep link (vaanio://…, the old pingup://…, our website, https://pingup.app/…, Expo Go exp://…/--/…) before Expo Router sees it
 *  (used by app/+native-intent.tsx). */
const MAX_LEN = 512;
const ID = '[A-Za-z0-9_-]{1,64}';
const SCHEDULED_LINK = new RegExp(`^/scheduled/(${ID})$`);
const SCHEDULED_ROUTE = new RegExp(`^/scheduled\\?chatId=${ID}$`);
const ALLOWED: RegExp[] = [
  /^\/$/,
  new RegExp(`^/chat/${ID}$`),
  new RegExp(`^/group-info/${ID}$`),
  new RegExp(`^/status/${ID}$`),
  // my-status: a status-reaction notification opens who reacted to my status
  /^\/(chats|updates|calls|settings|starred|privacy|appearance|new-chat|my-status|message-requests)$/,
  // a scheduled status that failed: the scheduled statuses list
  /^\/status-scheduled$/,
  // home-screen app shortcuts (long-press the icon)
  /^\/(camera|new-call)$/,
  // group invite (QR / vaanio://g/<code>): shows the group first, joining needs a tap
  /^\/g\/[A-Za-z0-9]{6,24}$/,
  // community invite (vaanio://c/<code>): shows the community first, joining needs a tap
  /^\/c\/[A-Za-z0-9]{6,24}$/,
  new RegExp(`^/community/${ID}$`),
  // call link (vaanio://l/<code>): shows who's calling first, joining needs a tap
  /^\/l\/[A-Za-z0-9]{6,24}$/,
];

/** Google Sign-In's redirect back into the app. expo-web-browser reads it itself; the router must not navigate on
 *  it. */
export function isOAuthRedirect(input: string): boolean {
  return /^app\.vaanio\.mobile:\/{1,3}oauthredirect(?:[/?#]|$)/i.test((input ?? '').trim());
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
    if (scheme === SCHEME || scheme === OLD_SCHEME) raw = host ? `/${host}${rest}` : rest; // vaanio://chat/priya or vaanio:///chat/priya
    else if (scheme === 'https' && (host === WEB_HOST || host === 'pingup.app')) raw = rest;
    else if (scheme === 'exp' || scheme === 'exps') raw = rest.includes('/--/') ? rest.slice(rest.indexOf('/--/') + 3) : '/'; // Expo Go dev links
    else return '/';
  } else if (s.startsWith('/')) {
    // the one internal route with a query: what a scheduled link maps to (re-checked on cold start)
    if (SCHEDULED_ROUTE.test(s)) return s;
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
  // a profile link: shows who it is first, messaging them needs a tap
  if (clean.startsWith('/u/')) {
    const username = clean.slice(3).toLowerCase();
    return USERNAME.test(username) ? `/u/${username}` : '/';
  }
  // a scheduled message that failed (vaanio://scheduled/<chatId>): that chat's scheduled list
  const sched = SCHEDULED_LINK.exec(clean);
  if (sched) return `/scheduled?chatId=${sched[1]}`;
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
