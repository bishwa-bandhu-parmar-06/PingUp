/** User-facing auth messages (pure, unit-tested). None of them says whether an account exists. */
import { t, translate } from '@/i18n/core';

/** Wrong password, unknown account and Google-only account (no password yet) all get this. */
export const LOGIN_MISMATCH_MESSAGE = translate('auth.loginMismatch', undefined, 'en');
/** The same, in the app language. */
export const loginMismatchMessage = () => t('auth.loginMismatch');

/** Single-device login: this phone was signed out because the account signed in on another one. */
export const SIGNED_IN_ELSEWHERE_MESSAGE = translate('auth.signedInElsewhere', undefined, 'en');

/** Login screen notice for why the last session ended (null = say nothing). */
export function sessionEndedNotice(reason: string | undefined | null): string | null {
  if (reason === 'signed_in_elsewhere') return t('auth.signedInElsewhere');
  if (reason === 'account_deleted') return t('auth.accountDeleted');
  if (reason === 'refresh_expired') return t('auth.sessionExpired');
  if (reason === 'password_changed') return t('auth.passwordChangedOut');
  if (reason === 'session_revoked' || reason === 'refresh_reused' || reason === 'invalid_refresh' || reason === 'invalid_refresh_token') return t('auth.sessionRevoked');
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
    return t('auth.tooManyFailed', { count: mins });
  }
  return t('auth.tooManyAttempts');
}
