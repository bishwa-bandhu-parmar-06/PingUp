/** "Remind me about this message": the phone's own scheduled notification, so it fires with PingUp closed. */
import { notificationsLib } from './notificationsLib';
import { channelSpecs, messagePreview } from './notifySettingsCore';
import { notifySettings } from './notifySettings';
import { chatLock } from './chatLock';
import { LOCKED_TITLE } from './chatLockCore';
import { reminderBody } from './messageExtras';
import { reminderHooks, remindersToCancel } from './reminderHooks';
import { withSystemUi } from '@/lib/appLock';
import { api } from '@/services/api';
import { t } from '@/i18n/core';

const PREFIX = 'msg-reminder:';
const SAFE_ID = /^[A-Za-z0-9_:.-]{1,80}$/;
const handled = new Set<string>();

export interface MessageReminder {
  chatId: string; messageId: string; at: number; chatTitle: string; sender: string; kind: string; text?: string; caption?: string;
  /** a disappearing message: no reminder after it's gone */
  expiresAt?: number;
  /** the account it was set in (filled in here) */
  owner?: string;
}

function content(r: MessageReminder, locked: boolean) {
  const body = reminderBody({ kind: r.kind as never, text: r.text, caption: r.caption }, locked, (m) => messagePreview(m.kind, m.text, m.caption));
  return {
    // a locked chat's reminder never shows who or what (like its message notifications)
    title: locked ? LOCKED_TITLE : t('msgScreens.reminderTitle', { name: r.sender, chat: r.chatTitle }).slice(0, 120),
    body,
    // what re-masking needs, never the message text (only the shown body holds that)
    data: { type: 'message_reminder', chatId: r.chatId, messageId: r.messageId, at: r.at, owner: r.owner, masked: locked,
      ...(locked ? {} : { r: JSON.stringify({ chatId: r.chatId, messageId: r.messageId, at: r.at, chatTitle: r.chatTitle, sender: r.sender, kind: r.kind, owner: r.owner }) }) },
  };
}

async function put(r: MessageReminder): Promise<boolean> {
  const N = notificationsLib();
  if (!N) return false;
  const channelId = channelSpecs(notifySettings.get()).find((c) => c.base === 'other')?.id;
  return N.scheduleNotificationAsync({
    identifier: `${PREFIX}${r.chatId}:${r.messageId}`,
    content: content(r, chatLock.isLocked(r.chatId)),
    trigger: { type: N.SchedulableTriggerInputTypes.DATE, date: new Date(r.at), channelId },
  }).then(() => true, () => false);
}

/** One reminder per message: a new time replaces the old one. False when notifications aren't available;
 *  'expires' when the message will have disappeared by then. */
export async function scheduleMessageReminder(r: MessageReminder): Promise<boolean | 'expires'> {
  if (!SAFE_ID.test(r.chatId) || !SAFE_ID.test(r.messageId)) return false;
  if (r.expiresAt && r.at >= r.expiresAt) return 'expires';
  const N = notificationsLib();
  if (!N) return false;
  const perm = await N.getPermissionsAsync().catch(() => null);
  if (!perm?.granted && !(perm?.canAskAgain && (await withSystemUi(() => N.requestPermissionsAsync()).catch(() => null))?.granted)) return false;
  watchLocks();
  const owner = await api.currentUserId().catch(() => undefined);
  return put({ ...r, owner: owner ?? undefined });
}

/** Cancels waiting reminders: every one (sign-out, wipe, account deleted), a chat's (minus `keep`), or some of its messages. */
export async function cancelMessageReminders(chatId?: string, messageIds?: string[], keep?: string[]): Promise<void> {
  const N = notificationsLib();
  if (!N) return;
  if (chatId && messageIds) {
    await Promise.all(messageIds.map((id) => N.cancelScheduledNotificationAsync(`${PREFIX}${chatId}:${id}`).catch(() => {})));
    return;
  }
  const all = await N.getAllScheduledNotificationsAsync().catch(() => []);
  const ids = remindersToCancel(all.map((n) => n.identifier), PREFIX, chatId, keep);
  await Promise.all(ids.map((id) => N.cancelScheduledNotificationAsync(id).catch(() => {})));
}
reminderHooks.bind((chatId, ids, keep) => { void cancelMessageReminders(chatId, ids, keep); });

/** A chat locked after its reminder was set: the waiting reminder is replaced by a masked one. */
async function maskLocked() {
  const N = notificationsLib();
  if (!N) return;
  const all = await N.getAllScheduledNotificationsAsync().catch(() => []);
  for (const n of all) {
    const d = n.content.data as Record<string, unknown> | undefined;
    if (!n.identifier.startsWith(PREFIX) || d?.masked || typeof d?.chatId !== 'string' || !chatLock.isLocked(d.chatId) || typeof d.r !== 'string') continue;
    try {
      await put(JSON.parse(d.r) as MessageReminder);
    } catch {
      // left as it was
    }
  }
}
let watching = false;
function watchLocks() {
  if (watching) return;
  watching = true;
  let last = new Set(chatLock.lockedIds());
  chatLock.subscribe(() => {
    const now = chatLock.lockedIds();
    if ([...now].some((id) => !last.has(id))) void maskLocked();
    last = new Set(now);
  });
}

/** Taps open the chat at that message. Returns the unsubscribe. */
export function onMessageReminderTap(open: (chatId: string, messageId: string) => void): () => void {
  const N = notificationsLib();
  if (!N) return () => {};
  watchLocks();
  void maskLocked();
  const handle = (r: { notification: { date: number; request: { content: { data?: Record<string, unknown> } } } } | null | undefined) => {
    const d = r?.notification.request.content.data;
    if (d?.type !== 'message_reminder' || typeof d.chatId !== 'string' || typeof d.messageId !== 'string' || !SAFE_ID.test(d.chatId) || !SAFE_ID.test(d.messageId)) return;
    // the tap that started the app is reported twice (and again on the next start unless cleared)
    const key = `${d.chatId}:${d.messageId}:${r!.notification.date}`;
    if (handled.has(key)) return;
    handled.add(key);
    // set in another account (or before signing out): never opened
    void api.currentUserId().then((me) => {
      if (!me || (typeof d.owner === 'string' && d.owner !== me)) return;
      open(d.chatId as string, d.messageId as string);
    }, () => {});
  };
  void N.getLastNotificationResponseAsync().then((r) => {
    handle(r);
    if (r?.notification.request.content.data?.type === 'message_reminder') N.clearLastNotificationResponse();
  }, () => {});
  const sub = N.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}
