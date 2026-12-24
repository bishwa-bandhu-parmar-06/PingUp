import { firstName, getPerson } from '@/data/people';
import type { CallLog } from '@/data/types';
import { groupCall } from '@/lib/groupCall';
import { t } from '@/i18n';

/** "1:05" / "1:02:03" */
export function fmtCallDuration(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** "Riya, Aman and Neha" — the other people in a group call (never me). */
export function groupCallName(joined: string[], ringing: string[] = []) {
  const me = groupCall.myId;
  const ids = [...new Set([...joined, ...ringing])].filter((id) => id !== me && id !== 'me');
  if (!ids.length) return t('calls.call');
  const names = ids.map((id) => firstName(id));
  return names.length === 1 ? getPerson(ids[0]).name : t('calls.nameList', { names: names.slice(0, -1).join(', '), last: names[names.length - 1] });
}

/** A call log row's title: the person, the group, or "A, B and C" for an ad-hoc group call. */
export function callLogName(c: CallLog) {
  if (c.isGroup && !c.chatId && c.participants?.length) return groupCallName(c.participants);
  return getPerson(c.personId).name;
}

/** WhatsApp groups consecutive calls with the same person / group, same direction, same media into one row with a
 *  count: "Sweety (3)". */
export function groupCallLogs(logs: CallLog[]): (CallLog & { ids: string[] })[] {
  const out: (CallLog & { ids: string[] })[] = [];
  const key = (c: CallLog) => `${c.personId}|${c.direction}|${c.media}|${c.isGroup ? (c.participants ?? []).join(',') : ''}`;
  for (const c of logs) {
    const last = out[out.length - 1];
    const sameDay = last && last.at && c.at ? new Date(last.at).toDateString() === new Date(c.at).toDateString() : !!last;
    if (last && key(last) === key(c) && sameDay) {
      last.count = (last.count ?? 1) + 1;
      last.ids.push(c.id);
    } else out.push({ ...c, count: c.count, ids: [c.id] });
  }
  return out;
}
