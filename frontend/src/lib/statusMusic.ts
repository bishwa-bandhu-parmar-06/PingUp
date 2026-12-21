/**
 * Music on a status: songs from this phone (or Files), which part plays, and the Recent / Starred
 * lists (kept on this phone only). The pure helpers are tested in tests/status-music.test.ts.
 */
import { useEffect, useState } from 'react';
import { getCatalog } from '@/lib/storage/expo';
import type { Song } from './musicMath';

export { MAX_SONG_BYTES, MUSIC_CLIPS, clampStart, songFromFileName, songMime, songTime, type MusicClip, type Song } from './musicMath';

/* ---------------- Recent / Starred (this phone) ---------------- */
const KEY = 'status.music';
interface Saved { recent: Song[]; starred: Song[] }
let saved: Saved | null = null;
const subs = new Set<(v: Saved) => void>();
const clean = (x: unknown): Song[] =>
  Array.isArray(x) ? x.filter((s): s is Song => !!s && typeof (s as Song).uri === 'string' && typeof (s as Song).title === 'string' && typeof (s as Song).mimeType === 'string').slice(0, 30) : [];

async function load(): Promise<Saved> {
  if (saved) return saved;
  try {
    const raw = await getCatalog().getPref(KEY);
    const v = raw ? (JSON.parse(raw) as Partial<Saved>) : {};
    saved = { recent: clean(v.recent), starred: clean(v.starred) };
  } catch {
    saved = { recent: [], starred: [] };
  }
  return saved;
}
async function save(next: Saved) {
  saved = next;
  for (const s of subs) s(next);
  await getCatalog().setPref(KEY, JSON.stringify(next)).catch(() => undefined);
}

export async function rememberSong(song: Song) {
  const cur = await load();
  await save({ ...cur, recent: [song, ...cur.recent.filter((s) => s.uri !== song.uri)].slice(0, 30) });
}
export async function toggleStar(song: Song) {
  const cur = await load();
  const on = cur.starred.some((s) => s.uri === song.uri);
  await save({ ...cur, starred: on ? cur.starred.filter((s) => s.uri !== song.uri) : [song, ...cur.starred].slice(0, 30) });
}
export function useSavedSongs(): Saved {
  const [v, setV] = useState<Saved>(saved ?? { recent: [], starred: [] });
  useEffect(() => {
    let live = true;
    void load().then((s) => { if (live) setV(s); });
    subs.add(setV);
    return () => { live = false; subs.delete(setV); };
  }, []);
  return v;
}
