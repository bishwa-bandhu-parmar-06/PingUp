/**
 * WhatsApp group creation flow state, shared by its screens:
 * pick members (create-group) → New group (name, icon, disappearing, permissions) → Group permissions.
 * Plus the permission definitions both "New group" and Group info use. Pure + a tiny store.
 */
import { useSyncExternalStore } from 'react';

export type PermKey = 'adminOnlyAdd' | 'adminOnlyInvite' | 'approvalRequired' | 'adminOnlyMessages' | 'adminOnlyEdit';
export type Perms = Record<PermKey, boolean>;

/** WhatsApp's defaults for a new group */
export const DEFAULT_PERMS: Perms = { adminOnlyAdd: false, adminOnlyInvite: true, approvalRequired: false, adminOnlyMessages: false, adminOnlyEdit: false };

export interface PermDef {
  key: PermKey;
  section: 'Joining the group' | 'Messaging' | 'Managing the group';
  /** row + sub-screen title */
  title: string;
  /** "Who can …" heading on the sub-screen (radio permissions) */
  who?: string;
  /** explanatory text under the options */
  note?: string;
  /** a toggle (Require admin approval) instead of Everyone / Only admins */
  toggle?: boolean;
}

export const PERMS: PermDef[] = [
  { key: 'adminOnlyAdd', section: 'Joining the group', title: 'Add new members', who: 'Who can add new members' },
  { key: 'adminOnlyInvite', section: 'Joining the group', title: 'Share group invite', who: 'Who can share invite link or QR code' },
  { key: 'approvalRequired', section: 'Joining the group', title: 'Require admin approval', toggle: true, note: 'Admins must approve anyone who wants to join this group.' },
  { key: 'adminOnlyMessages', section: 'Messaging', title: 'Send new messages', who: 'Who can send new messages' },
  {
    key: 'adminOnlyEdit', section: 'Managing the group', title: 'Edit group settings', who: 'Who can edit group settings',
    note: 'This includes the group name, icon, description, disappearing message timer, and the ability to pin messages.',
  },
];

export const permValue = (def: PermDef, on: boolean) => (def.toggle ? (on ? 'On' : 'Off') : on ? 'Only admins' : 'Everyone');

/** Can this member do it? (admins always can) */
export const allowed = (onlyAdmins: boolean | undefined, isAdmin: boolean) => isAdmin || !onlyAdmins;

export const DISAPPEARING_CHOICES = [
  { seconds: 0, label: 'Off' },
  { seconds: 86_400, label: '24 hours' },
  { seconds: 604_800, label: '7 days' },
  { seconds: 7_776_000, label: '90 days' },
] as const;
export const disappearingLabel = (s: number | undefined) => DISAPPEARING_CHOICES.find((c) => c.seconds === (s ?? 0))?.label ?? 'Off';

/** "Bikash & Sweety" style default title for an unnamed group */
export function membersTitle(names: string[]): string {
  const first = names.map((n) => n.replace(/^~\s*/, '').trim().split(/\s+/)[0] || n).filter(Boolean);
  if (!first.length) return 'Group';
  const shown = first.slice(0, 3);
  const rest = first.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} & ${rest} other${rest === 1 ? '' : 's'}`;
  return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} & ${shown[shown.length - 1]}`;
}

/** System messages that are membership changes ("View member changes") */
export const MEMBER_CHANGE = /\b(added|removed|left|joined|approved .+ to join|created (this )?group)\b/i;

export const MAX_GROUP_MEMBERS = 256;

/* ---------- the in-progress new group ---------- */
export interface GroupDraft {
  members: string[];
  name: string;
  icon: { uri: string; width?: number; height?: number } | null;
  disappearingSeconds: number;
  perms: Perms;
}
const fresh = (): GroupDraft => ({ members: [], name: '', icon: null, disappearingSeconds: 0, perms: { ...DEFAULT_PERMS } });
let draft: GroupDraft = fresh();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const groupDraft = {
  get: () => draft,
  set(patch: Partial<GroupDraft>) {
    draft = { ...draft, ...patch };
    emit();
  },
  setPerm(key: PermKey, on: boolean) {
    draft = { ...draft, perms: { ...draft.perms, [key]: on } };
    emit();
  },
  /** start over (a new "New group"), optionally with members preselected ("Create a similar group") */
  /** a fresh draft; `disappearingSeconds` starts at my default message timer (Settings › Privacy) */
  reset(members: string[] = [], disappearingSeconds = 0) {
    draft = { ...fresh(), members, disappearingSeconds };
    emit();
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => void subs.delete(f);
  },
};

export const useGroupDraft = () => useSyncExternalStore(groupDraft.subscribe, groupDraft.get);
