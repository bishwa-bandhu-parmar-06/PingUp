import { stripIndianPrefix } from './phone';

/**
 * Client-side input limits & sanitisation.
 *
 * These protect the UI (no 50k-char bubbles, no invisible control characters, no
 * malformed usernames). They are NOT a security boundary — the backend must apply
 * the same limits again, because a modified client can skip all of this.
 */
export const LIMITS = {
  username: { min: 3, max: 24 },
  email: { max: 254 },
  password: { min: 8, max: 128 },
  displayName: { min: 1, max: 40 },
  about: { max: 139 },
  message: { max: 4096 },
  caption: { max: 1024 },
  groupName: { min: 1, max: 50 },
  groupDescription: { max: 512 },
  search: { max: 80 },
  statusReply: { max: 700 },
} as const;

// C0/C1 control chars except \t and \n, plus bidi overrides (used to spoof text direction)
// and zero-width chars that make "identical-looking" names.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\u200B\u200C\uFEFF]/g; // keep U+200D (ZWJ): 👨‍💻 / 👨‍👩‍👧 emoji need it

/** Strips control/bidi/zero-width characters, normalises Unicode and trims. */
export function sanitizeText(input: string, max: number, { multiline = false }: { multiline?: boolean } = {}): string {
  let s = String(input ?? '').normalize('NFC').replace(CONTROL, '');
  s = multiline ? s.replace(/\r\n?/g, '\n').replace(/\n{4,}/g, '\n\n\n') : s.replace(/[\r\n\t]+/g, ' ');
  s = s.trim();
  // cut by code points so emoji aren't split in half
  const cps = Array.from(s);
  return cps.length > max ? cps.slice(0, max).join('').trimEnd() : s;
}

export const sanitizeMessage = (t: string) => sanitizeText(t, LIMITS.message.max, { multiline: true });
export const sanitizeName = (t: string) => sanitizeText(t, LIMITS.displayName.max);
export const sanitizeGroupName = (t: string) => sanitizeText(t, LIMITS.groupName.max);
export const sanitizeAbout = (t: string) => sanitizeText(t, LIMITS.about.max);

export type Check = { ok: true } | { ok: false; reason: string };
const ok: Check = { ok: true };
const fail = (reason: string): Check => ({ ok: false, reason });

const USERNAME = /^[a-z0-9](?:[a-z0-9._]*[a-z0-9])?$/;
export function validateUsername(raw: string): Check {
  const u = raw.trim().toLowerCase();
  if (u.length < LIMITS.username.min) return fail(`At least ${LIMITS.username.min} characters`);
  if (u.length > LIMITS.username.max) return fail(`At most ${LIMITS.username.max} characters`);
  if (!USERNAME.test(u)) return fail('Use a–z, 0–9, dots and underscores; start and end with a letter or number');
  if (/[._]{2}/.test(u)) return fail('No consecutive dots or underscores');
  if (isReservedUsername(u)) return fail('That username isn’t available');
  return ok;
}

/** Same list as the server: staff / system names, and anything containing "pingup". */
const RESERVED_USERNAMES = new Set([
  'admin', 'administrator', 'root', 'system', 'support', 'help', 'helpdesk', 'official', 'moderator', 'mod', 'staff', 'team',
  'security', 'safety', 'abuse', 'legal', 'privacy', 'billing', 'payments', 'verify', 'verified', 'account', 'accounts',
  'api', 'www', 'mail', 'email', 'info', 'contact', 'noreply', 'null', 'undefined', 'me', 'you', 'everyone', 'all', 'status',
]);
export function isReservedUsername(u: string) {
  const bare = u.trim().replace(/^@/, '').toLowerCase().replace(/[._]/g, '');
  return RESERVED_USERNAMES.has(bare) || bare.includes('pingup');
}

// Pragmatic email check (the server sends a verification link anyway).
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
export function validateEmail(raw: string): Check {
  const e = raw.trim();
  if (!e) return fail('Enter your email');
  if (e.length > LIMITS.email.max || !EMAIL.test(e)) return fail('Enter a valid email address');
  return ok;
}

/** 0 (too short) … 4 (strong). */
export function passwordStrength(pw: string): number {
  if (pw.length < LIMITS.password.min) return 0;
  let s = 1;
  if (pw.length >= 12) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
  return Math.min(s, 4);
}
export function validatePassword(pw: string): Check {
  if (pw.length < LIMITS.password.min) return fail(`At least ${LIMITS.password.min} characters`);
  if (pw.length > LIMITS.password.max) return fail(`At most ${LIMITS.password.max} characters`);
  if (passwordStrength(pw) < 2) return fail('Mix upper & lower case, numbers or symbols');
  return ok;
}

export const isValidPin = (pin: string) => /^\d{4}$/.test(pin);

/** Route params come from deep links too — accept only simple ids. */
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function safeId(param: string | string[] | undefined): string | undefined {
  const v = Array.isArray(param) ? param[0] : param;
  return v && SAFE_ID.test(v) ? v : undefined;
}

/**
 * Mobile number as typed: optional +country code, 8–15 digits, spaces/dashes/brackets allowed.
 * The server normalises it to E.164 (numbers without a country code default to +91 / DEFAULT_COUNTRY).
 * Used to find & chat with contacts — PingUp never sends SMS codes.
 */
/** Account mobile numbers are Indian only for now (the +91 is fixed): the 10 digits, or any way of writing them. */
export function validateMobile(raw: string): Check {
  const d = stripIndianPrefix(raw);
  if (d.length > 10) return fail('Enter a valid Indian mobile number');
  if (!d) return fail('Enter your mobile number');
  if (d.length < 10) return fail('Enter all 10 digits');
  if (!/^[6-9]\d{9}$/.test(d)) return fail('Enter a valid Indian mobile number');
  return ok;
}

/** Login identifier: username, email or mobile number. */
export function identifierKind(raw: string): 'email' | 'mobile' | 'username' | null {
  const v = raw.trim();
  if (!v) return null;
  if (v.includes('@') && !v.startsWith('@')) return validateEmail(v).ok ? 'email' : null;
  if (/^\(?\+?[\d\s().-]{8,}$/.test(v)) return validateMobile(v).ok ? 'mobile' : null;
  return validateUsername(v.replace(/^@/, '')).ok ? 'username' : null;
}

export const isOtpCode = (code: string) => /^\d{6}$/.test(code);
