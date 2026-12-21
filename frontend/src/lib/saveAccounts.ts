/**
 * "Save to" choices for PingUp's New contact form (pure, unit-tested) — the same list the phone's
 * Contacts app shows: its cloud accounts (Google, Samsung, Xiaomi, Exchange…) with Android's own names,
 * the SIM cards, and "This phone only"; the phone's default account is preselected.
 */
export interface DeviceAccount {
  type: string;
  name: string;
  /** from PingUp's contacts module: 'cloud' (sync account) or 'sim' */
  kind?: 'cloud' | 'sim';
  /** the name Android shows for the account type ("Google", "Samsung account") */
  label?: string | null;
}
/** where the phone saves new contacts (Android 14+ reports it; older phones: a guess from the newest contact) */
export interface DefaultSave { state: 'cloud' | 'sim' | 'local' | 'unknown'; type?: string; name?: string; guess?: boolean }
export interface SaveTarget { key: string; label: string; detail?: string; account: DeviceAccount | null; sim?: boolean }

const KNOWN: { test: RegExp; label: string; rank: number }[] = [
  { test: /^com\.google$/i, label: 'Google', rank: 0 },
  { test: /^com\.osp\.app\.signin$|samsung/i, label: 'Samsung account', rank: 1 },
  { test: /^com\.xiaomi$|xiaomi|miui/i, label: 'Xiaomi account', rank: 1 },
  { test: /exchange|^com\.android\.exchange$|eas$/i, label: 'Exchange', rank: 2 },
  { test: /sim/i, label: 'SIM card', rank: 8 },
];
/** sync adapters that own their contacts (writing into them is wrong or gets wiped) */
const READ_ONLY = /whatsapp|telegram|viber|signal|skype|linkedin|facebook|instagram|duo|meet|truecaller|pingup|sync\.adapter/i;

export const PHONE_ONLY: SaveTarget = { key: 'phone', label: 'This phone only', detail: 'Not synced to an account', account: null };

const keyOf = (type: string, name: string) => `${type}|${name}`;
/** "com.example.contacts" → "Example" when Android gave no label */
const prettyType = (t: string) => {
  const parts = t.split('.').filter((p) => !/^(com|org|net|android|app|account|contacts?)$/i.test(p));
  const w = parts[0] ?? t;
  return w.charAt(0).toUpperCase() + w.slice(1);
};

export function saveTargets(accounts: DeviceAccount[]): SaveTarget[] {
  const seen = new Set<string>();
  const out: (SaveTarget & { rank: number })[] = [];
  for (const a of accounts) {
    if (!a?.type || !a?.name || READ_ONLY.test(a.type)) continue;
    const key = keyOf(a.type, a.name);
    if (seen.has(key)) continue;
    const known = KNOWN.find((k) => k.test.test(a.type));
    const sim = a.kind === 'sim' || (!a.kind && known?.label === 'SIM card');
    // the native module already lists only accounts that take new contacts; without it, keep known ones
    if (!a.kind && !known) continue;
    seen.add(key);
    const label = a.label?.trim() || (sim ? 'SIM card' : known?.label ?? prettyType(a.type));
    // SIM "accounts" are named after the slot, not a person
    out.push({ key, label, detail: sim ? undefined : a.name, account: { type: a.type, name: a.name }, sim, rank: sim ? 8 : known?.rank ?? 5 });
  }
  out.sort((x, y) => x.rank - y.rank || x.label.localeCompare(y.label));
  return [...out.map(({ rank: _r, ...t }) => t), PHONE_ONLY];
}

/** The phone's default ("Save to" in its Contacts app); else Google, else the first account, else the phone. */
export function defaultTarget(targets: SaveTarget[], def?: DefaultSave | null): SaveTarget {
  if (def?.state === 'local') return targets.find((t) => !t.account) ?? PHONE_ONLY;
  if ((def?.state === 'cloud' || def?.state === 'sim') && def.type && def.name) {
    const hit = targets.find((t) => t.key === keyOf(def.type!, def.name!));
    if (hit) return hit;
  }
  return targets[0] ?? PHONE_ONLY;
}

/** First / last name rules: at least one name, each ≤ 60 characters, no control characters. */
export function contactNameProblem(first: string, last: string): string {
  const f = first.trim();
  const l = last.trim();
  if (!f && !l) return 'Enter a name';
  if (f.length > 60 || l.length > 60) return 'Name is too long';
  if (/[\u0000-\u001f\u007f]/.test(f + l)) return 'Name has characters that can’t be saved';
  return '';
}

/** What the "Sync to" row shows: the account's email (Google, Samsung…), else "SIM card" / "This phone only". */
export function syncToText(t: SaveTarget): string {
  return t.account && !t.sim ? t.account.name : t.label;
}

/** "Contact saved to me@gmail.com" */
export function savedToast(t: SaveTarget): string {
  return `Contact saved to ${t.account && !t.sim ? t.account.name : t.sim ? 'SIM card' : 'this phone'}`;
}

/** PingUp usernames (same rule as the server): 3–24 of a-z 0-9 . _, no leading/trailing/double dots. */
export const USERNAME_RE = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{3,24}$/;

/** Optional username field: "@Rahul.K " → "rahul.k"; empty is fine; otherwise a problem to show. */
export function cleanUsername(raw: string): { value: string; problem: string } {
  const value = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!value) return { value: '', problem: '' };
  return USERNAME_RE.test(value) ? { value, problem: '' } : { value, problem: '3–24 letters, numbers, dots or underscores' };
}
