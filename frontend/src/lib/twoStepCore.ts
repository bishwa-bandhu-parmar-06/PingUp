/** Two-step verification PIN: pure rules (no React Native imports), shared by the screens and tests. */
import { t } from '@/i18n/core';

export const TWO_STEP_PIN_LENGTH = 6;

/** Same digit six times, or a straight run: the server refuses these too. */
export const weakTwoStepPin = (pin: string) => /^(\d)\1{5}$/.test(pin) || '01234567890'.includes(pin) || '09876543210'.includes(pin);

/** Why a new PIN (typed twice) can't be used; null = fine. */
export function newPinProblem(pin: string, again: string): string | null {
  if (!/^\d{6}$/.test(pin)) return t('accountExtras.pinSixDigits');
  if (weakTwoStepPin(pin)) return t('accountExtras.pinWeak');
  if (pin !== again) return t('accountExtras.pinsDontMatch');
  return null;
}

/** What a sign-in's 403 two_step_required carried (null = some other error). */
/** newPassword: a password reset waiting on the PIN (kept in memory only, sent again with the PIN) */
export interface PendingTwoStep { challengeToken: string; recoveryEmail: string | null; resetAvailableAt: string | null; newPassword?: string }
export function twoStepFromError(e: { status?: number; code?: string; details?: Record<string, unknown> }): PendingTwoStep | null {
  if (e.code !== 'two_step_required' || typeof e.details?.challengeToken !== 'string') return null;
  return {
    challengeToken: e.details.challengeToken,
    recoveryEmail: typeof e.details.recoveryEmail === 'string' ? e.details.recoveryEmail : null,
    resetAvailableAt: typeof e.details.resetAvailableAt === 'string' ? e.details.resetAvailableAt : null,
  };
}

/* ---------------- periodic "enter your PIN" reminder (kept on this phone) ---------------- */
const DAY = 86_400_000;
/** first after 3 days, then 1 week, 2 weeks, then every month */
export const REMINDER_STEPS_MS = [3 * DAY, 7 * DAY, 14 * DAY, 30 * DAY] as const;
/** "Not now" asks again a day later, without moving to the next step */
export const REMINDER_SNOOZE_MS = DAY;

export interface ReminderState { step: number; dueAt: number }

/** Two-step was just turned on, or the PIN was just typed at sign-in / changed. */
export const reminderStart = (now: number): ReminderState => ({ step: 0, dueAt: now + REMINDER_STEPS_MS[0] });
/** The reminder was answered with the right PIN. */
export function reminderPassed(s: ReminderState, now: number): ReminderState {
  const step = Math.min(s.step + 1, REMINDER_STEPS_MS.length - 1);
  return { step, dueAt: now + REMINDER_STEPS_MS[step] };
}
export const reminderSnoozed = (s: ReminderState, now: number): ReminderState => ({ step: s.step, dueAt: now + REMINDER_SNOOZE_MS });
export const reminderDue = (s: ReminderState | null, now: number) => !!s && now >= s.dueAt;

export function parseReminder(raw: string | null | undefined): ReminderState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ReminderState>;
    if (typeof v.step !== 'number' || typeof v.dueAt !== 'number' || !Number.isFinite(v.dueAt)) return null;
    return { step: Math.max(0, Math.min(REMINDER_STEPS_MS.length - 1, Math.floor(v.step))), dueAt: v.dueAt };
  } catch {
    return null;
  }
}

/** "in 6 days" / "in 3 hours" for the Forgot PIN wait. */
export function waitLeft(untilIso: string, now: number): string {
  const ms = Date.parse(untilIso) - now;
  if (!(ms > 0)) return t('accountExtras.waitNow');
  const days = Math.floor(ms / DAY);
  if (days >= 1) return t('accountExtras.waitDays', { count: days });
  const hours = Math.max(1, Math.ceil(ms / 3_600_000));
  return t('accountExtras.waitHours', { count: hours });
}
