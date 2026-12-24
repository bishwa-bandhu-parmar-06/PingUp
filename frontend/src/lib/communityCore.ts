/** Communities: pure helpers (no React, no network) for the Chats tab rows, the community screen and its info. */
import type { Chat } from '@/data/types';
import { WEB_URL } from './webUrl';

export const MAX_COMMUNITY_GROUPS = 50;

export type CommunityRole = 'admin' | 'member';
export interface CommunitySummary {
  id: string;
  name: string;
  avatarUrl: string | null;
  announcementChatId: string;
  myRole: CommunityRole;
  memberCount: number;
  groupCount: number;
  createdAt: string;
}
export interface CommunityGroup { id: string; title: string; avatarUrl: string | null; memberCount: number; approvalRequired: boolean; joined: boolean; requested: boolean; full: boolean }
export interface CommunityInfo {
  id: string;
  name: string;
  description: string | null;
  avatarUrl: string | null;
  createdBy: string | null;
  createdAt: string;
  announcementChatId: string;
  myRole: CommunityRole;
  memberCount: number;
  adminOnlyAddGroups: boolean;
  canAddGroups: boolean;
  inviteCode: string | null;
  groups: CommunityGroup[];
}
export interface CommunityPreview { communityId: string | null; name: string; description: string | null; avatarUrl: string | null; memberCount: number; groupCount: number; alreadyMember: boolean }
export interface CommunityMember { user: { id: string; name: string }; role: CommunityRole; joinedAt: string }

const CODE = /^[A-Za-z0-9]{6,24}$/;
export const isInviteCode = (code: string) => CODE.test(code);
/** the link people share (opens the app's community invite screen) */
export const communityInviteUrl = (code: string) => `${WEB_URL}/c/${code}`;

export interface CommunityRow { community: CommunitySummary; announcement?: Chat; lastActivity: number; unread: number }

/** One Chats-tab row per community, newest activity (announcements or my groups in it) first. */
export function communityRows(chats: Chat[], list: CommunitySummary[]): CommunityRow[] {
  return list
    .map((c) => {
      const announcement = chats.find((x) => x.id === c.announcementChatId);
      const inIt = chats.filter((x) => x.communityId === c.id && !x.left);
      const lastActivity = Math.max(Date.parse(c.createdAt) || 0, ...inIt.map((x) => x.lastActivity ?? 0), announcement?.lastActivity ?? 0);
      return { community: c, announcement, lastActivity, unread: announcement?.unread ?? 0 };
    })
    .sort((a, b) => b.lastActivity - a.lastActivity);
}

/** Announcement chats shown through their community's row instead of as plain chats. */
export function rowAnnouncementIds(list: CommunitySummary[]): Set<string> {
  return new Set(list.map((c) => c.announcementChatId));
}

export type JoinState = 'open' | 'join' | 'request' | 'requested' | 'full';
/** What the button next to a community group does. */
export function joinState(g: CommunityGroup): JoinState {
  if (g.joined) return 'open';
  if (g.requested) return 'requested';
  if (g.full) return 'full';
  return g.approvalRequired ? 'request' : 'join';
}

/** "Groups you're in" and "Other groups". */
export function splitGroups(groups: CommunityGroup[]): { mine: CommunityGroup[]; others: CommunityGroup[] } {
  return { mine: groups.filter((g) => g.joined), others: groups.filter((g) => !g.joined) };
}

/** Groups I may link: I'm still in them as admin and they aren't in a community yet. */
export function linkableGroups(chats: Chat[]): Chat[] {
  return chats.filter((c) => c.type === 'group' && !c.left && !c.communityId && !c.announcement && (c.adminIds ?? []).includes('me'));
}

/** Room left for groups, capped at the community limit. */
export const groupsLeft = (info: Pick<CommunityInfo, 'groups'>) => Math.max(0, MAX_COMMUNITY_GROUPS - info.groups.length);

export type MemberAction = 'makeAdmin' | 'dismissAdmin' | 'remove';
/** What a community admin may do to another member (the creator stays an admin and can't be removed). */
export function memberActions(myRole: CommunityRole, target: { id: string; role: CommunityRole }, me: string, createdBy: string | null): MemberAction[] {
  if (myRole !== 'admin' || target.id === me) return [];
  const creator = target.id === createdBy && target.role === 'admin';
  if (creator) return [];
  return [target.role === 'admin' ? 'dismissAdmin' : 'makeAdmin', 'remove'];
}

/** Admins first, then by when they joined. */
export function sortMembers<T extends { role: CommunityRole; joinedAt: string; user: { id: string } }>(list: T[], me: string): T[] {
  return [...list].sort((a, b) =>
    Number(b.user.id === me) - Number(a.user.id === me) || Number(b.role === 'admin') - Number(a.role === 'admin') || a.joinedAt.localeCompare(b.joinedAt));
}
