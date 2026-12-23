/** New contact form rules (pure, unit-tested). Saving happens in Android's own contact screen. */

/** First / last name rules: at least one name, each ≤ 60 characters, no control characters. */
export function contactNameProblem(first: string, last: string): string {
  const f = first.trim();
  const l = last.trim();
  if (!f && !l) return 'Enter a name';
  if (f.length > 60 || l.length > 60) return 'Name is too long';
  if (/[\u0000-\u001f\u007f]/.test(f + l)) return 'Name has characters that can’t be saved';
  return '';
}

/** PingUp usernames (same rule as the server): 3–24 of a-z 0-9 . _, no leading/trailing/double dots. */
export const USERNAME_RE = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{3,24}$/;

/** Optional username field: "@Rahul.K " → "rahul.k"; empty is fine; otherwise a problem to show. */
export function cleanUsername(raw: string): { value: string; problem: string } {
  const value = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!value) return { value: '', problem: '' };
  return USERNAME_RE.test(value) ? { value, problem: '' } : { value, problem: '3–24 letters, numbers, dots or underscores' };
}
