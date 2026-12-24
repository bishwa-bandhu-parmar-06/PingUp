/** WhatsApp group creation flow state, shared by its screens: pick members (create-group) → New group (name, icon,
 *  disappearing, permissions) → Group permissions. */
import { useSyncExternalStore } from 'react';
import { t, type TKey } from '@/i18n';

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

export const permValue = (def: PermDef, on: boolean) => (def.toggle ? t(on ? 'common.on' : 'common.off') : t(on ? 'groups.onlyAdmins' : 'groups.everyone'));

const PERM_TEXT: Record<PermKey, { title: TKey; who?: TKey; note?: TKey }> = {
  adminOnlyAdd: { title: 'groups.permAddTitle', who: 'groups.permAddWho' },
  adminOnlyInvite: { title: 'groups.permInviteTitle', who: 'groups.permInviteWho' },
  approvalRequired: { title: 'groups.permApprovalTitle', note: 'groups.permApprovalNote' },
  adminOnlyMessages: { title: 'groups.permMsgTitle', who: 'groups.permMsgWho' },
  adminOnlyEdit: { title: 'groups.permEditTitle', who: 'groups.permEditWho', note: 'groups.permEditNote' },
};
const SECTION_TEXT: Record<PermDef['section'], TKey> = { 'Joining the group': 'groups.secJoining', Messaging: 'groups.secMessaging', 'Managing the group': 'groups.secManaging' };
/** A permission's title / "Who can …" / note in the app language. */
export const permText = (def: PermDef) => {
  const x = PERM_TEXT[def.key];
  return { title: t(x.title), who: x.who ? t(x.who) : undefined, note: x.note ? t(x.note) : undefined };
};
export const permSection = (s: PermDef['section']) => t(SECTION_TEXT[s]);

/** Can this member do it? (admins always can) */
export const allowed = (onlyAdmins: boolean | undefined, isAdmin: boolean) => isAdmin || !onlyAdmins;

export const DISAPPEARING_CHOICES = [
  { seconds: 0, label: 'Off' },
  { seconds: 86_400, label: '24 hours' },
  { seconds: 604_800, label: '7 days' },
  { seconds: 7_776_000, label: '90 days' },
] as const;
const DISAPPEARING_TEXT: Record<number, TKey> = { 86_400: 'groups.disc24h', 604_800: 'groups.disc7d', 7_776_000: 'groups.disc90d' };
export const disappearingLabel = (s: number | undefined) => {
  const k = DISAPPEARING_CHOICES.find((c) => c.seconds === (s ?? 0))?.seconds ?? 0;
  return k ? t(DISAPPEARING_TEXT[k]) : t('common.off');
};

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
