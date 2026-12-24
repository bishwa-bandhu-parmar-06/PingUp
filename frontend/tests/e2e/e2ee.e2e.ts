/// <reference types="node" />
/** End-to-end E2EE: the app's real sync layer with real encryption against a backend that refuses plaintext. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Message } from '@/data/types';
import { createE2ee } from '@/lib/e2ee/client';
import { transfers } from '@/lib/transfers';
import { keysApi } from '@/lib/e2ee/keysApi';
import { memoryKV, type SecretKV } from '@/lib/e2ee/store';
import { createCatalog, type SqlDb } from '@/lib/storage/catalog';
import { createMediaStore, type FileStore, type MediaStore } from '@/lib/storage/mediaStore';
import { createMessageDb, type MessageDb } from '@/lib/storage/messageDb';
import { createApiClient, type AuthPayload, type StoredSession } from '@/services/api/client';
import { createSocketManager } from '@/services/socket/manager';
import { createLiveSync, type LiveSync } from '@/store/live';
import { createPersister } from '@/store/persist';
import { initialState, reducer, type AppState } from '@/store/reducer';

const BACKEND = path.resolve(__dirname, '../../../backend');
const helpersPath = path.join(BACKEND, 'tests/helpers.ts');
const HAS_BACKEND = fs.existsSync(helpersPath) && fs.existsSync(path.join(BACKEND, 'node_modules'));

type User = { id: string; name: string; username: string; accessToken: string; refreshToken: string; deviceId: string };
interface Server {
  url: string;
  close: () => Promise<void>;
  ctx: { db: { select: () => { from: (t: unknown) => Promise<Record<string, unknown>[]> } } };
}
interface Helpers {
  startTestServer: (env?: Record<string, string>) => Promise<Server>;
  signup: (s: unknown, over?: { name?: string }) => Promise<User>;
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 600 }, (_, i) => (i * 7) % 256)]);
const picked = new Map<string, Uint8Array>([['file:///photo.png', PNG]]);
const tmp: string[] = [];
const SECRET = 'the treasure is under the old banyan tree';

function sqlite(): SqlDb {
  const db = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}
const readUri = (uri: string) => (picked.get(uri) ?? new Uint8Array(fs.readFileSync(uri.startsWith('file:') ? fileURLToPath(uri) : uri)));

function phoneFiles(): FileStore & { abs: (rel: string) => string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-e2ee-phone-'));
  tmp.push(base);
  const dir = path.join(base, 'PingUp');
  const abs = (rel: string) => path.join(dir, ...rel.split('/'));
  const rootUri = pathToFileURL(dir).href + '/';
  return {
    abs, rootUri,
    ensureFolders: async () => { for (const f of ['Media/Sent', 'Media/Received', 'Recordings', 'Logs']) fs.mkdirSync(abs(f), { recursive: true }); },
    uriOf: (rel) => rootUri + rel,
    copyIn: async (src, rel) => { const b = readUri(src); fs.writeFileSync(abs(rel), b); return { size: b.length }; },
    moveIn: async () => { throw new Error('unused'); },
    download: async (url, rel) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const b = Buffer.from(await r.arrayBuffer());
      fs.writeFileSync(abs(rel), b);
      return { size: b.length };
    },
    remove: async (rel) => { fs.rmSync(abs(rel), { force: true }); },
    rename: async (a, b) => { fs.renameSync(abs(a), abs(b)); },
    exists: (rel) => fs.existsSync(abs(rel)),
    list: (rel) => (fs.existsSync(abs(rel)) ? fs.readdirSync(abs(rel)).map((name) => ({ name, size: fs.statSync(path.join(abs(rel), name)).size })) : []),
    readBytes: async (rel) => new Uint8Array(fs.readFileSync(abs(rel))),
    writeBytes: async (rel, bytes) => { fs.writeFileSync(abs(rel), bytes); return { size: bytes.length }; },
  };
}

/** One phone. Pass `keep` to "restart the app" on the same keys + database (or omit both to reinstall). */
function phone(url: string, keep?: { kv: SecretKV; sql: SqlDb }) {
  const kv = keep?.kv ?? memoryKV();
  const sql = keep?.sql ?? sqlite();
  const db: MessageDb = createMessageDb(sql);
  const persister = createPersister(db);
  let state: AppState = initialState({ live: true });
  let stored: StoredSession | null = null;
  const toasts: string[] = [];
  const api = createApiClient({ baseUrl: url, storage: { get: async () => stored, set: async (s) => { stored = s; }, clear: async () => { stored = null; } } });
  const sockets = createSocketManager(url, api);
  const files = phoneFiles();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-e2ee-tmp-'));
  tmp.push(temp);
  let live: LiveSync | null = null;
  const media: MediaStore = createMediaStore({ files, catalog: createCatalog(sql), ack: (id) => live?.ackDownloaded(id) });
  const dispatch = (a: Parameters<typeof reducer>[1]) => {
    const prev = state;
    state = reducer(state, a);
    persister.apply(a, prev, state);
  };
  live = createLiveSync({
    api, sockets, media, dispatch,
    getState: () => state,
    toast: (t) => toasts.push(t),
    readFile: async (uri) => new Blob([readUri(uri) as Uint8Array<ArrayBuffer>]),
    secure: {
      open: async (myId, hooks) => ({ e2ee: createE2ee({ kv, keys: keysApi(api), myId: () => myId, onIdentityChanged: hooks.onIdentityChanged }), db }),
      files: {
        read: async (uri) => readUri(uri),
        writeTemp: async (bytes, name) => { const p = path.join(temp, name); fs.writeFileSync(p, bytes); return pathToFileURL(p).href; },
        remove: async (uri) => { fs.rmSync(fileURLToPath(uri), { force: true }); },
      },
    },
  });
  const unbind = live.bind();
  const l = live;
  const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
  return {
    api, sockets, live: l, toasts, media, files, db, kv, sql, persister,
    get state() { return state; },
    dispatch,
    send(chatId: string, text: string) {
      const id = newId();
      const m: Message = { id, clientId: id, chatId, senderId: 'me', kind: 'text', text, createdAt: Date.now(), status: 'pending', local: true };
      dispatch({ type: 'ADD_MESSAGE', message: m });
      l.send(m);
      return m;
    },
    sendPhoto(chatId: string, localUri = 'file:///photo.png') {
      const id = newId();
      const m: Message = { id, clientId: id, chatId, senderId: 'me', kind: 'image', caption: 'secret photo caption', createdAt: Date.now(), status: 'pending', local: true, media: { localUri, mimeType: 'image/png', width: 10, height: 10 } };
      dispatch({ type: 'ADD_MESSAGE', message: m });
      l.send(m);
      return m;
    },
    msgs: (chatId: string) => state.messages[chatId] ?? [],
    shutdown() { unbind(); sockets.close(); },
  };
}
type Phone = ReturnType<typeof phone>;

async function until<T>(what: string, fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 10_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('E2EE against the real backend (plaintext refused)', { skip: !HAS_BACKEND && 'backend not installed next to frontend', timeout: 180_000 }, () => {
  let server: Server;
  let h: Helpers;
  let schema: { pendingMessages: unknown; relayMedia: unknown };
  const users: Record<string, User> = {};
  const phones: Phone[] = [];
  let alice: Phone;
  let bob: Phone;
  let carol: Phone;
  let chatId = '';
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-e2ee-server-media-'));
  tmp.push(mediaDir);
  const pending = async () => (await server.ctx.db.select().from(schema.pendingMessages)) as { id: string; messageId: string; recipientId: string; senderId: string; type: string; body: string }[];
  const payload = (u: User) => ({ accessToken: u.accessToken, refreshToken: u.refreshToken, deviceId: u.deviceId, expiresIn: 1800, user: { id: u.id, name: u.name, username: u.username } } as unknown as AuthPayload);
  async function signIn(p: Phone, u: User) {
    phones.push(p);
    await p.api.adopt(payload(u));
    await p.media.hydrate();
    p.sockets.connect();
    await until(`${u.name} online`, () => p.state.online);
  }

  before(async () => {
    h = (await import(pathToFileURL(helpersPath).href)) as Helpers;
    schema = (await import(pathToFileURL(path.join(BACKEND, 'src/db/schema.ts')).href)) as typeof schema;
    server = await h.startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false', MEDIA_DIR: mediaDir, MEDIA_DELETE_AFTER_DOWNLOAD: 'true' });
    for (const n of ['Alice', 'Bob', 'Carol']) users[n] = await h.signup(server, { name: `${n} Secure` });
    alice = phone(server.url);
    bob = phone(server.url);
    carol = phone(server.url);
    await signIn(alice, users.Alice);
    await signIn(bob, users.Bob);
    await signIn(carol, users.Carol);
    chatId = (await alice.live.openDirect(users.Bob.id))!;
    assert.ok(chatId);
    // Bob doesn't know Alice: he accepts her message request, as a person would
    assert.equal(await bob.live.acceptChat(chatId), true);
  });

  after(async () => {
    for (const p of phones) p.shutdown();
    await server?.close();
    for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
  });

  it('each phone uploads its pre-key bundle (100 one-time keys) on connect', async () => {
    const st = await until('keys uploaded', async () => {
      const r = await alice.api.request<{ count: number; identityKey: string | null }>('/keys/count');
      return r.count === 100 && r;
    });
    assert.ok(st.identityKey);
    assert.equal(st.identityKey, JSON.parse((await alice.kv.get('identity'))!).pub, 'the server has my PUBLIC identity key');
    // the server never got anything private
    const priv = JSON.parse((await alice.kv.get('identity'))!).priv as string;
    const rows = await server.ctx.db.select().from(schema.pendingMessages);
    assert.ok(!JSON.stringify(rows).includes(priv));
  });

  it('offline recipient: the server holds only ciphertext; delivered + decrypted on reconnect; ACK deletes it', async () => {
    bob.sockets.close();
    await until('bob offline', () => !bob.state.online);
    const m = alice.send(chatId, SECRET);
    await until('alice: sent ✓', () => alice.msgs(chatId).find((x) => x.id === m.id && x.status === 'sent'));
    const rows = (await pending()).filter((r) => r.messageId === m.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, 'prekey', 'first contact carries the X3DH header');
    assert.ok(!rows[0].body.includes(SECRET) && !rows[0].body.includes('treasure'), 'no plaintext on the server');
    assert.deepEqual(Object.keys(JSON.parse(rows[0].body)).sort(), ['ct', 'h', 'pk', 'v']);

    bob.sockets.connect();
    const got = await until('bob decrypted it', () => bob.msgs(chatId).find((x) => x.id === m.id));
    assert.equal(got.text, SECRET);
    assert.equal(got.senderId, users.Alice.id);
    await until('row deleted after ACK', async () => !(await pending()).some((r) => r.messageId === m.id));
    // the ACK came only after it was saved in bob's database
    assert.equal((await bob.db.get(chatId, m.id))?.text, SECRET);
    // alice sees ✓✓ (an encrypted delivery receipt)
    await until('alice: delivered ✓✓', () => alice.msgs(chatId).find((x) => x.id === m.id && x.status === 'delivered'));
  });

  it('replies ratchet forward; read receipts are encrypted too; both sides show "end-to-end encrypted"', async () => {
    const r = bob.send(chatId, 'got it 👍');
    const atAlice = await until('alice got the reply', () => alice.msgs(chatId).find((x) => x.id === r.id));
    assert.equal(atAlice.text, 'got it 👍');
    alice.live.markRead(chatId);
    await until('bob: read ✓✓ (blue)', () => bob.msgs(chatId).find((x) => x.id === r.id && x.status === 'read'));
    assert.equal(alice.state.chats.find((c) => c.id === chatId)?.e2ee, true);
    assert.equal(bob.state.chats.find((c) => c.id === chatId)?.e2ee, true);
  });

  it('reactions, edits and delete-for-everyone travel encrypted', async () => {
    const m = alice.send(chatId, 'typo mesage');
    await until('bob has it', () => bob.msgs(chatId).find((x) => x.id === m.id));
    await bob.live.react(chatId, m.id, '❤️', undefined);
    bob.dispatch({ type: 'REACTION_EVENT', chatId, id: m.id, userId: 'me', emoji: '❤️' });
    await until('alice sees ❤️', () => alice.msgs(chatId).find((x) => x.id === m.id)?.reactions?.some((r) => r.emoji === '❤️'));
    alice.dispatch({ type: 'EDIT', chatId, id: m.id, text: 'typo message' });
    await alice.live.edit(chatId, m.id, 'typo message');
    await until('bob sees the edit', () => bob.msgs(chatId).find((x) => x.id === m.id && x.edited && x.text === 'typo message'));
    const target = alice.msgs(chatId).find((x) => x.id === m.id)!;
    await alice.live.deleteMessage(chatId, target, true);
    alice.dispatch({ type: 'DELETE', chatId, id: m.id, forEveryone: true });
    await until('bob sees it deleted', () => bob.msgs(chatId).find((x) => x.id === m.id && x.deleted && !x.text));
    assert.equal((await bob.db.get(chatId, m.id))?.text, undefined, 'gone from bob’s database too');
  });

  it('encrypted photo: storage only sees an opaque .enc blob; bob verifies + decrypts it; blob deleted after his ACK', async () => {
    const m = alice.sendPhoto(chatId);
    const mine = await until('photo sent', () => alice.msgs(chatId).find((x) => x.id === m.id && x.status !== 'pending' && x.media?.url));
    assert.match(mine.media!.key!, /\.enc$/);
    const blobPath = path.join(mediaDir, mine.media!.key!);
    const got = await until('bob gets the photo message', () => bob.msgs(chatId).find((x) => x.id === m.id));
    assert.equal(got.caption, 'secret photo caption');
    const local = await until('bob decrypted + saved it', () => bob.media.localUri({ id: got.id }));
    assert.ok(local.includes('/PingUp/Media/Received/'));
    assert.deepEqual(new Uint8Array(fs.readFileSync(fileURLToPath(local))), PNG, 'byte-identical plaintext on bob’s phone');
    await until('server deleted the encrypted blob', () => !fs.existsSync(blobPath));
    assert.equal((await fetch(mine.media!.url!)).status, 404);
  });

  it('a 20 MB file goes in parts under 10 MB, arrives identical, and every part is deleted afterwards', async () => {
    const big = new Uint8Array(20 * 1024 * 1024).map((_, i) => (i * 13 + (i >> 9)) & 255);
    picked.set('file:///big.mp4', big);
    const m = alice.sendPhoto(chatId, 'file:///big.mp4');
    const mine = await until('big file sent', () => alice.msgs(chatId).find((x) => x.id === m.id && x.status !== 'pending' && x.media?.url), 40_000);
    const keys = [mine.media!.key!, ...mine.media!.enc!.parts!.map((p) => p.storageKey!)];
    assert.equal(keys.length, 3);
    const got = await until('bob has the file', () => bob.media.localUri({ id: m.id }), 40_000);
    assert.ok(Buffer.from(big).equals(fs.readFileSync(fileURLToPath(got))), 'byte-identical on bob’s phone');
    await until('all parts deleted from the server', () => keys.every((k) => !fs.existsSync(path.join(mediaDir, k))));
    picked.delete('file:///big.mp4');
  });

  it('camera photo that can’t be read: never spins forever — ends "failed" with the photo kept; Retry sends it', async () => {
    const uri = 'file:///camera/IMG_0001.jpg'; // not readable yet (like a camera file the phone can’t open)
    const m = alice.sendPhoto(chatId, uri);
    const failed = await until('marked failed', () => alice.msgs(chatId).find((x) => x.id === m.id && x.failed));
    assert.equal(transfers.get(m.id), undefined, 'no loader left running');
    assert.equal(failed.media?.localUri, uri, 'the photo is kept for Retry');
    assert.equal(failed.media?.url, undefined);
    picked.set(uri, PNG); // now readable
    alice.live.retry(failed);
    await until('retried + delivered', () => alice.msgs(chatId).find((x) => x.id === m.id && !x.failed && x.media?.url && x.status !== 'pending'));
    await until('bob got it', () => bob.msgs(chatId).find((x) => x.id === m.id));
  });

  it('✕ cancels an upload in progress: failed + Retry, nothing stuck', async () => {
    const m = alice.sendPhoto(chatId);
    await until('upload registered', () => transfers.get(m.id));
    transfers.cancel(m.id);
    const after = await until('cancelled → failed', () => alice.msgs(chatId).find((x) => x.id === m.id && (x.failed || x.media?.url)));
    // (a tiny file may finish before the ✕ lands — then it's simply sent)
    if (after.failed) assert.equal(after.media?.url, undefined);
    assert.equal(transfers.get(m.id), undefined);
  });

  it('server blob is ciphertext (no PNG header, not the file)', async () => {
    bob.sockets.close();
    await until('bob offline', () => !bob.state.online);
    const m = alice.sendPhoto(chatId);
    const mine = await until('photo sent', () => alice.msgs(chatId).find((x) => x.id === m.id && x.status === 'sent' && x.media?.url));
    const blob = new Uint8Array(fs.readFileSync(path.join(mediaDir, mine.media!.key!)));
    assert.notDeepEqual(blob.slice(0, 8), PNG.slice(0, 8));
    assert.equal(blob.length, PNG.length + 16, 'AES-GCM: same length + 16-byte tag');
    assert.ok(!Buffer.from(blob).includes(Buffer.from(PNG.slice(8, 40))));
    const row = (await pending()).find((r) => r.messageId === m.id)!;
    assert.ok(!row.body.includes(mine.media!.enc!.key), 'the file key is inside the ciphertext, not beside it');
    bob.sockets.connect();
    await until('bob got it', () => bob.msgs(chatId).find((x) => x.id === m.id));
  });

  it('history lives on the phone: a restart (same keys + database) shows it without the server', async () => {
    const before = (await bob.db.page(chatId)).messages.map((m) => m.id);
    assert.ok(before.length >= 4);
    bob.shutdown();
    const bob2 = phone(server.url, { kv: bob.kv, sql: bob.sql });
    await signIn(bob2, users.Bob);
    await bob2.live.loadMessages(chatId);
    await until('history from the local db', () => bob2.msgs(chatId).length >= before.length && bob2.msgs(chatId));
    assert.equal(bob2.msgs(chatId).find((x) => x.text === SECRET)?.text, SECRET);
    // and the session continues (no new X3DH)
    const m = alice.send(chatId, 'still there?');
    await until('restarted bob decrypts', () => bob2.msgs(chatId).find((x) => x.id === m.id && x.text === 'still there?'));
    bob = bob2;
  });

  it('opening a chat after a restart sends a read receipt for every unread message, not only the newest', async () => {
    const sent: Message[] = [];
    for (const text of ['first', 'second', 'third']) {
      sent.push(alice.send(chatId, text));
      await new Promise((r) => setTimeout(r, 20)); // three separate moments
    }
    await until('bob has all three', () => sent.every((m) => bob.msgs(chatId).some((x) => x.id === m.id)));
    await bob.persister.flush();
    bob.shutdown();
    bob = phone(server.url, bob);
    await signIn(bob, users.Bob);
    await until('only the preview is loaded', () => bob.msgs(chatId).some((x) => x.id === sent[2].id));
    assert.ok(!bob.msgs(chatId).some((x) => x.id === sent[0].id), 'history is not loaded yet');
    bob.live.markRead(chatId); // the chat screen marks it read while its history is still loading
    void bob.live.loadMessages(chatId);
    await until('alice: all three blue', () => sent.every((m) => alice.msgs(chatId).find((x) => x.id === m.id)?.status === 'read'), 6000);
    // nothing new: opening it again sends nothing
    bob.live.markRead(chatId);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await bob.db.controls()).length, 0);
  });

  it('a message read while read receipts are off never sends one later', async () => {
    const readReceipts = (value: boolean) => bob.dispatch({ type: 'SET_SETTING', key: 'readReceipts', value });
    readReceipts(false);
    const quiet = alice.send(chatId, 'read in secret');
    await until('bob has it', () => bob.msgs(chatId).some((x) => x.id === quiet.id));
    bob.live.markRead(chatId);
    await new Promise((r) => setTimeout(r, 400));
    readReceipts(true);
    const open = alice.send(chatId, 'read openly');
    await until('bob has the next one', () => bob.msgs(chatId).some((x) => x.id === open.id));
    bob.live.markRead(chatId);
    await until('alice: the next one is blue', () => alice.msgs(chatId).find((x) => x.id === open.id)?.status === 'read');
    assert.equal(alice.msgs(chatId).find((x) => x.id === quiet.id)?.status, 'delivered');
  });

  it('safety numbers: 60 digits, identical on both phones', async () => {
    const a = await alice.live.security!.safetyNumber(users.Bob.id);
    const b = await bob.live.security!.safetyNumber(users.Alice.id);
    assert.match(a!, /^\d{60}$/);
    assert.equal(a, b);
  });

  it('groups: sender keys; a removed member can’t read anything sent after (key rotated)', async () => {
    const groupId = (await alice.live.createGroup('Secret plans', '', [users.Bob.id, users.Carol.id]))!;
    await until('members loaded', () => alice.state.chats.find((c) => c.id === groupId)?.memberIds.length === 3);
    const m1 = alice.send(groupId, 'hello group');
    await until('bob reads it', () => bob.msgs(groupId).find((x) => x.id === m1.id && x.text === 'hello group'));
    await until('carol reads it', () => carol.msgs(groupId).find((x) => x.id === m1.id && x.text === 'hello group'));
    await until('delivered + ACKed → nothing left on the server', async () => !(await pending()).some((r) => r.messageId === m1.id));

    // carol is removed; carol keeps a copy of everything she ever had
    const carolKeys = await carol.kv.list('skin:');
    assert.ok(carolKeys.length >= 1);
    await alice.api.request(`/groups/${groupId}/members/${users.Carol.id}`, { method: 'DELETE' });
    // the server tells the remaining members (chat:member) → their phones refresh members + rotate
    await until('alice sees 2 members', () => alice.state.chats.find((c) => c.id === groupId)?.memberIds.length === 2);

    bob.sockets.close();
    await until('bob offline', () => !bob.state.online);
    const m2 = alice.send(groupId, 'carol must not read this');
    await until('m2 sent', () => alice.msgs(groupId).find((x) => x.id === m2.id && x.status === 'sent'));
    const rows = (await pending()).filter((r) => r.messageId === m2.id);
    assert.deepEqual(rows.map((r) => r.recipientId), [users.Bob.id], 'only current members get an envelope');
    // even with the ciphertext in hand (say a server breach), carol's old sender key can't open it
    const carolE2ee = createE2ee({ kv: carol.kv, keys: keysApi(carol.api), myId: () => users.Carol.id });
    const body = JSON.parse(rows[0].body) as { g: unknown; d?: unknown };
    await assert.rejects(() => carolE2ee.decrypt({ senderId: users.Alice.id, chatId: groupId, type: 'group', body: JSON.stringify({ v: 1, g: body.g }) }), /unknown_sender_key/);
    bob.sockets.connect();
    await until('bob reads the rotated-key message', () => bob.msgs(groupId).find((x) => x.id === m2.id && x.text === 'carol must not read this'));
    assert.equal(carol.msgs(groupId).some((x) => x.id === m2.id), false);
  });

  it('“Message yourself” never leaves the phone', async () => {
    const self = (await alice.live.openSelf())!;
    const m = alice.send(self, 'my pin is 4321');
    // like WhatsApp: 🕓 → ✓ → ✓✓ → blue ✓✓, all on its own
    const seen: string[] = [];
    await until('self note read (blue ticks)', () => {
      const st = alice.msgs(self).find((x) => x.id === m.id)?.status;
      if (st && seen.at(-1) !== st) seen.push(st);
      return st === 'read';
    }, 5000);
    assert.deepEqual(seen, ['pending', 'sent', 'delivered', 'read']);
    assert.equal((await alice.db.get(self, m.id))?.status, 'read', 'saved as read on the phone');
    // and the chat is listed in Chats, at the top (newest activity)
    const top = [...alice.state.chats].sort((x, y) => (y.lastActivity ?? 0) - (x.lastActivity ?? 0))[0];
    assert.equal(top.id, self);
    assert.ok(!(await pending()).some((r) => r.messageId === m.id));
    assert.equal((await alice.db.get(self, m.id))?.text, 'my pin is 4321');
  });

  it('a broken session heals itself: one notice, an automatic resync, then messages flow again', async () => {
    await bob.kv.delete(`session:${users.Alice.id}`); // bob's session state is lost; alice doesn't know
    const lost1 = alice.send(chatId, 'lost one');
    alice.send(chatId, 'lost two');
    await until('bob shows the notice', () => bob.msgs(chatId).find((x) => x.notice === 'undecryptable'));
    await until('both broken envelopes ACKed (never stuck on the server)', async () => !(await pending()).some((r) => r.messageId === lost1.id));
    // the resync (a fresh X3DH message from bob) reaches alice and rebuilds the session
    await until('resync delivered to alice', async () => !(await pending()).some((r) => r.senderId === users.Bob.id));
    await new Promise((r) => setTimeout(r, 300));
    const ok = alice.send(chatId, 'after the heal');
    await until('bob decrypts again', () => bob.msgs(chatId).find((x) => x.id === ok.id && x.text === 'after the heal'));
    assert.equal(bob.msgs(chatId).filter((x) => x.notice === 'undecryptable').length, 1, 'one notice, not one per message');
  });

  it('admin-only groups: a modified client sneaking a message in as a "control" is dropped by every phone', async () => {
    const gid = (await alice.live.createGroup('Announcements', '', [users.Bob.id, users.Carol.id]))!;
    await alice.api.request(`/groups/${gid}`, { method: 'PATCH', body: { adminOnlyMessages: true } });
    await until('carol knows it is admin-only', () => carol.state.chats.find((c) => c.id === gid)?.adminOnlyMessages === true);
    const welcome = alice.send(gid, 'welcome (admin)');
    await until('carol gets the admin message', () => carol.msgs(gid).find((x) => x.id === welcome.id));
    // bob (not an admin) bypasses his app: encrypts a real message and flags it as a control
    const evil = createE2ee({ kv: bob.kv, keys: keysApi(bob.api), myId: () => users.Bob.id });
    const envelopes = await evil.encryptGroup(gid, [users.Alice.id, users.Carol.id], { t: 'msg', chatId: gid, id: 'evil-1', kind: 'text', text: 'not allowed', at: Date.now() });
    const r = await bob.sockets.get()!.timeout(5000).emitWithAck('relay:send', { chatId: gid, messageId: 'evil-1', envelopes, control: true }) as { ok: boolean };
    assert.equal(r.ok, true, 'the server can’t tell (it can’t read it)…');
    const after = alice.send(gid, 'second (admin)');
    await until('carol processed everything after it', () => carol.msgs(gid).find((x) => x.id === after.id));
    assert.equal(carol.msgs(gid).some((x) => x.id === 'evil-1'), false, '…but the phones drop it');
    assert.equal(alice.msgs(gid).some((x) => x.id === 'evil-1'), false);
  });

  it('reinstall (new identity key): the contact gets "security code changed", a fresh session works', async () => {
    const before = await alice.live.security!.safetyNumber(users.Bob.id);
    bob.shutdown();
    const bobNew = phone(server.url); // cleared data: new keys, empty database
    await signIn(bobNew, users.Bob);
    const notice = await until('alice gets the notice', () => alice.msgs(chatId).find((x) => x.notice === 'security_code_changed'));
    assert.match(notice.text!, /security code changed\. Tap to verify\./);
    const after = await alice.live.security!.safetyNumber(users.Bob.id);
    assert.notEqual(after, before);
    assert.equal(after, await bobNew.live.security!.safetyNumber(users.Alice.id));
    const m = alice.send(chatId, 'welcome back');
    await until('new install decrypts', () => bobNew.msgs(chatId).find((x) => x.id === m.id && x.text === 'welcome back'));
    // old history isn't on the new install (no backup) — that's what the privacy policy says
    assert.ok(!(await bobNew.db.page(chatId)).messages.some((x) => x.text === SECRET));
  });
});
