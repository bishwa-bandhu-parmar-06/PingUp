/**
 * Settings › Privacy — pure parts (tested). The server enforces every choice; the app only shows and
 * saves them. Keys match the server's: lastSeen · avatar (profile photo) · about · groups.
 */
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

export const LEVEL_LABEL: Record<Level, string> = { everyone: 'Everyone', contacts: 'My contacts', except: 'My contacts except…', nobody: 'Nobody' };
export const ONLINE_LABEL: Record<OnlineLevel, string> = { everyone: 'Everyone', same: 'Same as last seen' };

/** the page for each setting: its title, question and which choices it offers */
export const PAGES: Record<ListKey, { title: string; question: string; levels: Level[]; note?: string; pickerTitle: string }> = {
  lastSeen: {
    title: 'Last seen and online',
    question: 'Who can see my last seen',
    levels: ['everyone', 'contacts', 'except', 'nobody'],
    note: 'If you don’t share your last seen and online, you won’t be able to see other people’s last seen and online.',
    pickerTitle: 'Hide last seen from…',
  },
  avatar: { title: 'Profile photo', question: 'Who can see my profile photo', levels: ['everyone', 'contacts', 'except', 'nobody'], pickerTitle: 'Hide profile photo from…' },
  about: { title: 'About', question: 'Who can see my About', levels: ['everyone', 'contacts', 'except', 'nobody'], pickerTitle: 'Hide About from…' },
  groups: {
    title: 'Groups',
    question: 'Who can add me to groups',
    levels: ['everyone', 'contacts', 'except'],
    note: 'Admins who can’t add you to a group will have the option of inviting you privately instead.',
    pickerTitle: 'Who can’t add me…',
  },
};

/** "My contacts except… · 3 excluded" style value for the Privacy list */
export function levelSummary(level: Level, excluded: number): string {
  if (level !== 'except') return LEVEL_LABEL[level];
  return excluded ? `${excluded} contact${excluded === 1 ? '' : 's'} excluded` : 'My contacts except…';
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
/**
 * WhatsApp: with the switch on, a call from someone who isn't in your saved contacts doesn't ring — it
 * shows up as a silenced call in Calls (and as a quiet notification).
 */
export function shouldSilence(enabled: boolean, callerId: string, savedContacts: ReadonlySet<string>): boolean {
  return enabled && !savedContacts.has(callerId);
}

/* ---------------- Read receipts (1-to-1 only, mutual) ---------------- */
/** Send a read receipt for this chat? Groups always; 1-to-1 only with read receipts on. */
export const sendsReadReceipt = (readReceiptsOn: boolean, chatType: 'direct' | 'group' | undefined) => chatType === 'group' || readReceiptsOn;
/** How a 1-to-1 "read" from the other side shows here: with mine off I don't see theirs either. */
export const shownReceipt = (status: 'delivered' | 'read', readReceiptsOn: boolean, chatType: 'direct' | 'group' | undefined) =>
  status === 'read' && chatType !== 'group' && !readReceiptsOn ? 'delivered' : status;
