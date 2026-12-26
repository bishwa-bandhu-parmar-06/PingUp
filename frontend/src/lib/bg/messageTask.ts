/** Headless task 'PingUpMessages' (MessageTaskService, started by a message push or a notification reply): decrypts
 *  what waits on the relay, saves and ACKs it, and turns the "New message" notification into the real text; or sends
 *  a reply typed into a notification. Text never leaves the phone except end-to-end encrypted. */
import type { ChatId, Message } from '@/data/types';
import { getPerson, isPlaceholderName, savedNameOf } from '@/data/people';
import { deviceSecureDeps, getMessageDb } from '@/lib/e2ee/device';
import { isMessageRequest } from '@/lib/messageRequests';
import { nativeNotify } from '@/lib/nativeNotify';
import { notifySettings } from '@/lib/notifySettings';
import { getCatalog, log } from '@/lib/storage/expo';
import { withTimeout } from '@/lib/transfers';
import { sanitizeMessage } from '@/lib/validation';
import { api } from '@/services/api';
import { createBackgroundSync, queuedTexts } from './backgroundSync';
import { bgNames, NAMES_PREF, parseNameMap, type NameMap } from './namesCore';
import { backgroundNotice, mayMarkRead, noticeId, replyBlock, replyIdOk } from './noticeCore';
import { replyResultOf } from './replyDraftsCore';
import { bgRuntime, type MessageRuntime } from './runtime';

export interface MessageTaskData { mode?: string; chatId?: string; text?: string; replyId?: string }

/** native gives the task 20 s; what isn't done by then waits for the next push or the app */
const BUDGET_MS = 14_000;
const REPLY_WAIT_MS = 8_000;

/** names as the app shows them (phonebook), saved by the open app; read at the start of each run */
let names: NameMap | null = null;
async function loadNames() {
  const [owner, json] = await Promise.all([api.currentUserId().catch(() => undefined), getCatalog().getPref(NAMES_PREF).catch(() => null)]);
  names = parseNameMap(json, owner ?? undefined);
}

function runtime(): MessageRuntime {
  const have = bgRuntime.current();
  if (have) return have;
  const r = createBackgroundSync({
    api, secure: deviceSecureDeps(api), db: getMessageDb(), log,
    pendingStore: { load: (id) => getCatalog().getPref(`pendingOps:${id}`), save: (id, json) => getCatalog().setPref(`pendingOps:${id}`, json) },
    onIncoming: (e, s) => {
      const chat = s.chats.find((c) => c.id === e.chatId);
      if (!chat) return;
      const known = getPerson(e.from);
      // a group member this run hasn't loaded: native keeps the push's name
      const group = chat.type === 'group';
      const shown = bgNames(names, e.chatId, e.from, group, {
        title: chat.title, sender: group ? (savedNameOf(e.from) ?? (isPlaceholderName(known.name) ? '' : known.name)) : chat.title,
      });
      const ns = notifySettings.get();
      const n = backgroundNotice({
        kind: e.kind, chat: { ...chat, title: shown.title }, message: e.message, emoji: e.emoji, mention: e.mention, sender: shown.sender,
        locked: nativeNotify.isChatLocked(e.chatId), request: isMessageRequest(chat, (u) => !!savedNameOf(u)),
        reactionsOn: chat.type === 'group' ? ns.groups.reactions : ns.messages.reactions, now: Date.now(),
      });
      // a reaction keeps its push's line (same id): replaced quietly, one sound
      if (n) nativeNotify.showChat(e.chatId, e.kind, n.group, n.title, n.sender, n.text, noticeId(e));
    },
  });
  bgRuntime.setBackground(r);
  return bgRuntime.current() ?? r;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** queued texts go out; the open app sends its own */
async function sendQueued(rt: MessageRuntime) {
  if (rt.app) return;
  const list = queuedTexts(rt.getState());
  for (const m of list) rt.live.send(m);
  for (let i = 0; i < 20 && list.some((m) => statusOf(rt, m.chatId, m.id) === 'pending'); i++) await sleep(250);
}

function statusOf(rt: MessageRuntime, chatId: ChatId, id: string): 'sent' | 'failed' | 'pending' | 'gone' {
  const m = rt.getState().messages[chatId]?.find((x) => x.id === id);
  if (!m) return 'gone';
  if (m.failed) return 'failed';
  return m.status === 'pending' ? 'pending' : 'sent';
}

async function sync() {
  await loadNames();
  const rt = runtime();
  if (rt.app) rt.live.wake();
  if (!(await rt.live.syncInBackground())) return;
  await sendQueued(rt);
  await rt.flush();
}

async function reply(d: MessageTaskData) {
  const chatId = d.chatId ?? '';
  const text = sanitizeMessage(d.text ?? '');
  const id = replyIdOk(d.replyId) ? d.replyId : `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const done = (result: 'sent' | 'queued' | 'failed') => nativeNotify.replyResult(chatId, id, result);
  const rt = runtime();
  if (!(await rt.live.syncInBackground(false))) return done('failed');
  const s = rt.getState();
  const chat = s.chats.find((c) => c.id === chatId);
  const why = replyBlock(chat, text, {
    locked: nativeNotify.isChatLocked(chatId), request: isMessageRequest(chat, (u) => !!savedNameOf(u)), blocked: s.blocked,
  });
  if (why) {
    log.event('notify_reply_refused', { why });
    return done('failed');
  }
  // a redelivered task: the message is already queued (same id, so the server keeps one)
  const queued = s.messages[chatId]?.find((m) => m.id === id);
  const m: Message = queued ?? { id, clientId: id, chatId, senderId: 'me', kind: 'text', text, createdAt: Date.now(), status: 'pending', local: true };
  if (!queued) rt.dispatch({ type: 'ADD_MESSAGE', message: m });
  rt.live.send(m);
  // replying reads the chat, like WhatsApp (receipts only once my setting is known)
  if (mayMarkRead(rt)) rt.live.markRead(chatId);
  rt.dispatch({ type: 'MARK_READ', chatId });
  let st = statusOf(rt, chatId, id);
  for (let waited = 0; st === 'pending' && waited < REPLY_WAIT_MS; waited += 250) {
    await sleep(250);
    st = statusOf(rt, chatId, id);
  }
  // saved first: a queued reply goes out from the database (next push or when Vaanio opens), never from a draft
  await rt.flush();
  done(replyResultOf(st));
  await sync().catch(() => {});
}

/** "Mark as read" on a notification: the chat is read here, and the senders hear it if read receipts are on. */
async function read(d: MessageTaskData) {
  const chatId = d.chatId ?? '';
  const rt = runtime();
  if (!chatId || !(await rt.live.syncInBackground(false))) return;
  if (!rt.getState().chats.some((c) => c.id === chatId)) return;
  if (mayMarkRead(rt)) rt.live.markRead(chatId);
  rt.dispatch({ type: 'MARK_READ', chatId });
  // the receipts go through the queued controls; give them a moment, then save
  await sleep(1_500);
  await rt.flush();
}

let running: Promise<void> | null = null;
let again = false;

/** The task body. Never throws; gives up quietly when the time is up (the notification keeps its plain text). */
export async function runMessageTask(data: MessageTaskData | null | undefined): Promise<void> {
  const d = data ?? {};
  // JavaScript ran (even if the network didn't): native counts runs without this as failed starts
  const guard = (p: () => Promise<unknown>) => withTimeout(p(), BUDGET_MS).then(() => undefined, (e: unknown) => {
    log.warn('bg_message_task_failed', { errorCode: (e as Error)?.message });
  }).finally(() => nativeNotify.bgTaskDone());
  if (d.mode === 'reply') return guard(() => reply(d));
  if (d.mode === 'read') return guard(() => read(d));
  // pushes that come during a run: one more pass picks up what they brought
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    let passes = 0;
    do {
      again = false;
      await guard(sync);
    } while (again && ++passes < 3);
  })().finally(() => { running = null; });
  return running;
}
