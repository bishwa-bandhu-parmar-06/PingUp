import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { createLogger, type LogSink } from '@/lib/logger';
import { createCatalog, type SqlDb } from './catalog';
import { createMediaStore, type FileStore, type MediaStore } from './mediaStore';
import { FOLDERS, ROOT_NAME } from './paths';
import { recordUsage } from '@/lib/dataSettingsCore';

/**
 * The real thing: PingUp/ inside the app's private document directory (expo-file-system) and a
 * local SQLite catalogue (expo-sqlite). Both ship in Expo Go and in development builds.
 * Web has no private file system here → storage features are simply off.
 */
export const storageSupported = Platform.OS === 'ios' || Platform.OS === 'android';

const root = () => new Directory(Paths.document, ROOT_NAME);
const fileAt = (rel: string) => new File(root(), ...rel.split('/'));

export const expoFiles: FileStore = {
  get rootUri() { return root().uri.replace(/\/+$/, ''); },
  async ensureFolders() {
    for (const rel of Object.values(FOLDERS)) {
      const d = new Directory(root(), ...rel.split('/'));
      if (!d.exists) d.create({ intermediates: true });
    }
  },
  uriOf: (rel) => fileAt(rel).uri,
  async copyIn(src, rel) {
    const dest = fileAt(rel);
    await new File(src).copy(dest);
    return { size: dest.size };
  },
  async moveIn(src, rel) {
    const dest = fileAt(rel);
    await new File(src).move(dest);
    return { size: dest.size };
  },
  async download(url, rel) {
    const dest = fileAt(rel);
    const f = await File.downloadFileAsync(url, dest);
    recordUsage('media', 0, f.size);
    return { size: f.size };
  },
  async remove(rel) {
    const f = fileAt(rel);
    if (f.exists) f.delete();
  },
  async rename(rel, newRel) {
    fileAt(rel).rename(newRel.split('/').pop()!);
  },
  exists: (rel) => fileAt(rel).exists,
  async readBytes(rel) {
    return fileAt(rel).bytes();
  },
  async writeBytes(rel, bytes) {
    const f = fileAt(rel);
    if (!f.exists) f.create();
    await f.write(bytes);
    return { size: bytes.length };
  },
  list(folderRel) {
    const d = new Directory(root(), ...folderRel.split('/'));
    if (!d.exists) return [];
    return d.list().filter((x): x is File => x instanceof File).map((f) => ({ name: f.name, size: f.size }));
  },
};

const logsDir = () => new Directory(root(), ...FOLDERS.logs.split('/'));
export const expoLogSink: LogSink = {
  async append(name, line) {
    const dir = logsDir();
    if (!dir.exists) dir.create({ intermediates: true });
    const f = new File(dir, name);
    if (!f.exists) f.create();
    await f.write(line, { append: true });
  },
  list() {
    const dir = logsDir();
    return dir.exists ? dir.list().filter((x): x is File => x instanceof File).map((f) => ({ name: f.name, size: f.size })) : [];
  },
  async remove(name) {
    const f = new File(logsDir(), name);
    if (f.exists) f.delete();
  },
  read: (name) => new File(logsDir(), name).text(),
  uriOf: (name) => new File(logsDir(), name).uri,
};

/** expo-sqlite opened on first use (the catalogue's own init creates the tables). */
let sqlDb: SqlDb | undefined;
/** The app's one SQLite database (media catalogue, message history, sealed E2EE keys). */
export const getSqlDb = () => (sqlDb ??= lazyDb());
function lazyDb(): SqlDb {
  let db: Promise<SQLiteDatabase> | undefined;
  const get = () => (db ??= openDatabaseAsync('pingup.db'));
  return {
    execAsync: async (sql) => (await get()).execAsync(sql),
    runAsync: async (sql, p) => (await get()).runAsync(sql, p),
    getAllAsync: async (sql, p) => (await get()).getAllAsync(sql, p),
    getFirstAsync: async (sql, p) => (await get()).getFirstAsync(sql, p),
  };
}

/** App-wide diagnostics logger (console mirror in development only). */
export const log = createLogger({ sink: storageSupported ? expoLogSink : undefined, mirror: __DEV__ ? (l) => console.log(l) : undefined });

let store: MediaStore | undefined;
let catalog: ReturnType<typeof createCatalog> | undefined;
let ack: (messageId: string) => void = () => {};
/** The live sync layer plugs in its ACK sender ("media:downloaded"). */
export const setMediaAck = (fn: (messageId: string) => void) => { ack = fn; };

export function getCatalog() {
  return (catalog ??= createCatalog(getSqlDb()));
}
/** The phone's media store (undefined on web). */
export function getMediaStore(): MediaStore | undefined {
  if (!storageSupported) return undefined;
  if (!store) {
    store = createMediaStore({ files: expoFiles, catalog: getCatalog(), ack: (id) => ack(id) });
    void store.hydrate().catch((e) => log.error('storage_init_failed', { err: e }));
  }
  return store;
}

let crashHooked = false;
/** Uncaught JS errors → the diagnostics log (then the default handler runs as before). */
export function installCrashLogging() {
  if (crashHooked || typeof ErrorUtils === 'undefined') return;
  crashHooked = true;
  const prev = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    log.error(isFatal ? 'js_fatal' : 'js_error', { err: error });
    prev(error, isFatal);
  });
}
