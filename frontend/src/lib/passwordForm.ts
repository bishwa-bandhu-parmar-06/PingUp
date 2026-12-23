import { validatePassword } from './validation';

/** What's stopping this password from being saved, in words for the person typing it — or null when it's ready. */
export function passwordFormProblem({ needsCurrent, current, next, again }: { needsCurrent: boolean; current: string; next: string; again: string }): string | null {
  if (needsCurrent && !current) return 'Enter your current password';
  if (!next) return 'Enter a new password';
  const v = validatePassword(next);
  if (!v.ok) return `New password: ${v.reason}`;
  if (needsCurrent && next === current) return 'Choose a password different from your current one';
  if (!again) return 'Enter the new password again to confirm it';
  if (next !== again) return 'The two passwords don’t match';
  return null;
}
