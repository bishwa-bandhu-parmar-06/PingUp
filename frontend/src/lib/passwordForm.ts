import { t } from '@/i18n/core';
import { validatePassword } from './validation';

/** What's stopping this password from being saved, in words for the person typing it — or null when it's ready. */
export function passwordFormProblem({ needsCurrent, current, next, again }: { needsCurrent: boolean; current: string; next: string; again: string }): string | null {
  if (needsCurrent && !current) return t('auth.enterCurrentPassword');
  if (!next) return t('auth.enterNewPassword');
  const v = validatePassword(next);
  if (!v.ok) return t('auth.newPasswordProblem', { reason: v.reason });
  if (needsCurrent && next === current) return t('auth.chooseDifferentPassword');
  if (!again) return t('auth.enterPasswordAgain');
  if (next !== again) return t('auth.twoPasswordsDontMatch');
  return null;
}
