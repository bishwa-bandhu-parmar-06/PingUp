import type { FolderKey } from './paths';

export interface SqlStmt { sql: string; params: (string | number | null)[] }

/** The subset of expo-sqlite's async API we use (node:sqlite is adapted to it in tests). */
export interface SqlDb {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: (string | number | null)[]): Promise<{ changes: number; lastInsertRowId: number }>;
  getAllAsync<T>(sql: string, params: (string | number | null)[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params: (string | number | null)[]): Promise<T | null>;
  /** all of these or none (see sqlBatch.ts) */
  batch?(stmts: SqlStmt[]): Promise<void>;
}

export type MediaStatus = 'local' | 'downloading' | 'done' | 'failed';
export interface MediaRow {
  id: number;
  message_id: string | null;
  client_id: string | null;
  chat_id: string | null;
  url: string | null;
  folder: FolderKey;
  rel_path: string;
  mime_type: string;
  file_name: string | null;
  size: number;
  status: MediaStatus;
  created_at: number;
}
export interface RecordingRow {
  id: number;
  call_id: string | null;
  title: string;
  peer_name: string | null;
  media: 'voice' | 'video';
  rel_path: string;
  mime_type: string;
  size: number;
  duration_sec: number;
  created_at: number;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS media_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT, client_id TEXT, chat_id TEXT, url TEXT,
  folder TEXT NOT NULL, rel_path TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL, file_name TEXT, size INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_files_message ON media_files(message_id);
CREATE INDEX IF NOT EXISTS media_files_client ON media_files(client_id);
CREATE INDEX IF NOT EXISTS media_files_url ON media_files(url);
CREATE TABLE IF NOT EXISTS recordings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id TEXT, title TEXT NOT NULL, peer_name TEXT, media TEXT NOT NULL,
  rel_path TEXT NOT NULL UNIQUE, mime_type TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
  duration_sec INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS prefs (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

/** Local catalogue of every file in the PingUp folder: which message it belongs to, where it is, its size / type
 *  and download state. Plain SQL over an injected database. */
export function createCatalog(db: SqlDb) {
  let ready: Promise<void> | undefined;
  const init = () => (ready ??= db.execAsync(SCHEMA));
  const q = async <T>(sql: string, p: (string | number | null)[] = []) => { await init(); return db.getAllAsync<T>(sql, p); };
  const one = async <T>(sql: string, p: (string | number | null)[] = []) => { await init(); return db.getFirstAsync<T>(sql, p); };
  const run = async (sql: string, p: (string | number | null)[] = []) => { await init(); return db.runAsync(sql, p); };

  return {
    init,
    async addMedia(r: Omit<MediaRow, 'id'>): Promise<number> {
      const res = await run(
        `INSERT INTO media_files (message_id, client_id, chat_id, url, folder, rel_path, mime_type, file_name, size, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(rel_path) DO UPDATE SET message_id = excluded.message_id, client_id = excluded.client_id, chat_id = excluded.chat_id,
           url = excluded.url, mime_type = excluded.mime_type, file_name = excluded.file_name, size = excluded.size, status = excluded.status`,
        [r.message_id, r.client_id, r.chat_id, r.url, r.folder, r.rel_path, r.mime_type, r.file_name, r.size, r.status, r.created_at],
      );
      return res.lastInsertRowId;
    },
    patchMedia: (id: number, p: Partial<Pick<MediaRow, 'message_id' | 'url' | 'size' | 'status'>>) => {
      const keys = Object.keys(p) as (keyof typeof p)[];
      if (!keys.length) return Promise.resolve();
      return run(`UPDATE media_files SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => p[k] ?? null), id]).then(() => undefined);
    },
    byMessage: (messageId: string) => one<MediaRow>(`SELECT * FROM media_files WHERE message_id = ? ORDER BY id DESC LIMIT 1`, [messageId]),
    byClient: (clientId: string) => one<MediaRow>(`SELECT * FROM media_files WHERE client_id = ? ORDER BY id DESC LIMIT 1`, [clientId]),
    /** a file we already have for this URL (forwarded copies share the stored file) */
    byUrl: (url: string) => one<MediaRow>(`SELECT * FROM media_files WHERE url = ? AND status IN ('local', 'done') ORDER BY id DESC LIMIT 1`, [url]),
    byId: (id: number) => one<MediaRow>(`SELECT * FROM media_files WHERE id = ?`, [id]),
    byPath: (rel: string) => one<MediaRow>(`SELECT * FROM media_files WHERE rel_path = ?`, [rel]),
    byChat: (chatId: string) => q<MediaRow>(`SELECT * FROM media_files WHERE chat_id = ?`, [chatId]),
    listMedia: (folder?: FolderKey) =>
      folder ? q<MediaRow>(`SELECT * FROM media_files WHERE folder = ? ORDER BY created_at DESC`, [folder]) : q<MediaRow>(`SELECT * FROM media_files ORDER BY created_at DESC`),
    removeMedia: (id: number) => run(`DELETE FROM media_files WHERE id = ?`, [id]).then(() => undefined),
    /** message id → stored path, for rendering from the phone instead of the network */
    allLinks: () => q<{ message_id: string | null; client_id: string | null; url: string | null; rel_path: string }>(`SELECT message_id, client_id, url, rel_path FROM media_files WHERE status IN ('local', 'done')`),

    addRecording: async (r: Omit<RecordingRow, 'id'>) =>
      (await run(
        `INSERT INTO recordings (call_id, title, peer_name, media, rel_path, mime_type, size, duration_sec, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [r.call_id, r.title, r.peer_name, r.media, r.rel_path, r.mime_type, r.size, r.duration_sec, r.created_at],
      )).lastInsertRowId,
    listRecordings: () => q<RecordingRow>(`SELECT * FROM recordings ORDER BY created_at DESC`),
    recording: (id: number) => one<RecordingRow>(`SELECT * FROM recordings WHERE id = ?`, [id]),
    renameRecording: (id: number, title: string) => run(`UPDATE recordings SET title = ? WHERE id = ?`, [title, id]).then((r) => r.changes > 0),
    removeRecording: (id: number) => run(`DELETE FROM recordings WHERE id = ?`, [id]).then(() => undefined),

    getPref: async (k: string) => (await one<{ v: string }>(`SELECT v FROM prefs WHERE k = ?`, [k]))?.v,
    setPref: (k: string, v: string) => run(`INSERT INTO prefs (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, [k, v]).then(() => undefined),
  };
}
export type Catalog = ReturnType<typeof createCatalog>;
