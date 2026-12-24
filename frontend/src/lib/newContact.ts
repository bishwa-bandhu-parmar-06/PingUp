/** New contact form rules (pure, unit-tested). Saving happens in Android's own contact screen. */
import { t } from '@/i18n';

/** First / last name rules: at least one name, each ≤ 60 characters, no control characters. */
export function contactNameProblem(first: string, last: string): string {
  const f = first.trim();
  const l = last.trim();
  if (!f && !l) return t('contacts.enterName');
  if (f.length > 60 || l.length > 60) return t('contacts.nameTooLong');
  if (/[\u0000-\u001f\u007f]/.test(f + l)) return t('contacts.nameBadChars');
  return '';
}

/** PingUp usernames (same rule as the server): 3–24 of a-z 0-9 . _, no leading/trailing/double dots. */
export const USERNAME_RE = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{3,24}$/;

/** Optional username field: "@Rahul.K " → "rahul.k"; empty is fine; otherwise a problem to show. */
export function cleanUsername(raw: string): { value: string; problem: string } {
  const value = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!value) return { value: '', problem: '' };
  return USERNAME_RE.test(value) ? { value, problem: '' } : { value, problem: t('contacts.usernameRule') };
}
