import { normalizeE164 } from './phone';

/** One address-book entry, as read on the phone (never uploaded). */
export interface BookEntry {
  name: string;
  numbers: string[];
}

/** A Vaanio user found among my contacts (server response). */
export interface MatchedUser {
  id: string;
  name: string;
  username: string;
  avatarUrl: string | null;
  about: string | null;
  mobileHash: string;
}

export interface SyncResult {
  /** contacts who are on Vaanio (name = how *I* saved them) */
  onPingUp: { user: MatchedUser; contactName: string; number: string }[];
  /** everyone else, one row per contact (first usable number) */
  invite: { contactName: string; number: string }[];
  /** numbers checked (unique, normalised) */
  checked: number;
}

export const SYNC_BATCH = 500;

/** Hashed contact discovery: normalise every number to E.164, sha256 it on the phone, send only the hashes (in
 *  batches of ≤500) and split the address book into "On Vaanio" and "Invite". */
export async function matchContacts(
  entries: BookEntry[],
  deps: {
    hash: (e164: string) => Promise<string>;
    request: (hashes: string[]) => Promise<MatchedUser[]>;
    callingCode?: string;
    batchSize?: number;
    /** my own number(s), E.164 — never listed as "invite" */
    exclude?: string[];
  },
): Promise<SyncResult> {
  const mine = new Set(deps.exclude ?? []);
  const byHash = new Map<string, { e164: string; contactName: string }>();
  const contacts: { contactName: string; numbers: string[] }[] = [];
  for (const e of entries) {
    const nums = [...new Set(e.numbers.map((n) => normalizeE164(n, deps.callingCode)).filter((n): n is string => !!n && !mine.has(n)))];
    if (!nums.length) continue;
    const contactName = e.name.trim() || nums[0];
    contacts.push({ contactName, numbers: nums });
    for (const n of nums) {
      const h = (await deps.hash(n)).toLowerCase();
      if (!byHash.has(h)) byHash.set(h, { e164: n, contactName });
    }
  }

  const hashes = [...byHash.keys()];
  const size = Math.min(deps.batchSize ?? SYNC_BATCH, SYNC_BATCH);
  const userByNumber = new Map<string, MatchedUser>(); // e164 → user
  for (let i = 0; i < hashes.length; i += size) {
    for (const u of await deps.request(hashes.slice(i, i + size))) {
      const src = byHash.get(u.mobileHash.toLowerCase());
      if (!src) continue; // the server only ever answers with hashes we sent
      userByNumber.set(src.e164, u);
    }
  }

  // a contact with several numbers can be several Vaanio users (work + personal phone): list each;
  // the same user saved twice (two contacts, one number) is listed once, under the first name
  const onPingUp: SyncResult['onPingUp'] = [];
  const seenUsers = new Set<string>();
  const seenInvites = new Set<string>();
  const invite: SyncResult['invite'] = [];
  for (const c of contacts) {
    const hits = c.numbers.filter((n) => userByNumber.has(n));
    for (const n of hits) {
      const user = userByNumber.get(n)!;
      if (seenUsers.has(user.id)) continue;
      seenUsers.add(user.id);
      onPingUp.push({ user, contactName: c.contactName, number: n });
    }
    if (!hits.length && !seenInvites.has(c.numbers[0])) {
      seenInvites.add(c.numbers[0]);
      invite.push({ contactName: c.contactName, number: c.numbers[0] });
    }
  }
  const byName = (a: { contactName: string }, b: { contactName: string }) => a.contactName.localeCompare(b.contactName);
  return { onPingUp: onPingUp.sort(byName), invite: invite.sort(byName), checked: hashes.length };
}

export const INVITE_MESSAGE =
  'Let’s chat on Vaanio — fast, private messaging and calls. Download it and say hi! 👋';

/** Where an invite points: EXPO_PUBLIC_INVITE_URL, else the Play Store listing. */
export const INVITE_URL = process.env.EXPO_PUBLIC_INVITE_URL?.trim() || 'https://play.google.com/store/apps/details?id=app.vaanio.mobile';

/** "Hi Rahul! Let’s chat on Vaanio … https://…" */
export function inviteText(contactName: string, url = INVITE_URL): string {
  const first = contactName.trim().split(/\s+/)[0];
  const greet = first && !/^\+?\d/.test(first) ? `Hi ${first}! ` : '';
  return `${greet}${INVITE_MESSAGE}\n${url}`;
}

/** The number I saved for this Vaanio user in my phonebook, if any. */
export const savedNumberOf = (book: SyncResult | null | undefined, userId: string): string | undefined => book?.onPingUp.find((r) => r.user.id === userId)?.number;
