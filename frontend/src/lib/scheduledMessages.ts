/** Scheduled messages. The phone encrypts at schedule time and the server keeps only the ciphertext, relaying it at
 *  the chosen time (so it goes out with the phone off). This phone keeps the readable copy to list, edit (= cancel
 *  and schedule again) or send now. Pure parts here; the store is bound in lib/scheduledStore.ts. */
import type { Message } from '@/data/types';
import { t } from '@/i18n/core';
import { clockTime, fmtDate } from '@/i18n/format';

export const SCHEDULE_MIN_MS = 60_000;
export const SCHEDULE_MAX_MS = 30 * 86_400_000;

export type ScheduledState = 'scheduled' | 'sent' | 'failed' | 'cancelled';
export interface ScheduledItem {
  /** the server's id */
  id: string;
  chatId: string;
  sendAt: number;
  /** the message as it will appear (id = the id it goes out with) */
  message: Message;
  /** who it was encrypted for (a group that changed since is encrypted again) */
  recipients: string[];
  state: ScheduledState;
  error?: string;
  createdAt: number;
  /** only on the server (made before a reinstall): no readable copy here, so it can only be cancelled */
  orphan?: true;
}
/** what GET /scheduled-messages answers */
export interface ScheduledDTO { id: string; chatId: string; messageId: string; sendAt: string; state: ScheduledState | 'sending'; error: string | null; releasedAt: string | null }

/** null = fine, otherwise what to tell the user */
export function scheduleTimeProblem(at: number, now: number): string | null {
  if (!Number.isFinite(at)) return t('msgExtras.pickDateTime');
  if (at - now < SCHEDULE_MIN_MS) return t('msgExtras.pickMinuteAhead');
  if (at - now > SCHEDULE_MAX_MS) return t('msgExtras.maxDaysAhead', { days: SCHEDULE_MAX_MS / 86_400_000 });
  return null;
}

/** Quick picks for the time sheet: later today, this evening, tomorrow morning, next week. */
export function quickTimes(now: number): { label: string; at: number }[] {
  const d = new Date(now);
  const at = (days: number, h: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, 0, 0, 0).getTime();
  const out: { label: string; at: number }[] = [{ label: t('msgExtras.inOneHour'), at: now + 3_600_000 }];
  if (at(0, 18) - now > 30 * 60_000) out.push({ label: t('msgExtras.thisEvening'), at: at(0, 18) });
  out.push({ label: t('msgExtras.tomorrowMorning'), at: at(1, 9) });
  const toMonday = ((8 - d.getDay()) % 7) || 7;
  out.push({ label: t('msgExtras.nextMonday'), at: at(toMonday, 9) });
  return out.filter((x) => !scheduleTimeProblem(x.at, now));
}

/** "Today, 6:00 pm" / "Tomorrow, 9:00 am" / "Mon, 3 Feb, 9:00 am" (in the app language) */
export function whenLabel(at: number, now: number): string {
  const d = new Date(at);
  const today = new Date(now);
  const dayDiff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000);
  const time = clockTime(at);
  if (dayDiff === 0) return t('msgExtras.todayAt', { time });
  if (dayDiff === 1) return t('msgExtras.tomorrowAt', { time });
  return t('msgExtras.dateAt', { date: fmtDate(at, { weekday: 'short', day: 'numeric', month: 'short' }), time });
}

/** Line the phone's list up with the server's: what went out, what failed or was cancelled there, and server rows
 *  this phone has no copy of (made before a reinstall). */
export function reconcile(local: readonly ScheduledItem[], server: readonly ScheduledDTO[]) {
  const byId = new Map(server.map((r) => [r.id, r]));
  const sent: { item: ScheduledItem; at: number }[] = [];
  const failed: { item: ScheduledItem; error: string }[] = [];
  const next: ScheduledItem[] = [];
  for (const it of local) {
    const r = byId.get(it.id);
    if (it.state !== 'scheduled') { next.push(it); continue; }
    if (!r) { failed.push({ item: it, error: 'unknown' }); next.push({ ...it, state: 'failed', error: 'unknown' }); continue; }
    if (r.state === 'sent') sent.push({ item: it, at: Date.parse(r.releasedAt ?? r.sendAt) || it.sendAt });
    else if (r.state === 'failed' || r.state === 'cancelled') {
      failed.push({ item: it, error: r.error ?? r.state });
      next.push({ ...it, state: r.state, error: r.error ?? undefined });
    } else next.push(it.sendAt !== Date.parse(r.sendAt) && Number.isFinite(Date.parse(r.sendAt)) ? { ...it, sendAt: Date.parse(r.sendAt) } : it);
  }
  const mine = new Set(local.map((i) => i.id));
  const unknown = server.filter((r) => !mine.has(r.id) && (r.state === 'scheduled' || r.state === 'sending'));
  /** finished rows the server can forget now */
  const finished = server.filter((r) => r.state === 'sent' || r.state === 'failed' || r.state === 'cancelled').map((r) => r.id);
  return { sent, failed, next: next.filter((i) => !sent.some((s) => s.item.id === i.id)), unknown, finished };
}

/** The list after a sync. `cur` is the list now: rows added, changed or cancelled while the server answered keep that
 *  change. `joined`: went out and is in its chat now (one that couldn't be put there stays for the next sync). */
export function mergeSynced(cur: readonly ScheduledItem[], before: readonly ScheduledItem[], r: Pick<ReturnType<typeof reconcile>, 'next' | 'unknown'>, joined: ReadonlySet<string>, now: number): ScheduledItem[] {
  const old = new Map(before.map((x) => [x.id, x]));
  const next = new Map(r.next.map((x) => [x.id, x]));
  const here = new Set(cur.map((x) => x.id));
  return [
    ...cur.filter((x) => !joined.has(x.id)).map((x) => (old.get(x.id) === x ? next.get(x.id) ?? x : x)),
    ...orphanItems(r.unknown, now).filter((x) => !here.has(x.id)),
  ];
}

/** What a DELETE answered: cancelled (or already gone), already sent (it joins the chat), being sent, or an error.
 *  Older servers answer {cancelled:false} for a finished row: unless it says failed / cancelled, it went out. */
export type CancelOutcome = { kind: 'cancelled' } | { kind: 'sent'; at?: number } | { kind: 'error'; error: unknown };
export function cancelOutcome(r: { ok: true; data: unknown } | { ok: false; error: unknown }, localState?: ScheduledState): CancelOutcome {
  if (!r.ok) {
    const e = r.error as { code?: string; details?: { at?: unknown; releasedAt?: unknown } } | null;
    // going out right now counts as sent: it can't be stopped, and an edited copy must never follow it
    if (e?.code === 'already_sent' || e?.code === 'already_sending') {
      const at = Date.parse(String(e.details?.at ?? e.details?.releasedAt ?? ''));
      return { kind: 'sent', at: Number.isFinite(at) ? at : undefined };
    }
    return e?.code === 'not_found' ? { kind: 'cancelled' } : { kind: 'error', error: r.error };
  }
  const d = r.data as { cancelled?: boolean; state?: string; releasedAt?: string } | null;
  if (d && d.cancelled === false && d.state !== 'failed' && d.state !== 'cancelled' && localState === 'scheduled') {
    const at = Date.parse(d.releasedAt ?? '');
    return { kind: 'sent', at: Number.isFinite(at) ? at : undefined };
  }
  return { kind: 'cancelled' };
}

/** Server rows this phone has no copy of, as list items ("Scheduled message", its time and chat). */
export function orphanItems(unknown: readonly ScheduledDTO[], now: number): ScheduledItem[] {
  return unknown.filter((r) => Number.isFinite(Date.parse(r.sendAt))).map((r) => ({
    id: r.id, chatId: r.chatId, sendAt: Date.parse(r.sendAt), recipients: [], state: 'scheduled', createdAt: now, orphan: true,
    message: { id: r.messageId, chatId: r.chatId, senderId: 'me', kind: 'text', createdAt: Date.parse(r.sendAt) },
  }));
}

/** A group's members changed since it was encrypted: encrypt it again (new members get it, removed ones don't). */
export function membersChanged(item: Pick<ScheduledItem, 'recipients'>, members: readonly string[]): boolean {
  const now = new Set(members.filter((m) => m !== 'me'));
  const then = new Set(item.recipients);
  return now.size !== then.size || [...now].some((m) => !then.has(m));
}

export const failureText = (error?: string) => {
  switch (error) {
    case 'chat_deleted': return t('msgExtras.failChatDeleted');
    case 'not_a_participant': return t('msgExtras.failNotMember');
    case 'user_unavailable': return t('msgExtras.failUnavailable');
    case 'admins_only': return t('msgExtras.failAdminsOnly');
    case 'unknown': return t('msgExtras.failUnknown');
    default: return t('msgExtras.notSent');
  }
};

/** Keep only well-formed items (the saved list is read back on start). */
export function parseScheduled(raw: unknown): ScheduledItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is ScheduledItem => !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.chatId === 'string'
    && typeof x.sendAt === 'number' && !!x.message && typeof x.message.id === 'string' && Array.isArray(x.recipients)
    && ['scheduled', 'sent', 'failed', 'cancelled'].includes(x.state)).slice(0, 500);
}
