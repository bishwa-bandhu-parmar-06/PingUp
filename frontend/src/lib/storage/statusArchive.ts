/** My status archive: my own statuses kept on this phone only (never uploaded, not in the chat backup), so they can
 *  be seen, re-shared or deleted after the 24 hours. Rows per account; files under PingUp/StatusArchive. */
import type { SqlDb } from './catalog';
import { extFor } from './paths';

export const ARCHIVE_DIR = 'StatusArchive';

export interface ArchivedStatus {
  /** the post's clientId */
  id: string;
  kind: 'text' | 'image' | 'video' | 'voice';
  /** when it went (or goes) up; a scheduled one shows once this has passed */
  at: number;
  text?: string;
  caption?: string;
  background?: string;
  font?: string;
  style?: { gradient?: [string, string]; align?: 'center' | 'left' | 'right' };
  durationSec?: number;
  media?: { path: string; mimeType: string };
  overlay?: { path: string };
  music?: { path: string; mimeType: string; title: string; artist?: string; startSec: number; durationSec: number };
}
/** The phone files to copy in (the post's own local files). */
export interface ArchiveSources { media?: string; overlay?: string; music?: string }
export interface ArchiveFiles {
  copyIn(srcUri: string, rel: string): Promise<void>;
  remove(rel: string): Promise<void>;
  uriOf(rel: string): string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS status_archive (
  owner TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (owner, id)
);
CREATE INDEX IF NOT EXISTS status_archive_at ON status_archive(owner, at);
`;

const safe = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'status';
const filesOf = (e: Pick<ArchivedStatus, 'media' | 'overlay' | 'music'>) => [e.media?.path, e.overlay?.path, e.music?.path].filter((p): p is string => !!p);

export function createStatusArchive(db: SqlDb, files: ArchiveFiles) {
  let ready: Promise<void> | undefined;
  const init = () => (ready ??= db.execAsync(SCHEMA));
  const parse = (r: { data: string } | null | undefined): ArchivedStatus | null => {
    if (!r) return null;
    try {
      return JSON.parse(r.data) as ArchivedStatus;
    } catch {
      return null;
    }
  };
  const get = async (owner: string, id: string) => {
    await init();
    return parse(await db.getFirstAsync<{ data: string }>('SELECT data FROM status_archive WHERE owner = ? AND id = ?', [owner, id]));
  };
  const dropFiles = (e: ArchivedStatus) => Promise.all(filesOf(e).map((p) => files.remove(p).catch(() => undefined)));

  return {
    init,
    get,
    /** Copy the post's files in and save it; if a copy fails nothing is kept. Saving the same id again replaces it. */
    async add(owner: string, entry: Omit<ArchivedStatus, 'media' | 'overlay' | 'music'> & { mediaMime?: string; music?: Omit<NonNullable<ArchivedStatus['music']>, 'path'> }, src: ArchiveSources = {}): Promise<ArchivedStatus> {
      await init();
      const { mediaMime, music, ...rest } = entry;
      const base = safe(entry.id);
      const out: ArchivedStatus = { ...rest };
      if (src.media && mediaMime) out.media = { path: `${ARCHIVE_DIR}/${base}.${extFor(mediaMime)}`, mimeType: mediaMime };
      if (src.overlay) out.overlay = { path: `${ARCHIVE_DIR}/${base}-layer.png` };
      if (src.music && music) out.music = { ...music, path: `${ARCHIVE_DIR}/${base}-song.${extFor(music.mimeType)}` };
      const old = await get(owner, entry.id);
      try {
        if (out.media) await files.copyIn(src.media!, out.media.path);
        if (out.overlay) await files.copyIn(src.overlay!, out.overlay.path);
        if (out.music) await files.copyIn(src.music!, out.music.path);
      } catch (e) {
        await dropFiles(out);
        throw e;
      }
      if (old) await Promise.all(filesOf(old).filter((p) => !filesOf(out).includes(p)).map((p) => files.remove(p).catch(() => undefined)));
      await db.runAsync('INSERT INTO status_archive (owner, id, at, data) VALUES (?, ?, ?, ?) ON CONFLICT(owner, id) DO UPDATE SET at = excluded.at, data = excluded.data',
        [owner, entry.id, entry.at, JSON.stringify(out)]);
      return out;
    },
    /** Newest first; statuses scheduled for later stay hidden until their time. */
    async list(owner: string, now: number): Promise<ArchivedStatus[]> {
      await init();
      const rows = await db.getAllAsync<{ data: string }>('SELECT data FROM status_archive WHERE owner = ? AND at <= ? ORDER BY at DESC', [owner, now]);
      return rows.map(parse).filter((e): e is ArchivedStatus => !!e);
    },
    async count(owner: string, now: number): Promise<number> {
      await init();
      return (await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM status_archive WHERE owner = ? AND at <= ?', [owner, now]))?.n ?? 0;
    },
    /** A rescheduled post moves with its new time. */
    async setAt(owner: string, id: string, at: number): Promise<void> {
      const e = await get(owner, id);
      if (!e) return;
      await db.runAsync('UPDATE status_archive SET at = ?, data = ? WHERE owner = ? AND id = ?', [at, JSON.stringify({ ...e, at }), owner, id]);
    },
    async remove(owner: string, id: string): Promise<boolean> {
      const e = await get(owner, id);
      if (!e) return false;
      await dropFiles(e);
      await db.runAsync('DELETE FROM status_archive WHERE owner = ? AND id = ?', [owner, id]);
      return true;
    },
    async clear(owner: string): Promise<number> {
      await init();
      const rows = (await db.getAllAsync<{ data: string }>('SELECT data FROM status_archive WHERE owner = ?', [owner])).map(parse).filter((e): e is ArchivedStatus => !!e);
      for (const e of rows) await dropFiles(e);
      await db.runAsync('DELETE FROM status_archive WHERE owner = ?', [owner]);
      return rows.length;
    },
    uriOf: (rel: string) => files.uriOf(rel),
  };
}
export type StatusArchive = ReturnType<typeof createStatusArchive>;
