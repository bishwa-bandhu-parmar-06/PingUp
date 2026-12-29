/** WhatsApp's "Select About" list (pure — unit tested). */

/** what everyone starts with (the server has the same text in db/schema) */
export const DEFAULT_ABOUT = 'Hey there! I am using Vaanio';

export const ABOUT_PRESETS = [
  'Available',
  'Busy',
  'At work',
  'At school',
  'In a meeting',
  'At the gym',
  'At the movies',
  'Battery about to die',
  'Can’t talk, Vaanio only',
  'Urgent calls only',
  'Sleeping',
] as const;

/** this phone's copy of my About history (prefs key), refreshed on every sign-in */
export const aboutCacheKey = (username: string | undefined) => `aboutHistory:${username || 'me'}`;
export interface AboutHistoryItem { id: string; text: string; usedAt: string }
export interface AboutRow { text: string; /** server id when it's from my history (deletable) */ historyId?: string; current: boolean }

const key = (t: string) => t.trim().toLocaleLowerCase();

/** My history first (newest first), then the presets I haven't used; no duplicates (case-insensitive, the newest
 *  spelling wins); the current About is marked. */
export function aboutRows(history: AboutHistoryItem[], current: string, presets: readonly string[] = ABOUT_PRESETS): AboutRow[] {
  const seen = new Set<string>();
  const rows: AboutRow[] = [];
  const now = key(current);
  const sorted = [...history].sort((a, b) => Date.parse(b.usedAt) - Date.parse(a.usedAt));
  for (const h of sorted) {
    const k = key(h.text);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    rows.push({ text: h.text.trim(), historyId: h.id, current: k === now });
  }
  for (const p of presets) {
    const k = key(p);
    if (seen.has(k)) continue;
    seen.add(k);
    rows.push({ text: p, current: k === now });
  }
  return rows;
}
