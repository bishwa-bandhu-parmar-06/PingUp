/** Edit history, "Keep in chat", message reminders and group slow mode: the rules, pure and unit-tested. */
import type { Message, UserId } from '@/data/types';
import { t } from '@/i18n/core';
import { linkInText } from './linkPreview';

/** A notice's text in the app language now (saved notices may hold older, English text). */
export function noticeText(m: Pick<Message, 'notice' | 'noticeFor' | 'text'>, nameOf: (id: UserId) => string): string | undefined {
  if (m.notice === 'security_code_changed' && m.noticeFor) return t('msgExtras.securityCodeChanged', { name: nameOf(m.noticeFor) });
  if (m.notice === 'calls_deleted') return t('calls.logDeleted');
  // built when shown, so it uses the saved contact name (old copies stored the profile name)
  if (m.notice === 'undecryptable' && m.noticeFor) return t('store.waitingForMessage', { name: nameOf(m.noticeFor) });
  return m.text;
}

/** A group system line as I read it: who did it ("You" or my saved name) + the server's text, with
 *  members' profile names swapped for the names I saved them under. */
export function systemLineText(text: string, actor: string | undefined, saved: readonly { name: string; profileName?: string }[]): string {
  let out = text;
  for (const p of saved) {
    if (!p.profileName || p.profileName === p.name || p.profileName.length < 2) continue;
    out = out.split(p.profileName).join(p.name);
  }
  return actor ? `${actor} ${out}` : out;
}

/** After a group sender's first name: "~ Surname · Teacher", just "Teacher", or nothing (no dangling "~"). */
export function senderLine(fullName: string, saved: boolean, tag?: string): { name: string; extra: string } {
  // WhatsApp-style: a saved contact's whole saved name; someone not saved gets "~" before their own name
  const name = fullName.trim().replace(/\s+/g, ' ');
  return { name: saved ? name : `~ ${name}`, extra: tag ?? '' };
}

/* ------------------------------ edit history ------------------------------ */

export interface EditVersion { text: string; at: number }
/** older versions kept per message (oldest drop first) */
export const MAX_EDIT_VERSIONS = 20;

/** The message with its text (or caption) replaced and the version before kept in its history. */
export function withEdit(m: Message, text: string, at: number): Message {
  const old = m.kind === 'text' ? m.text ?? '' : m.caption ?? '';
  if (old === text) return m;
  const history = [...(m.editHistory ?? []), { text: old, at: m.editedAt ?? m.createdAt }].slice(-MAX_EDIT_VERSIONS);
  return m.kind === 'text' ? { ...m, text, edited: true, editedAt: at, editHistory: history, linkPreview: previewAfterEdit(m, text) } : { ...m, caption: text, edited: true, editedAt: at, editHistory: history };
}

/** The link card stays only while the edited text still shows its link. */
export const previewAfterEdit = (m: Pick<Message, 'linkPreview'>, text: string) => (m.linkPreview && linkInText(m.linkPreview.url, text) ? m.linkPreview : undefined);

/** Every version, newest first (the current one included). */
export function editVersions(m: Message): (EditVersion & { current?: true })[] {
  const now = { text: (m.kind === 'text' ? m.text : m.caption) ?? '', at: m.editedAt ?? m.createdAt, current: true as const };
  return [now, ...[...(m.editHistory ?? [])].reverse()];
}

/* ------------------------------ keep in chat ------------------------------ */

/** Keep / un-keep a disappearing message. A kept message has no expiry until it's un-kept. */
export function applyKeep(m: Message, by: UserId, keep: boolean, at: number): Message | null {
  if (m.deleted || m.kind === 'system') return null;
  if (keep) {
    if (m.kept) return null;
    if (!m.expiresAt) return null; // only disappearing messages can be kept
    return { ...m, kept: { by, at, expiresAt: m.expiresAt }, expiresAt: undefined };
  }
  if (!m.kept) return null;
  // `kept: undefined` (not left out): a patch must clear it on screen too
  return { ...m, kept: undefined, expiresAt: m.kept.expiresAt };
}

/** Whoever kept it, or a group admin, may un-keep it. */
export function mayUnkeep(m: Pick<Message, 'kept'>, who: UserId, isAdmin: boolean): boolean {
  return !!m.kept && (m.kept.by === who || isAdmin);
}

/* ------------------------------ reminders ------------------------------ */

export interface ReminderChoice { key: 'hour' | 'tonight' | 'morning'; label: string; at: number }

/** In 1 hour, tonight at 8 pm (while it's still before 7 pm) and tomorrow at 9 am. */
export function reminderChoices(now: number): ReminderChoice[] {
  const d = new Date(now);
  const tonight = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 20, 0, 0, 0).getTime();
  const morning = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 9, 0, 0, 0).getTime();
  const out: ReminderChoice[] = [{ key: 'hour', label: t('chat.remindInHour'), at: now + 3_600_000 }];
  if (tonight - now >= 3_600_000) out.push({ key: 'tonight', label: t('chat.remindTonight'), at: tonight });
  out.push({ key: 'morning', label: t('chat.remindMorning'), at: morning });
  return out;
}

/** A custom time is allowed from a minute ahead up to a year. */
export const validReminderTime = (at: number, now: number) => at >= now + 60_000 && at <= now + 366 * 86_400_000;

/** What a reminder notification says; a locked chat (or one hidden from previews) shows no content. */
export function reminderBody(m: Pick<Message, 'kind' | 'text' | 'caption'>, hidden: boolean, preview: (m: Pick<Message, 'kind' | 'text' | 'caption'>) => string): string {
  return hidden ? t('chat.reminderHidden') : preview(m).slice(0, 120);
}

/* ------------------------------ slow mode ------------------------------ */

export const SLOW_MODE_CHOICES = [
  { seconds: 0, get label() { return t('common.off'); } },
  { seconds: 10, get label() { return t('chat.seconds', { count: 10 }); } },
  { seconds: 30, get label() { return t('chat.seconds', { count: 30 }); } },
  { seconds: 60, get label() { return t('chat.minutes', { count: 1 }); } },
  { seconds: 300, get label() { return t('chat.minutes', { count: 5 }); } },
  { seconds: 900, get label() { return t('chat.minutes', { count: 15 }); } },
  { seconds: 3600, get label() { return t('chat.hours', { count: 1 }); } },
] as const;
export const isSlowMode = (s: unknown): s is number => SLOW_MODE_CHOICES.some((c) => c.seconds === s);
export const slowModeLabel = (s?: number) => SLOW_MODE_CHOICES.find((c) => c.seconds === (s ?? 0))?.label ?? t('common.off');

/** Seconds I still have to wait before my next message (0 = may send). */
export function slowModeWait(seconds: number | undefined, lastSentAt: number | undefined, now: number): number {
  if (!seconds || !lastSentAt) return 0;
  return Math.max(0, Math.ceil((lastSentAt + seconds * 1000 - now) / 1000));
}
/** "0:42", "4:05", "59:59" */
export const countdown = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
