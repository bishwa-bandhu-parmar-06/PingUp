import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';

/** Same username rules as the app: 3–24 chars, a–z 0–9 . _, no leading/trailing/double dots. */
export const USERNAME_RE = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{3,24}$/;
export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

export const normalizeUsername = (u: string) => u.trim().replace(/^@/, '').toLowerCase();

/** Names nobody may take (staff / system look-alikes) — anything containing "vaanio" or the old name "pingup" included, so no one can pose
 *  as the app. Compared without dots/underscores, so "ping.up" and "ad_min" are blocked too. */
const RESERVED = new Set([
  'admin', 'administrator', 'root', 'system', 'support', 'help', 'helpdesk', 'official', 'moderator', 'mod', 'staff', 'team',
  'security', 'safety', 'abuse', 'legal', 'privacy', 'billing', 'payments', 'verify', 'verified', 'account', 'accounts',
  'api', 'www', 'mail', 'email', 'info', 'contact', 'noreply', 'null', 'undefined', 'me', 'you', 'everyone', 'all', 'status',
]);
export function isReservedUsername(u: string) {
  const bare = normalizeUsername(u).replace(/[._]/g, '');
  return RESERVED.has(bare) || bare.includes('vaanio') || bare.includes('pingup');
}
/** "98765" or "98.76" reads as a phone number at login, so a new username needs a letter or an underscore. */
export const isNumericUsername = (u: string) => /^[\d.]+$/.test(normalizeUsername(u));
/** Numbers an account may register: Indian mobiles only for now (+91, 10 digits starting 6–9). */
export const isIndianMobile = (e164: string) => /^\+91[6-9]\d{9}$/.test(e164);
export const normalizeEmail = (e: string) => e.trim().toLowerCase();

/** Normalise a mobile number to E.164 (+919876543210). Accepts spaces, dashes, brackets, a leading 0 or 00, and
 *  numbers without a country code (DEFAULT_COUNTRY). Returns undefined when it isn't a valid number. */
export function normalizeMobile(input: string, defaultCountry = 'IN'): string | undefined {
  // drop formatting first so "(+91) 98765-43210", "+91 98765 43210" and "0091…" all parse the same
  const raw = input.trim().replace(/[\s().-]/g, '').replace(/^00/, '+');
  if (!/^\+?\d{6,15}$/.test(raw)) return undefined;
  const phone = parsePhoneNumberFromString(raw, defaultCountry as CountryCode);
  if (!phone || !phone.isValid()) return undefined;
  return phone.number; // E.164
}

export type Identifier = { kind: 'email'; value: string } | { kind: 'mobile'; value: string } | { kind: 'username'; value: string };

/** Login/OTP identifier: "aditya.v", "@aditya.v", "a@b.com" or "+91 98765 43210" / "98765 43210". */
export function classifyIdentifier(input: string, defaultCountry = 'IN'): Identifier | undefined {
  const v = input.trim();
  if (!v || v.length > 254) return undefined;
  if (v.includes('@') && !v.startsWith('@')) {
    const e = normalizeEmail(v);
    return EMAIL_RE.test(e) ? { kind: 'email', value: e } : undefined;
  }
  if (/^[+\d(]/.test(v) && /\d{5,}/.test(v.replace(/\D/g, ''))) {
    const m = normalizeMobile(v, defaultCountry);
    if (m) return { kind: 'mobile', value: m };
  }
  const u = normalizeUsername(v);
  return USERNAME_RE.test(u) ? { kind: 'username', value: u } : undefined; // reserved names stay valid identifiers (they just can't be registered)
}

/** a•••••@gmail.com — for UI hints only, never as an existence oracle. */
export function maskEmail(email: string) {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}${'•'.repeat(Math.max(1, Math.min(6, local.length - 1)))}@${domain}`;
}
