import { linkCode, SCHEME, WEB_URL } from './webUrl';

/** Profile QR codes: the code holds only `vaanio://u/<username>` (never a phone number or email, and no website).
 *  Scanning one inside Vaanio opens a chat with that person. */
/** same rule as the server: 3–24 of a-z 0-9 . _, no leading / trailing / double dots */
export const USERNAME = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{3,24}$/;

const clean = (u: string) => u.trim().replace(/^@/, '').toLowerCase();

/** What your QR code contains: vaanio://u/<username> */
export function profileCode(username: string): string {
  return `${SCHEME}://u/${clean(username)}`;
}

/** The username inside a scanned Vaanio QR code, or null for any other code. */
export function parseProfileCode(raw: string): string | null {
  const u = clean(linkCode(raw, 'u') ?? '');
  return USERNAME.test(u) ? u : null;
}

/* ---------- group invites: vaanio://g/<code> (QR) and <website>/g/<code> (shared link) → Join group screen ---------- */
const INVITE = /^[A-Za-z0-9]{6,24}$/;

/** the invite link people share or copy */
export const groupInviteUrl = (code: string) => `${WEB_URL}/g/${code}`;

/** the invite code inside a chat's inviteLink */
export function inviteCodeOf(inviteLink: string | undefined): string | null {
  const c = (inviteLink ?? '').split('/').pop() ?? '';
  return INVITE.test(c) ? c : null;
}

export const groupCode = (code: string) => `${SCHEME}://g/${code}`;

/** The invite code inside a scanned group QR, or null. */
export function parseGroupCode(raw: string): string | null {
  const c = linkCode(raw, 'g');
  return c && INVITE.test(c) ? c : null;
}
