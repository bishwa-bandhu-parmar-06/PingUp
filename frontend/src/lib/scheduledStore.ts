/** Scheduled messages on this phone: the readable copies, and the server calls that keep them in step. */
import { t } from '@/i18n/core';
import { getMessageDb } from '@/lib/e2ee/device';
import { storageSupported } from '@/lib/storage/expo';
import { api, isApiConfigured } from '@/services/api';
import type { Message } from '@/data/types';
import { createLocalStore, useLocalStore } from './localExtras';
import { scheduleHooks } from './scheduleHooks';
import { cancelOutcome, membersChanged, mergeSynced, parseScheduled, reconcile, scheduleTimeProblem, type ScheduledDTO, type ScheduledItem } from './scheduledMessages';

export const scheduledStore = createLocalStore<ScheduledItem[]>('scheduled', parseScheduled, [], () => (storageSupported ? getMessageDb() : null));
export const useScheduled = () => useLocalStore(scheduledStore);

export type { ScheduleBridge } from './scheduleHooks';
export const bindScheduleBridge = scheduleHooks.bind;
export const schedulingAvailable = () => !!scheduleHooks.bridge() && isApiConfigured;

/** whose list is open now (rows are per account) */
const listOwner = () => (storageSupported ? getMessageDb().owner : undefined);

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** Schedule `draft` (a message as the composer made it) for `sendAt`. Throws an Error with a message to show. */
export async function scheduleMessage(draft: Message, sendAt: number): Promise<ScheduledItem> {
  const problem = scheduleTimeProblem(sendAt, Date.now());
  if (problem) throw new Error(problem);
  const bridge = scheduleHooks.bridge();
  if (!bridge) throw new Error(t('msgExtras.needsConnection'));
  await scheduledStore.loaded();
  const owner = listOwner();
  const m: Message = { ...draft, id: draft.id || newId(), senderId: 'me', status: undefined, server: undefined };
  const r = await bridge.encrypt(m, sendAt);
  const item: ScheduledItem = {
    id: r.id, chatId: m.chatId, sendAt, recipients: r.recipients, state: 'scheduled', createdAt: Date.now(),
    message: { ...m, createdAt: sendAt, media: r.media ?? m.media, expiresAt: r.expiresAt, prepare: undefined },
  };
  // signed in as someone else meanwhile: it never goes into their list
  if (listOwner() === owner) await scheduledStore.set((list) => [...list.filter((x) => x.id !== item.id), item]);
  return item;
}

/** Thrown when the message went out before the cancel / edit reached the server: it now shows in the chat as sent. */
export class ScheduledAlreadySent extends Error {
  readonly code = 'already_sent';
  constructor() { super(t('msgExtras.alreadySent')); }
}

/** Cancel on the server (a message already going out can't be). A row that already went out joins the chat as sent
 *  and throws ScheduledAlreadySent. */
export async function cancelScheduled(id: string): Promise<void> {
  const r = await api.request(`/scheduled-messages/${id}`, { method: 'DELETE' }).then((data) => ({ ok: true as const, data }), (error: unknown) => ({ ok: false as const, error }));
  const local = (await scheduledStore.loaded()).find((x) => x.id === id);
  const o = cancelOutcome(r, local?.state);
  if (o.kind === 'error') throw o.error;
  if (o.kind === 'sent') {
    await keepAsSent(id, o.at ?? NaN);
    throw new ScheduledAlreadySent();
  }
  await scheduledStore.set((list) => list.filter((x) => x.id !== id));
}

async function keepAsSent(id: string, at: number) {
  const it = (await scheduledStore.loaded()).find((x) => x.id === id);
  await markScheduledSent(id, Number.isFinite(at) ? at : (it?.sendAt ?? Date.now()));
}

/** Edit = cancel, then schedule the changed copy (with a new id, so receivers never see two versions). */
export async function editScheduled(id: string, change: { text?: string; caption?: string; sendAt: number }): Promise<ScheduledItem> {
  const cur = (await scheduledStore.loaded()).find((x) => x.id === id);
  if (!cur || cur.orphan) throw new Error(t('msgExtras.scheduledGone'));
  const problem = scheduleTimeProblem(change.sendAt, Date.now());
  if (problem) throw new Error(problem);
  const m = cur.message;
  // the new copy first (media uploaded again: cancelling deletes the old upload), then the old one goes
  const media = m.media?.localUri ? { ...m.media, url: undefined, key: undefined, enc: undefined } : m.media;
  const text = change.text ?? m.text;
  // changed text: the old link card no longer matches it
  const linkPreview = text !== m.text ? undefined : m.linkPreview;
  const next = await scheduleMessage({ ...m, id: newId(), clientId: undefined, media, text, caption: 'caption' in change ? change.caption : m.caption, linkPreview }, change.sendAt);
  try {
    await cancelScheduled(id);
  } catch (e) {
    // the old one went out (or the cancel failed): the edited copy must never go out as well
    for (let k = 0; k < 3; k++) {
      if (await cancelScheduled(next.id).then(() => true, (err: unknown) => err instanceof ScheduledAlreadySent)) break;
    }
    throw e;
  }
  return next;
}

/** Send now: the waiting copy is cancelled and the message goes out as a normal one, so it carries the time it
 *  really leaves (the encrypted copy has the scheduled time sealed in). Older builds ask the server to release it. */
export async function sendScheduledNow(id: string): Promise<void> {
  const bridge = scheduleHooks.bridge();
  const it = (await scheduledStore.loaded()).find((x) => x.id === id);
  if (bridge?.deliver && it && !it.orphan) {
    try {
      await cancelScheduled(id);
    } catch (e) {
      if (e instanceof ScheduledAlreadySent) return; // it's out (or going) already
      throw e;
    }
    const m = it.message;
    const at = Date.now();
    // its upload went with the cancel: sent again from the phone's copy
    const media = m.media?.localUri ? { ...m.media, url: undefined, key: undefined, enc: undefined } : m.media;
    bridge.deliver({ ...m, media, createdAt: at, status: 'pending', local: true, server: undefined, expiresAt: undefined });
    return;
  }
  try {
    await api.request(`/scheduled-messages/${id}/send-now`, { method: 'POST', body: {} });
  } catch (e) {
    if ((e as { code?: string }).code === 'already_sending') return;
    throw e;
  }
}

/** The server relayed it: it joins the chat as one of my sent messages. */
export async function markScheduledSent(id: string, at: number) {
  const list = await scheduledStore.loaded();
  const it = list.find((x) => x.id === id);
  if (!it) return;
  // a server-only row has no readable copy to show in the chat
  const owner = listOwner();
  // it couldn't be put in the chat: it stays here, and the next sync tries again
  if (!it.orphan && (await scheduleHooks.bridge()?.sent(it.message, at).then(() => true, () => false)) === false) return;
  if (listOwner() !== owner) return;
  await scheduledStore.set((cur) => cur.filter((x) => x.id !== id));
}
export async function markScheduledFailed(id: string, error?: string) {
  await scheduledStore.set((cur) => cur.map((x) => (x.id === id ? { ...x, state: error === 'chat_deleted' || error === 'not_a_participant' || error === 'user_unavailable' ? 'cancelled' : 'failed', error: error ?? 'failed' } : x)));
}

/** A chat I deleted / left: its scheduled copies go (the server cancels its side). */
export const dropScheduledForChat = (chatId: string) => void scheduledStore.set((cur) => cur.filter((x) => x.chatId !== chatId));

let syncing: { owner: string | undefined; run: Promise<void> } | null = null;
/** On connect: what went out while I was away, what the server cancelled, and groups that changed since. Only once the
 *  signed-in account's database is open (live.ts); it stops when someone else signs in meanwhile. */
export function syncScheduled(): Promise<void> {
  const bridge = scheduleHooks.bridge();
  if (!isApiConfigured || !bridge) return Promise.resolve();
  const owner = listOwner();
  if (syncing && syncing.owner === owner) return syncing.run;
  const switched = () => listOwner() !== owner;
  const mine = { owner, run: Promise.resolve() };
  syncing = mine;
  mine.run = (async () => {
    try {
      const local = await scheduledStore.loaded();
      const { scheduled } = await api.request<{ scheduled: ScheduledDTO[] }>('/scheduled-messages');
      if (switched()) return;
      const r = reconcile(local, scheduled);
      const joined = new Set<string>();
      for (const s of r.sent) {
        if (s.item.orphan || await bridge.sent(s.item.message, s.at).then(() => true, () => false)) joined.add(s.item.id);
        if (switched()) return;
      }
      // rows from before a reinstall are listed too, so they can still be cancelled
      await scheduledStore.set((cur) => mergeSynced(cur, local, r, joined, Date.now()));
      // members came or went: encrypt it again for the group as it is now
      for (const it of r.next) {
        if (switched()) return;
        const chat = bridge.chat(it.chatId);
        if (it.state !== 'scheduled' || it.orphan || chat?.type !== 'group' || !membersChanged(it, chat.memberIds) || it.sendAt - Date.now() < 90_000) continue;
        await editScheduled(it.id, { sendAt: it.sendAt }).catch(() => undefined);
      }
    } catch {
      /* offline: next connect */
    } finally {
      if (syncing === mine) syncing = null;
    }
  })();
  return mine.run;
}

scheduleHooks.setStore({ sync: syncScheduled, sent: markScheduledSent, failed: markScheduledFailed, dropChat: dropScheduledForChat });
