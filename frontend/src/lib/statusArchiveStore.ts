/** The phone's status archive (lib/storage/statusArchive.ts) wired to expo-file-system, the signed-in account and the
 *  "Save status to archive" setting. Everything here is best-effort: posting never fails because of it. */
import { useEffect, useState } from 'react';
import { Directory, File, Paths } from 'expo-file-system';
import { api } from '@/services/api';
import type { ArchiveSource } from '@/lib/statusHooks';
import { getCatalog, getSqlDb, log, storageSupported } from '@/lib/storage/expo';
import { ROOT_NAME } from '@/lib/storage/paths';
import { ARCHIVE_DIR, createStatusArchive, type ArchivedStatus, type ArchiveFiles, type StatusArchive } from '@/lib/storage/statusArchive';

export type { ArchivedStatus } from '@/lib/storage/statusArchive';

const fileAt = (rel: string) => new File(new Directory(Paths.document, ROOT_NAME), ...rel.split('/'));
const expoArchiveFiles: ArchiveFiles = {
  async copyIn(src, rel) {
    const dir = new Directory(Paths.document, ROOT_NAME, ARCHIVE_DIR);
    if (!dir.exists) dir.create({ intermediates: true });
    const dest = fileAt(rel);
    if (dest.exists) dest.delete();
    await new File(src).copy(dest);
  },
  async remove(rel) {
    const f = fileAt(rel);
    if (f.exists) f.delete();
  },
  uriOf: (rel) => fileAt(rel).uri,
};

let archive: StatusArchive | undefined;
const store = () => (archive ??= createStatusArchive(getSqlDb(), expoArchiveFiles));
const owner = async () => (storageSupported ? await api.currentUserId().catch(() => undefined) : undefined);

let version = 0;
const subs = new Set<() => void>();
const changed = () => { version++; subs.forEach((s) => s()); };

/** Per account; on unless turned off. */
const prefKey = (me: string) => `status.archive.${me}`;
export async function archiveEnabled(): Promise<boolean> {
  const me = await owner();
  if (!me) return false;
  return (await getCatalog().getPref(prefKey(me)).catch(() => undefined)) !== '0';
}
export async function setArchiveEnabled(on: boolean): Promise<void> {
  const me = await owner();
  if (me) await getCatalog().setPref(prefKey(me), on ? '1' : '0');
}

/** Called once a status is posted (or scheduled for `at`). */
export async function archivePosted(src: ArchiveSource, at: number): Promise<void> {
  try {
    if (!(await archiveEnabled())) return;
    const me = (await owner())!;
    const { uri, mimeType, overlayUri, music, clientId, ...rest } = src;
    await store().add(me, {
      ...rest, id: clientId, at,
      mediaMime: uri ? mimeType : undefined,
      music: music ? { mimeType: music.mimeType, title: music.title, artist: music.artist, startSec: music.startSec, durationSec: music.durationSec } : undefined,
    }, { media: uri, overlay: overlayUri, music: music?.uri });
    changed();
  } catch (e) {
    log.warn('status_archive_failed', { err: e });
  }
}

export const statusArchive = {
  async list(now: number): Promise<ArchivedStatus[]> {
    const me = await owner();
    return me ? store().list(me, now) : [];
  },
  async remove(id: string): Promise<void> {
    const me = await owner();
    if (me && (await store().remove(me, id))) changed();
  },
  async clear(): Promise<number> {
    const me = await owner();
    const n = me ? await store().clear(me) : 0;
    changed();
    return n;
  },
  async setAt(id: string, at: number): Promise<void> {
    const me = await owner();
    if (me) { await store().setAt(me, id, at); changed(); }
  },
  uriOf: (rel: string) => store().uriOf(rel),
  /** A throw-away copy to post again (posting may move or clean up its file; the archive keeps its own). */
  async copyOut(rel: string): Promise<string> {
    const dir = new Directory(Paths.cache, 'status-reshare');
    if (!dir.exists) dir.create({ intermediates: true });
    const dest = new File(dir, `${Date.now().toString(36)}-${rel.split('/').pop()}`);
    await fileAt(rel).copy(dest);
    return dest.uri;
  },
};

/** Re-renders when the archive changes. */
export function useArchiveVersion(): number {
  const [v, setV] = useState(version);
  useEffect(() => {
    const on = () => setV(version);
    subs.add(on);
    return () => { subs.delete(on); };
  }, []);
  return v;
}
