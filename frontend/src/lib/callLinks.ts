/* ---------------- call links: pingup://l/<code> ---------------- */
const CODE = /^[A-Za-z0-9]{6,24}$/;
export const callLinkUrl = (code: string) => `pingup://l/${code}`;
/** The code inside a shared / scanned call link, or null. */
export function parseCallLink(raw: string): string | null {
  if (!raw || raw.length > 100) return null;
  const m = /^pingup:\/\/l\/([A-Za-z0-9]+)$/.exec(raw.trim());
  return m && CODE.test(m[1]) ? m[1] : null;
}
export const isCallCode = (c: string | undefined): c is string => !!c && CODE.test(c);

export function callInviteText(media: 'voice' | 'video', code: string, title?: string) {
  return `${title ? `${title}\n` : ''}Join my PingUp ${media} call:\n${callLinkUrl(code)}`;
}

/* ---------------- scheduled calls / events ---------------- */
export type Reminder = 15 | 30 | 60 | 1440 | null;
export const REMINDERS: { value: Reminder; label: string }[] = [
  { value: 15, label: '15 minutes before' },
  { value: 30, label: '30 minutes before' },
  { value: 60, label: '1 hour before' },
  { value: 1440, label: '1 day before' },
  { value: null, label: 'Never' },
];
export const reminderLabel = (r: Reminder) => REMINDERS.find((x) => x.value === r)?.label ?? 'Never';

/** Built-in cover pictures (drawn, not photos): `preset:<key>` */
export const COVERS = [
  { key: 'party', emoji: '🎉', colors: ['#7C3AED', '#EC4899'] },
  { key: 'newyear', emoji: '🎆', colors: ['#0F172A', '#6366F1'] },
  { key: 'love', emoji: '💌', colors: ['#FDE68A', '#F472B6'] },
  { key: 'birthday', emoji: '🎂', colors: ['#F59E0B', '#EF4444'] },
  { key: 'work', emoji: '💼', colors: ['#0EA5E9', '#22D3EE'] },
  { key: 'study', emoji: '📚', colors: ['#10B981', '#84CC16'] },
  { key: 'music', emoji: '🎤', colors: ['#111827', '#A855F7'] },
  { key: 'family', emoji: '🏡', colors: ['#F97316', '#FACC15'] },
] as const;
export const coverPreset = (cover: string | null | undefined) => (cover?.startsWith('preset:') ? COVERS.find((c) => `preset:${c.key}` === cover) ?? null : null);

export interface CallEvent {
  id: string;
  title: string;
  description: string | null;
  cover: string | null;
  startsAt: string;
  endsAt: string;
  media: 'voice' | 'video';
  requireApproval: boolean;
  linkCode: string;
  reminderMinutes: Reminder;
  cancelled: boolean;
  host: { id: string; name: string } | null;
  isHost: boolean;
  going: boolean | null;
  guests: { user: { id: string; name: string }; going: boolean | null }[];
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Sun, 20 Dec" */
export const dayLabel = (d: Date) => `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
/** "12:30 pm" */
export function timeLabel(d: Date) {
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
/** The next half hour from now (WhatsApp's default start). */
export function nextHalfHour(now: number) {
  const d = new Date(now);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60);
  return d;
}
/** "Today, 12:30 pm – 1:00 pm" / "Sun, 20 Dec, 12:30 pm" */
export function eventWhen(startsAt: string, endsAt: string, now: number) {
  const s = new Date(startsAt);
  const e = new Date(endsAt);
  const today = new Date(now);
  const tomorrow = new Date(now + 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const day = same(s, today) ? 'Today' : same(s, tomorrow) ? 'Tomorrow' : dayLabel(s);
  return `${day}, ${timeLabel(s)} – ${same(s, e) ? '' : `${dayLabel(e)}, `}${timeLabel(e)}`;
}
/** guests can join from 15 minutes before the start until it ends */
export const canJoinEvent = (ev: Pick<CallEvent, 'startsAt' | 'endsAt' | 'cancelled'>, now: number) =>
  !ev.cancelled && now >= Date.parse(ev.startsAt) - 15 * 60_000 && now < Date.parse(ev.endsAt);

/** In-app reminders due in the next 30 minutes (+ a minute): the reminder itself, and "starting now". */
export function reminderPlan(events: CallEvent[], now: number, horizonMs = 31 * 60_000) {
  const out: { ev: CallEvent; inMs: number; body: string }[] = [];
  for (const ev of events) {
    if (ev.cancelled || ev.going === false) continue;
    const start = Date.parse(ev.startsAt);
    const kind = ev.media === 'video' ? 'Video' : 'Voice';
    if (ev.reminderMinutes) {
      const at = start - ev.reminderMinutes * 60_000;
      if (at > now && at - now <= horizonMs) out.push({ ev, inMs: at - now, body: `${kind} call in ${reminderLabel(ev.reminderMinutes).replace(' before', '')}` });
    }
    // guests are always told when it starts
    if (start > now && start - now <= horizonMs) out.push({ ev, inMs: start - now, body: `${kind} call starting now · tap to join` });
  }
  return out;
}
