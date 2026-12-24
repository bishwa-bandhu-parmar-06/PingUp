/** Sticker packs: made on this phone from my own pictures, sent as encrypted photos with a "sticker" flag, and shared
 *  whole as an encrypted file others can add. Pure rules here; files and the store are in lib/stickerStore.ts. */
import { t } from '@/i18n/core';

export const STICKER_PX = 512;
export const MAX_PACKS = 30;
export const MAX_PER_PACK = 30;
/** one sticker file (512 px WebP is usually 20–60 KB) */
export const MAX_STICKER_BYTES = 150 * 1024;
/** packs are backed up with their pictures only while all of them together stay this small */
export const BACKUP_STICKER_BYTES = 3 * 1024 * 1024;
export const PACK_MIME = 'application/x-pingup-stickers';
export const PACK_EXT = '.pingupstickers';
export const STICKER_MIMES = ['image/webp', 'image/png', 'image/gif'] as const;
export type StickerMime = (typeof STICKER_MIMES)[number];

export interface Sticker { id: string; mime: StickerMime; /** file name inside the pack folder */ file: string; size: number }
export interface StickerPack { id: string; name: string; createdAt: number; /** made here, or added from a chat */ origin: 'mine' | 'added'; stickers: Sticker[] }
/** the shared file */
export interface PackFile { v: 1; id: string; name: string; stickers: { id: string; mime: StickerMime; data: string }[] }

const ID_RE = /^[A-Za-z0-9_-]{4,40}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function cleanPackName(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}
export const packNameProblem = (raw: string) => (cleanPackName(raw).length < 1 ? t('msgExtras.packNeedsName') : null);

const b64Bytes = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);

/** The first bytes really are that kind of picture (a file can't pretend to be a sticker). */
export function sniffMime(head: Uint8Array): StickerMime | null {
  if (head.length >= 12 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) return 'image/webp';
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
  if (head.length >= 6 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46) return 'image/gif';
  return null;
}
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** the first `n` bytes of base64 data */
export function headOfB64(b64: string, n = 12): Uint8Array {
  const chunk = b64.slice(0, Math.ceil(n / 3) * 4);
  const out: number[] = [];
  for (let i = 0; i < chunk.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => Math.max(0, B64_CHARS.indexOf(chunk[i + k] ?? 'A')));
    out.push((v[0] << 2) | (v[1] >> 4), ((v[1] & 15) << 4) | (v[2] >> 2), ((v[2] & 3) << 6) | v[3]);
  }
  return Uint8Array.from(out.slice(0, n));
}

/** Read a shared pack file. Null = not a pack (or something in it isn't a sticker). */
export function parsePackFile(text: string): PackFile | null {
  if (typeof text !== 'string' || text.length > MAX_PER_PACK * MAX_STICKER_BYTES * 1.4 + 10_000) return null;
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  const p = j as Partial<PackFile>;
  if (!p || p.v !== 1 || typeof p.id !== 'string' || !ID_RE.test(p.id) || typeof p.name !== 'string' || !Array.isArray(p.stickers)) return null;
  const name = cleanPackName(p.name);
  if (!name || !p.stickers.length || p.stickers.length > MAX_PER_PACK) return null;
  const stickers: PackFile['stickers'] = [];
  const seen = new Set<string>();
  for (const s of p.stickers) {
    if (!s || typeof s.id !== 'string' || !ID_RE.test(s.id) || seen.has(s.id) || typeof s.data !== 'string' || !B64_RE.test(s.data)) return null;
    if (b64Bytes(s.data) > MAX_STICKER_BYTES) return null;
    const real = sniffMime(headOfB64(s.data));
    if (!real || !(STICKER_MIMES as readonly string[]).includes(s.mime) || real !== s.mime) return null;
    seen.add(s.id);
    stickers.push({ id: s.id, mime: real, data: s.data });
  }
  return { v: 1, id: p.id, name, stickers };
}

export function packFileName(name: string): string {
  return `${cleanPackName(name).replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/\s+/g, '_') || 'Stickers'}${PACK_EXT}`;
}

/** Add a received pack: a pack I already have (same id) is not added twice. */
export function canAdd(packs: readonly StickerPack[], id: string): 'ok' | 'have' | 'full' {
  if (packs.some((p) => p.id === id)) return 'have';
  return packs.length >= MAX_PACKS ? 'full' : 'ok';
}

/** Do all packs fit in the chat backup? */
export const fitsBackup = (packs: readonly StickerPack[]) => packs.reduce((n, p) => n + p.stickers.reduce((m, s) => m + s.size, 0), 0) <= BACKUP_STICKER_BYTES;

export function parsePacks(raw: unknown): StickerPack[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((p): p is StickerPack => !!p && typeof p.id === 'string' && ID_RE.test(p.id) && typeof p.name === 'string' && Array.isArray(p.stickers)
    && p.stickers.every((s: Sticker) => s && typeof s.id === 'string' && ID_RE.test(s.id) && typeof s.file === 'string' && /^[A-Za-z0-9_-]+\.(webp|png|gif)$/.test(s.file)))
    .slice(0, MAX_PACKS);
}
