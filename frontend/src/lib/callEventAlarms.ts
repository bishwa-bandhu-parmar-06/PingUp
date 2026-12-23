import { reminderPlan, type CallEvent } from './callLinks';
import { notificationsLib } from './notificationsLib';
import { channelSpecs } from './notifySettingsCore';
import { notifySettings } from './notifySettings';

/** how far ahead reminders are handed to the phone (it fires them even if PingUp is closed) */
const HORIZON_MS = 7 * 24 * 60 * 60_000;
const PREFIX = 'call-event:';

/** ids handed to the phone last time (cancelled before re-planning) */
let scheduled: string[] = [];

/** Scheduled-call reminders use the phone's own alarm notifications, so they fire with PingUp closed and offline. */
export async function scheduleCallEventAlarms(events: CallEvent[], now = Date.now()) {
  await cancelCallEventAlarms();
  const N = notificationsLib();
  if (!N) return;
  const channelId = channelSpecs(notifySettings.get()).find((c) => c.base === 'other')?.id;
  const ids: string[] = [];
  for (const p of reminderPlan(events, now, HORIZON_MS)) {
    const id = `${PREFIX}${p.ev.id}:${p.inMs}`;
    const ok = await N.scheduleNotificationAsync({
      identifier: id,
      content: { title: p.ev.title || 'Scheduled call', body: p.body, data: { type: 'call_event', eventId: p.ev.id, url: `pingup://event/${p.ev.id}` } },
      trigger: { type: N.SchedulableTriggerInputTypes.DATE, date: new Date(now + p.inMs), channelId },
    }).then(() => true, () => false);
    if (ok) ids.push(id);
  }
  scheduled = ids;
}

export async function cancelCallEventAlarms() {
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
