import { reminderPlan, type CallEvent } from './callLinks';
import { notificationsLib } from './notificationsLib';
import { channelSpecs } from './notifySettingsCore';
import { notifySettings } from './notifySettings';
import { t } from '@/i18n';

/** how far ahead reminders are handed to the phone (it fires them even if PingUp is closed) */
const HORIZON_MS = 7 * 24 * 60 * 60_000;
const PREFIX = 'call-event:';

/** ids handed to the phone last time (cancelled before re-planning) */
let scheduled: string[] = [];

/** One change at a time: a cancel during a slow schedule must not miss the reminders still being added. */
let queue: Promise<void> = Promise.resolve();
const inTurn = (work: () => Promise<void>) => (queue = queue.then(work, work));

/** Scheduled-call reminders use the phone's own alarm notifications, so they fire with PingUp closed and offline. */
export const scheduleCallEventAlarms = (events: CallEvent[], now = Date.now()) => inTurn(() => schedule(events, now));
export const cancelCallEventAlarms = () => inTurn(cancel);

async function schedule(events: CallEvent[], now: number) {
  await cancel();
  const N = notificationsLib();
  if (!N) return;
  const channelId = channelSpecs(notifySettings.get()).find((c) => c.base === 'other')?.id;
  const ids: string[] = [];
  for (const p of reminderPlan(events, now, HORIZON_MS)) {
    const id = `${PREFIX}${p.ev.id}:${p.inMs}`;
    const ok = await N.scheduleNotificationAsync({
      identifier: id,
      content: { title: p.ev.title || t('events.scheduledCall'), body: p.body, data: { type: 'call_event', eventId: p.ev.id, url: `pingup://event/${p.ev.id}`, startsAt: Date.parse(p.ev.startsAt) } },
      trigger: { type: N.SchedulableTriggerInputTypes.DATE, date: new Date(now + p.inMs), channelId },
    }).then(() => true, () => false);
    if (ok) ids.push(id);
  }
  scheduled = ids;
}

async function cancel() {
  const N = notificationsLib();
  let ids = scheduled;
  scheduled = [];
  if (!N) return;
  // after a restart the list above is empty: find ours among the phone's scheduled notifications
  const all = await N.getAllScheduledNotificationsAsync().catch(() => []);
  ids = [...new Set([...ids, ...all.map((n) => n.identifier).filter((id) => id.startsWith(PREFIX))])];
  await Promise.all(ids.map((id) => N.cancelScheduledNotificationAsync(id).catch(() => {})));
}

/** Taps on a scheduled-call reminder open that event (the app may have been started by the tap, so the last
 *  response is checked too). Returns the unsubscribe. */
export function onCallEventAlarmTap(open: (eventId: string) => void): () => void {
  const N = notificationsLib();
  if (!N) return () => {};
  const handle = (r: { notification: { request: { content: { data?: Record<string, unknown> } } } } | null | undefined) => {
    const d = r?.notification.request.content.data;
    if (d?.type === 'call_event' && typeof d.eventId === 'string' && /^[\w-]{1,64}$/.test(d.eventId)) open(d.eventId);
  };
  void N.getLastNotificationResponseAsync().then(handle, () => {});
  const sub = N.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}
