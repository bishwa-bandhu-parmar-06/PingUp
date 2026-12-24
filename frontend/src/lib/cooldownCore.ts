/** Seconds left until `endsAt` (rounded up, never negative). */
export const cooldownLeft = (endsAt: number, now: number) => Math.max(0, Math.ceil((endsAt - now) / 1000));

/** Longest wait the server ever asks for; a saved end time past this is junk (clock change, bad value). */
export const MAX_COOLDOWN_MS = 15 * 60_000;

/** A saved end time, if it is still in the future and believable. */
export function parseEndsAt(raw: string | null | undefined, now: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > now && n - now <= MAX_COOLDOWN_MS ? n : 0;
}

/** Same person typed twice: case and spacing don't matter (phones keep only + and digits). */
export function normalizeCooldownId(raw: string | null | undefined): string {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return '';
  return s.includes('@') ? s : s.replace(/[^\d+]/g, '');
}

/** Store key part for one screen + identifier; the identifier is hashed (FNV-1a), never kept as text. */
export function cooldownKey(screen: string, identifier?: string | null): string {
  const id = normalizeCooldownId(identifier);
  const base = screen.replace(/[^A-Za-z0-9-]/g, '_');
  if (!id) return base;
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${base}.${h.toString(36)}`;
}

/** The keys list kept so every countdown can be cleared at session end (SecureStore can't list keys). */
export function addToIndex(raw: string | null | undefined, key: string, max = 40): string[] {
  let list: string[] = [];
  try { const p = JSON.parse(raw ?? '[]'); if (Array.isArray(p)) list = p.filter((x): x is string => typeof x === 'string'); } catch { /* junk */ }
  return [...list.filter((k) => k !== key), key].slice(-max);
}
