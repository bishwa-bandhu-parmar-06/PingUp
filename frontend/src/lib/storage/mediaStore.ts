import { joinBlob } from '@/lib/e2ee/media';
import type { Catalog, MediaRow, RecordingRow } from './catalog';
import { FOLDERS, type FolderKey, isInsidePingUp, isLogFile, mediaFileName, relPath, safeFileName } from './paths';

/** File operations inside the PingUp root (expo-file-system in the app, node:fs in tests). */
export interface FileStore {
  rootUri: string;
  ensureFolders(): Promise<void>;
  uriOf(rel: string): string;
  /** copy a file from anywhere (picker / camera / recorder cache) into the PingUp folder */
  copyIn(srcUri: string, rel: string): Promise<{ size: number }>;
  moveIn(srcUri: string, rel: string): Promise<{ size: number }>;
  download(url: string, rel: string): Promise<{ size: number }>;
  remove(rel: string): Promise<void>;
  rename(rel: string, newRel: string): Promise<void>;
  exists(rel: string): boolean;
  list(folderRel: string): { name: string; size: number }[];
  /** E2EE attachments: read / overwrite a file's bytes (decrypting a downloaded blob in place) */
  readBytes?(rel: string): Promise<Uint8Array>;
  writeBytes?(rel: string, bytes: Uint8Array): Promise<{ size: number }>;
}

export interface MediaRef { id?: string; clientId?: string; url?: string }
export type Usage = Record<'sent' | 'received' | 'recordings' | 'logs', { bytes: number; count: number }> & { total: number };

/** Chat files on the phone (PingUp/Media and PingUp/Recordings), catalogued in SQLite. Never written to the public
 *  Gallery. */
/** Longest a single download may take before it's abandoned (retried when the chat is opened again). */
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error('download_timeout')), ms); })]).finally(() => clearTimeout(t));
}

export function createMediaStore(deps: { files: FileStore; catalog: Catalog; ack?: (messageId: string) => void; now?: () => number }) {
  const { files, catalog } = deps;
  const now = deps.now ?? Date.now;
  // message id / client id / url → file uri, for synchronous rendering
  const byKey = new Map<string, string>();
  const inflight = new Map<string, Promise<string | undefined>>();
  /** downloads that were stopped (✕, chat cleared): their result is thrown away, nothing is decrypted, saved or ACKed */
  const cancelled = new WeakSet<object>();
  /** which download owns `inflight[key]` (a cancelled one finishing late mustn't remove its successor) */
  const inflightToken = new Map<string, { chatId: string }>();
  const listeners = new Set<() => void>();
  let version = 0;
  const changed = () => { version++; for (const l of listeners) l(); };
  const link = (r: Pick<MediaRow, 'message_id' | 'client_id' | 'url' | 'rel_path'>) => {
    const uri = files.uriOf(r.rel_path);
    if (r.message_id) byKey.set(`m:${r.message_id}`, uri);
    if (r.client_id) byKey.set(`c:${r.client_id}`, uri);
    if (r.url) byKey.set(`u:${r.url}`, uri);
  };
  const unlink = (r: Pick<MediaRow, 'message_id' | 'client_id' | 'url'>) => {
    if (r.message_id) byKey.delete(`m:${r.message_id}`);
    if (r.client_id) byKey.delete(`c:${r.client_id}`);
    if (r.url) byKey.delete(`u:${r.url}`);
  };
  const guard = (rel: string) => {
    if (!isInsidePingUp(files.uriOf(rel), files.rootUri)) throw new Error('path_outside_pingup');
    return rel;
  };
  const uniqueRel = (folder: FolderKey, name: string) => {
    let rel = relPath(folder, name);
    for (let i = 1; files.exists(rel) && i < 1000; i++) {
      const dot = name.lastIndexOf('.');
      rel = relPath(folder, dot > 0 ? `${name.slice(0, dot)}-${i}${name.slice(dot)}` : `${name}-${i}`);
    }
    return guard(rel);
  };

  function cancelReceive(messageId: string) {
    const token = inflightToken.get(messageId);
    if (!token) return;
    cancelled.add(token);
    inflight.delete(messageId);
    inflightToken.delete(messageId);
  }

  return {
    rootUri: files.rootUri,
    /** load the catalogue (call once at start-up) */
    async hydrate() {
      await files.ensureFolders();
      for (const r of await catalog.allLinks()) link(r);
      changed();
    },
    /** the PingUp folder and the catalogue were erased (log out and clear data): start again, empty */
    async reset() {
      for (const id of [...inflightToken.keys()]) cancelReceive(id);
      byKey.clear();
      await files.ensureFolders();
      changed();
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    version: () => version,

    /** The phone's copy of a message's file, if we have one (by server id, client id, then URL). */
    localUri(m: MediaRef): string | undefined {
      return (m.id && byKey.get(`m:${m.id}`)) || (m.clientId && byKey.get(`c:${m.clientId}`)) || (m.url && byKey.get(`u:${m.url}`)) || undefined;
    },

    /** Sending: keep my own copy in Media/Sent (the picker's cache file may be cleaned up by the OS). */
    async saveSent(input: { clientId: string; chatId: string; localUri: string; mimeType: string; fileName?: string }): Promise<string> {
      const existing = byKey.get(`c:${input.clientId}`);
      if (existing) return existing;
      if (isInsidePingUp(input.localUri, files.rootUri)) {
        // already ours (e.g. a recording), unless it belongs to another message (forwarded): that one may be deleted
        const own = decodeURIComponent(input.localUri).slice(decodeURIComponent(files.rootUri).length).replace(/^\/+/, '');
        if (!(await catalog.byPath(own))) {
          const row = { message_id: null, client_id: input.clientId, chat_id: input.chatId, url: null, folder: 'sent' as const, rel_path: own, mime_type: input.mimeType, file_name: input.fileName ? safeFileName(input.fileName) : null, size: files.list(FOLDERS.sent).find((f) => own === `${FOLDERS.sent}/${f.name}`)?.size ?? 0, status: 'local' as const, created_at: now() };
          await catalog.addMedia(row);
          link(row);
          return input.localUri;
        }
      }
      const rel = uniqueRel('sent', mediaFileName(input.clientId, input.mimeType));
      const { size } = await files.copyIn(input.localUri, rel);
      const row = { message_id: null, client_id: input.clientId, chat_id: input.chatId, url: null, folder: 'sent' as const, rel_path: rel, mime_type: input.mimeType, file_name: input.fileName ? safeFileName(input.fileName) : null, size, status: 'local' as const, created_at: now() };
      await catalog.addMedia(row);
      link(row);
      changed();
      return files.uriOf(rel);
    },
    /** The server accepted it: remember its id and URL (forwarded copies are then found by URL). */
    async linkSent(clientId: string, messageId: string, url?: string) {
      const row = await catalog.byClient(clientId);
      if (!row) return;
      await catalog.patchMedia(row.id, { message_id: messageId, ...(url ? { url } : {}) });
      link({ ...row, message_id: messageId, url: url ?? row.url });
    },

    /** Receiving: download into Media/Received once (concurrent calls share the download), record it, ACK it.
     *  Expired files (the cloud copy is gone) resolve to undefined. */
    ensureReceived(input: { messageId: string; chatId: string; url: string; mimeType: string; fileName?: string; expired?: boolean; moreUrls?: string[]; decrypt?: (blob: Uint8Array) => Uint8Array }): Promise<string | undefined> {
      const have = byKey.get(`m:${input.messageId}`) ?? byKey.get(`u:${input.url}`);
      if (have) {
        if (!byKey.has(`m:${input.messageId}`)) { byKey.set(`m:${input.messageId}`, have); deps.ack?.(input.messageId); }
        return Promise.resolve(have);
      }
      if (input.expired) return Promise.resolve(undefined);
      const key = input.messageId;
      const running = inflight.get(key);
      if (running) return running;
      const token = { chatId: input.chatId };
      const p = (async () => {
        const rel = uniqueRel('received', mediaFileName(input.messageId, input.mimeType));
        /** a big encrypted file comes in several downloads: the ones after the first */
        const partRels = (input.moreUrls ?? []).map((_, i) => `${rel}.part${i + 1}`);
        try {
          // a stalled download (network switch) must give up so the next attempt can start
          let { size } = await withTimeout(files.download(input.url, rel), DOWNLOAD_TIMEOUT_MS);
          // ✕ pressed meanwhile (expo's download can't be aborted mid-way): drop the file, keep the ↓
          if (cancelled.has(token)) throw new Error('cancelled');
          if (input.decrypt) {
            // end-to-end encrypted: verify + decrypt the .enc blob, keep only the plaintext here
            if (!files.readBytes || !files.writeBytes) throw new Error('decrypt_unsupported');
            const blobs = [await files.readBytes(rel)];
            for (const [i, part] of partRels.entries()) {
              await withTimeout(files.download(input.moreUrls![i], part), DOWNLOAD_TIMEOUT_MS);
              if (cancelled.has(token)) throw new Error('cancelled');
              blobs.push(await files.readBytes(part));
            }
            ({ size } = await files.writeBytes(rel, input.decrypt(joinBlob(blobs))));
            if (cancelled.has(token)) throw new Error('cancelled');
          }
          const row = { message_id: input.messageId, client_id: null, chat_id: input.chatId, url: input.url, folder: 'received' as const, rel_path: rel, mime_type: input.mimeType, file_name: input.fileName ? safeFileName(input.fileName) : null, size, status: 'done' as const, created_at: now() };
          const rowId = await catalog.addMedia(row);
          if (cancelled.has(token)) {
            await catalog.removeMedia(rowId);
            throw new Error('cancelled');
          }
          link(row);
          deps.ack?.(input.messageId);
          changed();
          return files.uriOf(rel);
        } catch {
          await files.remove(rel).catch(() => {});
          return undefined;
        } finally {
          for (const part of partRels) if (files.exists(part)) await files.remove(part).catch(() => {});
          if (inflightToken.get(key) === token) { inflight.delete(key); inflightToken.delete(key); }
        }
      })();
      inflight.set(key, p);
      inflightToken.set(key, token);
      return p;
    },

    /** ✕ on a downloading bubble: the running download's result is discarded (not decrypted, saved or ACKed) and a
     *  later ↓ starts a fresh download straight away. */
    cancelReceive,

    /** "Delete for everyone" / "Delete for me": the phone's copy goes too. */
    /** Disappearing messages: delete the phone's copy of each expired message (received by id, sent by client id). */
    async removeForMessages(refs: { id: string; clientId?: string }[]) {
      let removed = 0;
      for (const r of refs) cancelReceive(r.id);
      for (const r of refs) {
        const row = (await catalog.byMessage(r.id)) ?? (await catalog.byClient(r.clientId ?? r.id));
        byKey.delete(`m:${r.id}`);
        if (!row) continue;
        await files.remove(guard(row.rel_path)).catch(() => {});
        await catalog.removeMedia(row.id);
        unlink(row);
        removed++;
      }
      if (removed) changed();
      return removed;
    },
    /** A cleared or deleted chat: its files go too, except those of the messages in `keep` (starred ones). */
    async removeForChat(chatId: string, keep: { id: string; clientId?: string }[] = []) {
      const kept = new Set(keep.flatMap((m) => [m.id, m.clientId]).filter(Boolean));
      for (const [id, t] of [...inflightToken]) if (t.chatId === chatId && !kept.has(id)) cancelReceive(id);
      let removed = 0;
      for (const row of await catalog.byChat(chatId)) {
        if (kept.has(row.message_id ?? undefined) || kept.has(row.client_id ?? undefined)) continue;
        await files.remove(guard(row.rel_path)).catch(() => {});
        await catalog.removeMedia(row.id);
        unlink(row);
        removed++;
      }
      if (removed) changed();
      return removed;
    },
    async removeForMessage(messageId: string) {
      cancelReceive(messageId);
      const row = await catalog.byMessage(messageId);
      byKey.delete(`m:${messageId}`);
      if (!row) return false;
      await files.remove(guard(row.rel_path)).catch(() => {});
      await catalog.removeMedia(row.id);
      unlink(row);
      changed();
      return true;
    },

    /* ---------------- Storage & Data ---------------- */
    async usage(): Promise<Usage> {
      const sum = (list: { size: number }[]) => ({ bytes: list.reduce((a, f) => a + f.size, 0), count: list.length });
      const u = {
        sent: sum(files.list(FOLDERS.sent)),
        received: sum(files.list(FOLDERS.received)),
        recordings: sum(files.list(FOLDERS.recordings)),
        logs: sum(files.list(FOLDERS.logs).filter((f) => isLogFile(f.name))),
      };
      return { ...u, total: u.sent.bytes + u.received.bytes + u.recordings.bytes + u.logs.bytes };
    },
    listMedia: (folder?: 'sent' | 'received') => catalog.listMedia(folder),
    async deleteMedia(id: number) {
      const row = await catalog.byId(id);
      if (!row) return false;
      await files.remove(guard(row.rel_path)).catch(() => {});
      await catalog.removeMedia(id);
      unlink(row);
      changed();
      return true;
    },

    /* ---------------- call recordings ---------------- */
    async saveRecording(input: { tempUri: string; callId?: string; title: string; peerName?: string; media: 'voice' | 'video'; durationSec: number; mimeType: string }): Promise<RecordingRow> {
      const d = new Date(now());
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
      const rel = uniqueRel('recordings', `call-${stamp}.${input.mimeType === 'audio/mp4' ? 'm4a' : mediaFileName('x', input.mimeType).split('.').pop()}`);
      const { size } = await files.moveIn(input.tempUri, rel);
      const row = { call_id: input.callId ?? null, title: safeFileName(input.title, 'Call recording'), peer_name: input.peerName ?? null, media: input.media, rel_path: rel, mime_type: input.mimeType, size, duration_sec: Math.max(0, Math.round(input.durationSec)), created_at: now() };
      const id = await catalog.addRecording(row);
      changed();
      return { id, ...row };
    },
    listRecordings: () => catalog.listRecordings(),
    recordingUri: (r: Pick<RecordingRow, 'rel_path'>) => files.uriOf(guard(r.rel_path)),
    async renameRecording(id: number, title: string) {
      const t = safeFileName(title.trim(), '');
      if (!t) return false;
      const ok = await catalog.renameRecording(id, t.slice(0, 60));
      changed();
      return ok;
    },
    async deleteRecording(id: number) {
      const r = await catalog.recording(id);
      if (!r) return false;
      await files.remove(guard(r.rel_path)).catch(() => {});
      await catalog.removeRecording(id);
      changed();
      return true;
    },
  };
}
export type MediaStore = ReturnType<typeof createMediaStore>;
