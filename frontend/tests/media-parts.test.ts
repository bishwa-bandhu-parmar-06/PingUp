/// <reference types="node" />
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { decryptMedia, encryptMedia, joinBlob, MAX_ENCRYPTED_MEDIA_BYTES, MEDIA_PART_BYTES, splitBlob } from '@/lib/e2ee/media';
import { parsePayload } from '@/lib/e2ee/protocol';
import { createCatalog } from '@/lib/storage/catalog';
import { createMediaStore, type FileStore } from '@/lib/storage/mediaStore';

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31) % 251);

test('a small blob stays one file; a big one is cut and joins back to the same bytes', () => {
  assert.equal(splitBlob(bytes(100), 100).length, 1);
  const blob = bytes(250);
  const parts = splitBlob(blob, 100);
  assert.deepEqual(parts.map((p) => p.length), [100, 100, 50]);
  assert.deepEqual(joinBlob(parts), blob);
});

test('the biggest file fits the server’s 10 files per message, each under Cloudinary’s 10 MB', () => {
  assert.ok(MEDIA_PART_BYTES < 10 * 1024 * 1024);
  assert.ok(Math.ceil((MAX_ENCRYPTED_MEDIA_BYTES + 16) / MEDIA_PART_BYTES) <= 10);
});

test('parts in a message are checked before they are trusted', () => {
  const msg = (parts: unknown) => JSON.stringify({
    t: 'msg', chatId: 'c1', id: 'm1', kind: 'video', at: 1,
    media: { url: 'https://x.test/a.enc', key: 'QUJD', iv: 'QUJD', sha256: 'QUJD', mimeType: 'video/mp4', size: 5, parts },
  });
  assert.ok(parsePayload(msg(undefined)), 'one file, as older apps send');
  assert.ok(parsePayload(msg([{ url: 'https://x.test/b.enc', storageKey: 'k' }])));
  for (const bad of [[], 'x', [null], [{ url: 'file:///etc/passwd' }], Array(10).fill({ url: 'https://x.test/b.enc' })]) assert.equal(parsePayload(msg(bad)), null);
});

/** a phone's folder in memory; `cloud` is what can be downloaded */
function store(cloud: Map<string, Uint8Array>) {
  const disk = new Map<string, Uint8Array>();
  const files: FileStore = {
    rootUri: 'file:///PingUp/', ensureFolders: async () => {}, uriOf: (r) => `file:///PingUp/${r}`,
    copyIn: async () => ({ size: 0 }), moveIn: async () => ({ size: 0 }), rename: async () => {},
    download: async (url, rel) => {
      const b = cloud.get(url);
      if (!b) throw new Error('HTTP 404');
      disk.set(rel, b);
      return { size: b.length };
    },
    remove: async (rel) => { disk.delete(rel); }, exists: (rel) => disk.has(rel), list: () => [],
    readBytes: async (rel) => disk.get(rel)!,
    writeBytes: async (rel, b) => { disk.set(rel, b); return { size: b.length }; },
  };
  const db = new DatabaseSync(':memory:');
  const catalog = createCatalog({
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  });
  const acks: string[] = [];
  return { disk, acks, media: createMediaStore({ files, catalog, ack: (id) => acks.push(id) }) };
}

test('receiving: all parts are joined and decrypted, and only the finished file is kept', async () => {
  const plain = bytes(1000);
  const enc = encryptMedia(plain);
  const urls = ['https://x.test/0', 'https://x.test/1', 'https://x.test/2'];
  const parts = splitBlob(enc.blob, 400);
  const input = { messageId: 'm1', chatId: 'c1', url: urls[0], moreUrls: urls.slice(1), mimeType: 'video/mp4', decrypt: (b: Uint8Array) => decryptMedia(b, enc) };

  const ok = store(new Map(urls.map((u, i) => [u, parts[i]])));
  assert.ok(await ok.media.ensureReceived(input));
  assert.deepEqual([...ok.disk.values()], [plain]);
  assert.deepEqual(ok.acks, ['m1']);

  // a part is missing, or two are swapped: nothing is kept and the server isn't told it arrived
  for (const cloud of [new Map([[urls[0], parts[0]], [urls[1], parts[1]]]), new Map([[urls[0], parts[0]], [urls[1], parts[2]], [urls[2], parts[1]]])]) {
    const bad = store(cloud);
    assert.equal(await bad.media.ensureReceived(input), undefined);
    assert.equal(bad.disk.size, 0);
    assert.deepEqual(bad.acks, []);
  }
});
