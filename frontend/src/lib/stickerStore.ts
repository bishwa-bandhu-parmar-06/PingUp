/** Sticker packs on this phone: pictures under PingUp/stickers/<pack>/, the list in the message database.
 *  Backed up with the chats only while every pack together is ≤ 3 MB (see BACKUP_STICKER_BYTES). */
import { Directory, File, Paths } from 'expo-file-system';
import { requireOptionalNativeModule } from 'expo';
import { t } from '@/i18n/core';
import { getMessageDb } from '@/lib/e2ee/device';
import { storageSupported } from '@/lib/storage/expo';
import { ROOT_NAME } from '@/lib/storage/paths';
import { createLocalStore, useLocalStore } from './localExtras';
import {
  canAdd, cleanPackName, fitsBackup, MAX_PER_PACK, MAX_STICKER_BYTES, packFileName, parsePackFile, parsePacks, sniffMime, STICKER_PX,
  type PackFile, type Sticker, type StickerMime, type StickerPack,
} from './stickers';

const db = () => (storageSupported ? getMessageDb() : null);
export const stickerPacks = createLocalStore<StickerPack[]>('stickers', parsePacks, [], db);
/** pictures for the backup: { packId: { stickerId: base64 } }, kept only while small */
const backupData = createLocalStore<Record<string, Record<string, string>> | null>('stickers.data', (r) => (r && typeof r === 'object' ? (r as Record<string, Record<string, string>>) : null), null, db);
export const useStickerPacks = () => useLocalStore(stickerPacks);

const packDir = (packId: string) => new Directory(Paths.document, ROOT_NAME, 'stickers', packId);
export const stickerUri = (packId: string, s: Sticker) => new File(packDir(packId), s.file).uri;
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

async function writeSticker(packId: string, id: string, mime: StickerMime, data: Uint8Array | string): Promise<Sticker> {
  const dir = packDir(packId);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const file = `${id}.${mime.split('/')[1]}`;
  const f = new File(dir, file);
  if (f.exists) f.delete();
  f.create();
  if (typeof data === 'string') f.write(data, { encoding: 'base64' });
  else f.write(data);
  return { id, mime, file, size: f.size ?? 0 };
}

/** keep the backup copy in step (or drop it once the packs grew too big) */
async function refreshBackup(packs: StickerPack[]) {
  if (!fitsBackup(packs)) return void backupData.set(null);
  const out: Record<string, Record<string, string>> = {};
  for (const p of packs) {
    out[p.id] = {};
    for (const s of p.stickers) {
      const f = new File(packDir(p.id), s.file);
      if (f.exists) out[p.id][s.id] = await f.base64();
    }
  }
  await backupData.set(out);
}

/** After a backup restore the list comes back first: write the pictures again from the backup copy. */
export async function restoreStickerFiles(): Promise<void> {
  const packs = await stickerPacks.loaded();
  const data = await backupData.loaded();
  if (!data) return;
  for (const p of packs) {
    for (const s of p.stickers) {
      const b64 = data[p.id]?.[s.id];
      if (b64 && !new File(packDir(p.id), s.file).exists) await writeSticker(p.id, s.id, s.mime, b64).catch(() => undefined);
    }
  }
}

type Manip = typeof import('expo-image-manipulator');
function manipulator(): Manip | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return requireOptionalNativeModule('ExpoImageManipulator') ? (require('expo-image-manipulator') as Manip) : null;
  } catch {
    return null;
  }
}

/** A picked (already square-cropped) picture → 512 × 512 WebP small enough for a sticker. */
export async function makeSticker(uri: string): Promise<{ bytes: Uint8Array; mime: StickerMime }> {
  const lib = manipulator();
  if (!lib) throw new Error(t('msgExtras.stickersNeedUpdate'));
  for (const compress of [0.85, 0.7, 0.5, 0.35]) {
    const ctx = lib.ImageManipulator.manipulate(uri);
    ctx.resize({ width: STICKER_PX, height: STICKER_PX });
    const out = await (await ctx.renderAsync()).saveAsync({ format: lib.SaveFormat.WEBP, compress });
    const f = new File(out.uri);
    const bytes = await f.bytes();
    try { f.delete(); } catch { /* cache */ }
    if (bytes.length <= MAX_STICKER_BYTES) return { bytes, mime: 'image/webp' };
  }
  throw new Error(t('msgExtras.tooDetailed'));
}

export async function createPack(name: string, picked: string[]): Promise<StickerPack> {
  const clean = cleanPackName(name);
  if (!clean) throw new Error(t('msgExtras.packNeedsName'));
  if (!picked.length) throw new Error(t('msgExtras.addOnePicture'));
  const packs = await stickerPacks.loaded();
  if (canAdd(packs, '') === 'full') throw new Error(t('msgExtras.tooManyPacks'));
  const id = newId();
  const stickers: Sticker[] = [];
  for (const uri of picked.slice(0, MAX_PER_PACK)) {
    const { bytes, mime } = await makeSticker(uri);
    stickers.push(await writeSticker(id, newId(), mime, bytes));
  }
  const pack: StickerPack = { id, name: clean, createdAt: Date.now(), origin: 'mine', stickers };
  await stickerPacks.set((cur) => [pack, ...cur]);
  void refreshBackup(stickerPacks.get());
  return pack;
}

export async function addToPack(packId: string, picked: string[]): Promise<void> {
  const pack = (await stickerPacks.loaded()).find((p) => p.id === packId);
  if (!pack) return;
  const room = MAX_PER_PACK - pack.stickers.length;
  if (room <= 0) throw new Error(t('msgExtras.packLimit', { max: MAX_PER_PACK }));
  const added: Sticker[] = [];
  for (const uri of picked.slice(0, room)) {
    const { bytes, mime } = await makeSticker(uri);
    added.push(await writeSticker(packId, newId(), mime, bytes));
  }
  await stickerPacks.set((cur) => cur.map((p) => (p.id === packId ? { ...p, stickers: [...p.stickers, ...added] } : p)));
  void refreshBackup(stickerPacks.get());
}

export async function removeSticker(packId: string, stickerId: string) {
  const pack = stickerPacks.get().find((p) => p.id === packId);
  const s = pack?.stickers.find((x) => x.id === stickerId);
  if (!pack || !s) return;
  try { new File(packDir(packId), s.file).delete(); } catch { /* gone */ }
  await stickerPacks.set((cur) => cur.map((p) => (p.id === packId ? { ...p, stickers: p.stickers.filter((x) => x.id !== stickerId) } : p)).filter((p) => p.stickers.length > 0));
  void refreshBackup(stickerPacks.get());
}

export async function deletePack(packId: string) {
  try { const d = packDir(packId); if (d.exists) d.delete(); } catch { /* gone */ }
  await stickerPacks.set((cur) => cur.filter((p) => p.id !== packId));
  void refreshBackup(stickerPacks.get());
}

export async function renamePack(packId: string, name: string) {
  const clean = cleanPackName(name);
  if (!clean) return;
  await stickerPacks.set((cur) => cur.map((p) => (p.id === packId ? { ...p, name: clean } : p)));
}

/** The whole pack as one file to send in a chat (encrypted like any document). */
export async function exportPack(packId: string): Promise<{ uri: string; fileName: string }> {
  const pack = (await stickerPacks.loaded()).find((p) => p.id === packId);
  if (!pack) throw new Error(t('msgExtras.packGone'));
  const file: PackFile = { v: 1, id: pack.id, name: pack.name, stickers: [] };
  for (const s of pack.stickers) {
    const f = new File(packDir(pack.id), s.file);
    if (f.exists) file.stickers.push({ id: s.id, mime: s.mime, data: await f.base64() });
  }
  if (!file.stickers.length) throw new Error(t('msgExtras.packEmpty'));
  const fileName = packFileName(pack.name);
  const out = new File(Paths.cache, `${newId()}-${fileName}`);
  out.create();
  out.write(JSON.stringify(file));
  return { uri: out.uri, fileName };
}

/** Read a received pack file (for the bubble) without adding it. */
export async function readPackFile(uri: string): Promise<PackFile | null> {
  try {
    const f = new File(uri);
    if (!f.exists || (f.size ?? 0) > MAX_PER_PACK * MAX_STICKER_BYTES * 1.4 + 10_000) return null;
    return parsePackFile(await f.text());
  } catch {
    return null;
  }
}

/** "Add pack" from a chat. 'invalid': none of its pictures is what it claims to be (nothing is kept). */
export async function addReceivedPack(p: PackFile): Promise<'added' | 'have' | 'full' | 'invalid'> {
  const packs = await stickerPacks.loaded();
  const can = canAdd(packs, p.id);
  if (can !== 'ok') return can;
  const stickers: Sticker[] = [];
  for (const s of p.stickers) {
    const st = await writeSticker(p.id, s.id, s.mime, s.data);
    // the bytes must still be that picture once on disk; a file that isn't goes again
    const f = new File(packDir(p.id), st.file);
    if (sniffMime(f.bytesSync().subarray(0, 12)) === s.mime) stickers.push(st);
    else try { f.delete(); } catch { /* gone */ }
  }
  if (!stickers.length) {
    try { const d = packDir(p.id); if (d.exists) d.delete(); } catch { /* gone */ }
    return 'invalid';
  }
  await stickerPacks.set((cur) => [{ id: p.id, name: p.name, createdAt: Date.now(), origin: 'added', stickers }, ...cur]);
  void refreshBackup(stickerPacks.get());
  return 'added';
}
