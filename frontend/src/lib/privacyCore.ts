import { t, type TKey } from '@/i18n/core';

/** Settings › Privacy — pure parts (tested). The server enforces every choice; the app only shows and saves them.
 *  Keys match the server's: lastSeen · avatar (profile photo) · about · groups. */
export type Level = 'everyone' | 'contacts' | 'except' | 'nobody';
export type GroupsLevel = 'everyone' | 'contacts' | 'except';
export type OnlineLevel = 'everyone' | 'same';
export type ListKey = 'lastSeen' | 'avatar' | 'about' | 'groups';

export interface PrivacyChoices {
  lastSeen: Level;
  online: OnlineLevel;
  avatar: Level;
  about: Level;
  groups: GroupsLevel;
  exceptions: Record<ListKey, string[]>;
}

/** what a new account has on the server */
export const DEFAULT_PRIVACY: PrivacyChoices = {
  lastSeen: 'contacts',
  online: 'everyone',
  avatar: 'everyone',
  about: 'contacts',
  groups: 'everyone',
  exceptions: { lastSeen: [], avatar: [], about: [], groups: [] },
};

/** Labels read lazily, so a language change shows on the next render. */
function lazy<K extends string>(keys: Record<K, TKey>): Record<K, string> {
  const o = {} as Record<K, string>;
  for (const k of Object.keys(keys) as K[]) Object.defineProperty(o, k, { get: () => t(keys[k]), enumerable: true });
  return o;
}

export const LEVEL_LABEL: Record<Level, string> = lazy({
  everyone: 'privacy.levelEveryone', contacts: 'privacy.levelContacts', except: 'privacy.levelExcept', nobody: 'privacy.levelNobody',
});
export const ONLINE_LABEL: Record<OnlineLevel, string> = lazy({ everyone: 'privacy.levelEveryone', same: 'privacy.onlineSame' });

type Page = { title: string; question: string; levels: Level[]; note?: string; pickerTitle: string };
const page = (levels: Level[], keys: { title: TKey; question: TKey; pickerTitle: TKey; note?: TKey }): Page =>
  Object.assign(lazy(keys as Record<keyof typeof keys, TKey>) as Omit<Page, 'levels'>, { levels });

/** the page for each setting: its title, question and which choices it offers */
export const PAGES: Record<ListKey, Page> = {
  lastSeen: page(['everyone', 'contacts', 'except', 'nobody'], {
    title: 'privacy.lastSeenTitle', question: 'privacy.lastSeenQuestion', note: 'privacy.lastSeenNote', pickerTitle: 'privacy.lastSeenPicker',
  }),
  avatar: page(['everyone', 'contacts', 'except', 'nobody'], { title: 'privacy.avatarTitle', question: 'privacy.avatarQuestion', pickerTitle: 'privacy.avatarPicker' }),
  about: page(['everyone', 'contacts', 'except', 'nobody'], { title: 'privacy.aboutTitle', question: 'privacy.aboutQuestion', pickerTitle: 'privacy.aboutPicker' }),
  groups: page(['everyone', 'contacts', 'except'], {
    title: 'privacy.groupsTitle', question: 'privacy.groupsQuestion', note: 'privacy.groupsNote', pickerTitle: 'privacy.groupsPicker',
  }),
};

/** "My contacts except… · 3 excluded" style value for the Privacy list */
export function levelSummary(level: Level, excluded: number): string {
  if (level !== 'except') return LEVEL_LABEL[level];
  return excluded ? t('privacy.contactsExcluded', { count: excluded }) : LEVEL_LABEL.except;
}

const LEVELS: Level[] = ['everyone', 'contacts', 'except', 'nobody'];
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
const idsOf = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.map((x) => (typeof x === 'string' ? x : (x as { id?: unknown } | null)?.id)).filter((x): x is string => typeof x === 'string' && x.length > 0))] : [];

/** Server reply of GET /users/me/privacy (or a saved copy) → choices; anything odd → the default. */
export function parsePrivacy(raw: unknown): PrivacyChoices {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const p = (o.privacy && typeof o.privacy === 'object' ? o.privacy : o) as Record<string, unknown>;
  const ex = (o.exceptions && typeof o.exceptions === 'object' ? o.exceptions : {}) as Record<string, unknown>;
  const d = DEFAULT_PRIVACY;
  return {
    lastSeen: pick(p.lastSeen, LEVELS, d.lastSeen),
    online: pick(p.online, ['everyone', 'same'] as const, d.online),
    avatar: pick(p.avatar, LEVELS, d.avatar),
    about: pick(p.about, LEVELS, d.about),
    groups: pick(p.groups, ['everyone', 'contacts', 'except'] as const, d.groups),
    exceptions: { lastSeen: idsOf(ex.lastSeen), avatar: idsOf(ex.avatar), about: idsOf(ex.about), groups: idsOf(ex.groups) },
  };
}

/** The PATCH /users/me/settings body for a change (only what changed). */
export function settingsPatch(change: Partial<Omit<PrivacyChoices, 'exceptions'>> & { exceptions?: Partial<Record<ListKey, string[]>> }) {
  const { exceptions, ...levels } = change;
  return {
    ...(Object.keys(levels).length ? { privacy: levels } : {}),
    ...(exceptions && Object.keys(exceptions).length ? { exceptions } : {}),
  };
}

/* ---------------- Calls › Silence unknown callers ---------------- */
/** WhatsApp: with the switch on, a call from someone who isn't in your saved contacts doesn't ring — it shows up as
 *  a silenced call in Calls (and as a quiet notification). */
export function shouldSilence(enabled: boolean, callerId: string, savedContacts: ReadonlySet<string>): boolean {
  return enabled && !savedContacts.has(callerId);
}

/* ---------------- Read receipts (1-to-1 only, mutual) ---------------- */
/** Send a read receipt for this chat? Groups always; 1-to-1 only with read receipts on. */
export const sendsReadReceipt = (readReceiptsOn: boolean, chatType: 'direct' | 'group' | undefined) => chatType === 'group' || readReceiptsOn;
/** How a 1-to-1 "read" from the other side shows here: with mine off I don't see theirs either. */
export const shownReceipt = (status: 'delivered' | 'read', readReceiptsOn: boolean, chatType: 'direct' | 'group' | undefined) =>
  status === 'read' && chatType !== 'group' && !readReceiptsOn ? 'delivered' : status;
