import { useEffect, useState } from 'react';
import { favouriteCallers } from '@/data/calls';
import { getCatalog } from '@/lib/storage/expo';

/* ---------------- favourites (this phone) ---------------- */
const FAV_KEY = 'calls.favourites';
let favs: string[] | null = null;
const favSubs = new Set<(v: string[]) => void>();
async function loadFavs() {
  if (favs) return favs;
  try {
    const raw = await getCatalog().getPref(FAV_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    favs = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];
  } catch {
    favs = [];
  }
  return favs;
}
export async function setFavourites(ids: string[]) {
  favs = [...new Set(ids)].slice(0, 50);
  for (const s of favSubs) s(favs);
  await getCatalog().setPref(FAV_KEY, JSON.stringify(favs)).catch(() => undefined);
}
export function useFavourites(): string[] {
  const [v, setV] = useState<string[]>(favs ?? []);
  useEffect(() => {
    let live = true;
    void loadFavs().then((f) => { if (live) setV(f); });
    favSubs.add(setV);
    return () => { live = false; favSubs.delete(setV); };
  }, []);
  return v;
}

/**
 * The favourites every screen shows (Calls tab row, Favourites page, Add picker): what's saved on this
 * phone; in the demo, before anything is saved, the sample favourites — so editing starts from what the
 * Calls tab already shows.
 */
export function useCallFavourites(live: boolean): string[] {
  const saved = useFavourites();
  return live || saved.length ? saved : favouriteCallers;
}

/* ---------------- "first time" flags ---------------- */
export async function seenOnce(key: string): Promise<boolean> {
  try {
    const k = `once.${key}`;
    if (await getCatalog().getPref(k)) return true;
    await getCatalog().setPref(k, '1');
  } catch {
    /* show it again next time */
  }
  return false;
}
