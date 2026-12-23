/** User-facing auth messages (pure, unit-tested). None of them says whether an account exists. */

/** Wrong password, unknown account and Google-only account (no password yet) all get this. */
export const LOGIN_MISMATCH_MESSAGE =
  'Invalid credentials. Signed up with Google? Use Continue with Google or the Email OTP tab.';

/** Single-device login: this phone was signed out because the account signed in on another one. */
export const SIGNED_IN_ELSEWHERE_MESSAGE = 'You were logged out because your account was signed in on another device.';

/** Login screen notice for why the last session ended (null = say nothing). */
export function sessionEndedNotice(reason: string | undefined | null): string | null {
  if (reason === 'signed_in_elsewhere') return SIGNED_IN_ELSEWHERE_MESSAGE;
  if (reason === 'account_deleted') return 'Your PingUp account was deleted, and its data was removed from this phone.';
  if (reason === 'refresh_expired') return 'Your session expired. Log in again to continue.';
  if (reason === 'password_changed') return 'Your password was changed, so you were logged out. Log in with the new password.';
  if (reason === 'session_revoked' || reason === 'refresh_reused' || reason === 'invalid_refresh' || reason === 'invalid_refresh_token') return 'You’ve been logged out on this device. Log in again to continue.';
  return null;
}

/** What the login field sends: an email or @username as typed, a mobile number as E.164 when it can be normalised. */
export function normalizeIdentifier(raw: string, toE164: (s: string) => string | undefined): string {
  const v = raw.trim();
  if (!v || v.includes('@')) return v;
  if (/^\(?\+?[\d\s().-]{6,}$/.test(v)) return toE164(v) ?? v;
  return v;
}

/** 429 from /auth/login: the per-account lockout (says how long) or the per-IP limit. */
export function loginLockedMessage(e: { code?: string; details?: Record<string, unknown> }): string {
  const secs = Number(e.details?.retryAfterSeconds);
  if (e.code === 'too_many_attempts' && Number.isFinite(secs) && secs > 0) {
    const mins = Math.max(1, Math.ceil(secs / 60));
    return `Too many failed attempts. Try again in ${mins} ${mins === 1 ? 'minute' : 'minutes'}, log in with an email code, or reset your password.`;
  }
  return 'Too many attempts — wait a few minutes and try again.';
}

/** After "Continue with Google" linked an account whose email had never been confirmed. */
export const GOOGLE_PASSWORD_REMOVED_MESSAGE =
  'Google linked. For your security, the old password on this account was removed — set a new one in Settings › Account › Sign-in methods.';
