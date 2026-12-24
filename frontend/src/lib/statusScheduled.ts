/** My scheduled statuses: kept by the server until their time (it then posts them to the audience of that moment).
 *  This is the phone's view of that list, plus mentions still to be sent once one goes up. */
import { useSyncExternalStore } from 'react';
import { api } from '@/services/api';
import { clientMapPut, clientMapTake, parseClientMap, toScheduled, type ScheduledStatus, type ScheduledStatusDTO } from '@/lib/statusSchedule';
import { statusArchive } from '@/lib/statusArchiveStore';
import { getCatalog } from '@/lib/storage/expo';

export type { ScheduledStatus, ScheduledStatusDTO } from '@/lib/statusSchedule';

let list: ScheduledStatus[] = [];
const subs = new Set<() => void>();
const set = (next: ScheduledStatus[]) => {
  list = [...next].sort((a, b) => a.publishAt - b.publishAt);
  subs.forEach((s) => s());
};
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };

export const scheduledStatuses = {
  get: () => list,
  /** sign-out: the next account starts empty */
  reset: () => set([]),
  async refresh(): Promise<void> {
    const r = await api.request<{ scheduled: ScheduledStatusDTO[] }>('/statuses/scheduled');
    set(r.scheduled.map(toScheduled));
  },
  added(d: ScheduledStatusDTO) {
    set([...list.filter((s) => s.id !== d.id), toScheduled(d)]);
  },
  /** throws the server's reason (e.g. too soon) */
  async reschedule(id: string, at: number): Promise<void> {
    const d = await api.request<ScheduledStatusDTO>(`/statuses/scheduled/${id}`, { method: 'PATCH', body: { publishAt: new Date(at).toISOString() } });
    const s = toScheduled(d);
    set(list.map((x) => (x.id === id ? s : x)));
    if (s.clientId) await statusArchive.setAt(s.clientId, s.publishAt);
  },
  async cancel(id: string): Promise<void> {
    const was = list.find((x) => x.id === id);
    await api.request(`/statuses/scheduled/${id}`, { method: 'DELETE' }).catch((e: { status?: number }) => { if (e?.status !== 404) throw e; });
    set(list.filter((x) => x.id !== id));
    if (was?.clientId) await statusArchive.remove(was.clientId);
  },
  /** it went up (or was dropped): out of the list */
  gone(id: string): ScheduledStatus | undefined {
    const was = list.find((x) => x.id === id);
    if (was) set(list.filter((x) => x.id !== id));
    return was;
  },
};

export function useScheduledStatuses(): ScheduledStatus[] {
  return useSyncExternalStore(subscribe, scheduledStatuses.get);
}

/** Mentions in a scheduled status are told in our chat by this phone once it's up (clientIds waiting). */
const MENTIONS_KEY = 'status.mentionsPending';
async function readPending(): Promise<string[]> {
  try {
    const v = JSON.parse((await getCatalog().getPref(MENTIONS_KEY)) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export async function addPendingMentions(clientId: string): Promise<void> {
  const now = await readPending();
  if (!now.includes(clientId)) await getCatalog().setPref(MENTIONS_KEY, JSON.stringify([...now, clientId].slice(-50)));
}
/** Which of these posts still owe their mention messages (each is handed out once). */
export async function takePendingMentions(clientIds: (string | undefined)[]): Promise<string[]> {
  const now = await readPending();
  if (!now.length) return [];
  const due = now.filter((id) => clientIds.includes(id));
  if (due.length) await getCatalog().setPref(MENTIONS_KEY, JSON.stringify(now.filter((id) => !due.includes(id))));
  return due;
}

/** Archive id of each scheduled post (see clientMapPut). */
const CLIENTS_KEY = 'status.scheduledClients';
export async function rememberScheduledClient(id: string, clientId: string): Promise<void> {
  const m = parseClientMap(await getCatalog().getPref(CLIENTS_KEY).catch(() => undefined));
  await getCatalog().setPref(CLIENTS_KEY, JSON.stringify(clientMapPut(m, id, clientId)));
}
/** Its archive id, forgotten afterwards (it went up or failed). */
export async function takeScheduledClient(id: string): Promise<string | undefined> {
  const m = parseClientMap(await getCatalog().getPref(CLIENTS_KEY).catch(() => undefined));
  const { clientId, rest } = clientMapTake(m, id);
  if (clientId) await getCatalog().setPref(CLIENTS_KEY, JSON.stringify(rest));
  return clientId;
}
