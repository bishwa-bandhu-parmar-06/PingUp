/** Two-step verification on this phone: the sign-in waiting for its PIN, and the local PIN reminder. */
import * as SecureStore from 'expo-secure-store';
import { nav } from '@/lib/nav';
import { parseReminder, reminderStart, twoStepFromError, type PendingTwoStep, type ReminderState } from './twoStepCore';

let pending: PendingTwoStep | null = null;
export const getPendingTwoStep = () => pending;
export const clearPendingTwoStep = () => { pending = null; };

/** A sign-in answered two_step_required: open the PIN screen. Returns false for any other error. */
export function openTwoStepIfRequired(e: unknown, extra: Pick<PendingTwoStep, 'newPassword'> = {}): boolean {
  const p = e && typeof e === 'object' ? twoStepFromError(e as { code?: string; details?: Record<string, unknown> }) : null;
  if (!p) return false;
  pending = { ...p, ...extra };
  nav.push('/two-step-verify');
  return true;
}

const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const reminderKey = (owner: string) => `pingup.twostep.${owner.replace(/[^A-Za-z0-9._-]/g, '')}.reminder`;

export async function loadReminder(owner: string): Promise<ReminderState | null> {
  return parseReminder(await SecureStore.getItemAsync(reminderKey(owner), OPTS).catch(() => null));
}
export const saveReminder = (owner: string, s: ReminderState) => SecureStore.setItemAsync(reminderKey(owner), JSON.stringify(s), OPTS).catch(() => {});
/** The PIN was just typed (sign-in, turn on, change): the reminders start over. */
export const restartReminder = (owner: string) => saveReminder(owner, reminderStart(Date.now()));
export const clearReminder = (owner: string) => SecureStore.deleteItemAsync(reminderKey(owner), OPTS).catch(() => {});
