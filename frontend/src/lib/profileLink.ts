/**
 * Profile QR codes: the code holds only `pingup://u/<username>` (never a phone number or email, and
 * no website). Scanning one inside PingUp opens a chat with that person.
 */
/** same rule as the server: 3–24 of a-z 0-9 . _, no leading / trailing / double dots */
const USERNAME = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{3,24}$/;

const clean = (u: string) => u.trim().replace(/^@/, '').toLowerCase();

export const isUsername = (u: string) => USERNAME.test(clean(u));

/** What your QR code contains: pingup://u/<username> */
export function profileCode(username: string): string {
  return `pingup://u/${clean(username)}`;
}

/** The username inside a scanned PingUp QR code, or null for any other code. */
export function parseProfileCode(raw: string): string | null {
  if (!raw || raw.length > 100) return null;
  const m = /^pingup:\/\/u\/([A-Za-z0-9._]+)$/.exec(raw.trim());
  if (!m) return null;
  const u = clean(m[1]);
  return USERNAME.test(u) ? u : null;
}

/* ---------- group invites: pingup://g/<code> (QR / shared link → Join group screen) ---------- */
const INVITE = /^[A-Za-z0-9]{6,24}$/;

/** the invite code inside a chat's inviteLink ("pingup.app/g/<code>") */
export function inviteCodeOf(inviteLink: string | undefined): string | null {
  const c = (inviteLink ?? '').split('/').pop() ?? '';
  return INVITE.test(c) ? c : null;
}

export const groupCode = (code: string) => `pingup://g/${code}`;

/** The invite code inside a scanned group QR, or null. */
export function parseGroupCode(raw: string): string | null {
  if (!raw || raw.length > 100) return null;
  const m = /^pingup:\/\/g\/([A-Za-z0-9]+)$/.exec(raw.trim());
  return m && INVITE.test(m[1]) ? m[1] : null;
}
