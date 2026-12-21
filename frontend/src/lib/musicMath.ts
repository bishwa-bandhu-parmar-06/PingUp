/** Status music helpers (pure — tested in tests/status-music.test.ts). */

/** How much of a song plays (WhatsApp: 15 s; up to 30 s here, the server's limit). */
export const MUSIC_CLIPS = [15, 30] as const;
export type MusicClip = (typeof MUSIC_CLIPS)[number];
/** the server takes audio files up to 16 MB */
export const MAX_SONG_BYTES = 16 * 1024 * 1024;

export interface Song { uri: string; mimeType: string; title: string; artist?: string; durationSec?: number }

/** File types the server accepts for audio, by extension (phones often report audio/* loosely). */
const BY_EXT: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm' };
const OK_MIME = new Set(['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg', 'audio/webm']);

/** The upload type for a song, or null when PingUp can't post that kind of file (wav, flac, …). */
export function songMime(fileName: string, reported?: string | null): string | null {
  const m = (reported ?? '').toLowerCase().split(';')[0].trim();
  if (m === 'audio/mp3') return 'audio/mpeg';
  if (OK_MIME.has(m)) return m;
  const ext = fileName.toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1];
  return (ext && BY_EXT[ext]) || null;
}

/** "Arijit Singh - Tum Hi Ho.mp3" → { title: 'Tum Hi Ho', artist: 'Arijit Singh' }; strips track numbers and "(Official Audio)". */
export function songFromFileName(fileName: string): { title: string; artist?: string } {
  let base = fileName.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ');
  base = base.replace(/\s*[([](official|lyrics?|audio|video|hd|hq|full song)[^)\]]*[)\]]/gi, '').trim();
  base = base.replace(/^\d{1,3}\s*[-.)]\s*/, '').trim();
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2 && parts[0] && parts[1]) return { artist: parts[0].trim().slice(0, 120), title: parts.slice(1).join(' - ').trim().slice(0, 120) };
  return { title: (base || 'Untitled song').slice(0, 120) };
}

/** Keep the chosen part inside the song: start ≥ 0 and start + clip ≤ length. */
export function clampStart(startSec: number, songSec: number | undefined, clipSec: number): number {
  if (!songSec || songSec <= clipSec) return 0;
  return Math.max(0, Math.min(songSec - clipSec, startSec));
}

/** 3:04 */
export const songTime = (sec?: number) => (sec == null ? '' : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
