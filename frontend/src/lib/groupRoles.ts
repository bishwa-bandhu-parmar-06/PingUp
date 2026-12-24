/** Group roles (pure, unit tested). The server checks them too, but under E2EE only the phones can enforce the
 *  role-gated control messages (delete for everyone), so receivers use these same rules. */
import type { Chat, UserId } from '@/data/types';
import { t } from '@/i18n/core';

export type GroupRole = 'admin' | 'moderator' | 'member';
export const MAX_LABEL_CHARS = 30;

type Roles = { adminIds?: readonly UserId[]; moderatorIds?: readonly UserId[] };

export function roleOf(roles: Roles | null | undefined, who: UserId): GroupRole {
  if (roles?.adminIds?.includes(who)) return 'admin';
  if (roles?.moderatorIds?.includes(who)) return 'moderator';
  return 'member';
}

export const isStaff = (r: GroupRole) => r === 'admin' || r === 'moderator';

/** Delete someone else's message for everyone: admins any, moderators anyone but an admin. */
export const canModerate = (actor: GroupRole, author: GroupRole) => actor === 'admin' || (actor === 'moderator' && author !== 'admin');

/** Remove from the group: admins anyone, moderators ordinary members only. */
export const canRemove = (actor: GroupRole, target: GroupRole) => actor === 'admin' || (actor === 'moderator' && target === 'member');

/** Labels: admins label anyone; members their own, unless only admins may edit the group's info. */
export function canLabel(chat: Pick<Chat, 'adminOnlyEdit'> & Roles, target: UserId, me: UserId = 'me'): boolean {
  if (roleOf(chat, me) === 'admin') return true;
  return target === me && !chat.adminOnlyEdit;
}

/** Characters as people count them: an emoji is one, not its two UTF-16 units (the server counts the same way). */
export const labelLength = (s: string) => [...s].length;
export const cleanLabel = (s: string) => s.replace(/\s+/g, ' ').trim();
export const labelOk = (s: string) => labelLength(cleanLabel(s)) <= MAX_LABEL_CHARS;

/** After a sender's name in group messages: their label and, for staff, the role ("Teacher · Admin"). */
export function memberTag(chat: Pick<Chat, 'memberTags'> & Roles, who: UserId): string | undefined {
  const role = roleOf(chat, who);
  const parts = [chat.memberTags?.[who], role === 'admin' ? t('groups.adminTag') : role === 'moderator' ? t('groups.moderator') : undefined].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}

/** The badge next to a name in member lists ("Group admin" / "Moderator"), null for members. */
export const roleBadge = (r: GroupRole): string | null => (r === 'admin' ? t('groups.groupAdmin') : r === 'moderator' ? t('groups.moderator') : null);
