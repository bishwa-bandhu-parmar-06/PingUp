/// <reference types="node" />
/** End to end: self chat, forwarding, media ACKs, delete for everyone and call recording against a real backend. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Message } from '@/data/types';
import { callKind } from '@/lib/rtc/callKind';
import { createCatalog, type SqlDb } from '@/lib/storage/catalog';
import { createMediaStore, type FileStore, type MediaStore } from '@/lib/storage/mediaStore';
import { createApiClient, type AuthPayload, type StoredSession } from '@/services/api/client';
import { createSocketManager } from '@/services/socket/manager';
import { createLiveSync, type LiveSync } from '@/store/live';
import { initialState, reducer, type AppState } from '@/store/reducer';

const BACKEND = path.resolve(__dirname, '../../../backend');
const helpersPath = path.join(BACKEND, 'tests/helpers.ts');
const HAS_BACKEND = fs.existsSync(helpersPath) && fs.existsSync(path.join(BACKEND, 'node_modules'));

type User = { id: string; name: string; username: string; accessToken: string; refreshToken: string; deviceId: string };
interface Helpers {
  startTestServer: (env?: Record<string, string>) => Promise<{ url: string; close: () => Promise<void> }>;
  signup: (s: unknown, over?: { name?: string }) => Promise<User>;
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 400 }, (_, i) => (i * 3) % 256)]);
const picked = new Map<string, Uint8Array>([['file:///photo.png', PNG]]);
const tmp: string[] = [];

function sqlite(): SqlDb {
  const db = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}
function phoneFiles(): FileStore & { abs: (rel: string) => string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-e2e-phone-'));
  tmp.push(base);
  const dir = path.join(base, 'PingUp');
  const abs = (rel: string) => path.join(dir, ...rel.split('/'));
  const rootUri = pathToFileURL(dir).href + '/';
  return {
    abs, rootUri,
    ensureFolders: async () => { for (const f of ['Media/Sent', 'Media/Received', 'Recordings', 'Logs']) fs.mkdirSync(abs(f), { recursive: true }); },
    uriOf: (rel) => rootUri + rel,
    copyIn: async (src, rel) => { const b = picked.get(src); if (!b) throw new Error('no file'); fs.writeFileSync(abs(rel), b); return { size: b.length }; },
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
  };
}

function phone(url: string) {
  let state: AppState = initialState({ live: true });
  let stored: StoredSession | null = null;
  const toasts: string[] = [];
  const api = createApiClient({ baseUrl: url, storage: { get: async () => stored, set: async (s) => { stored = s; }, clear: async () => { stored = null; } } });
  const sockets = createSocketManager(url, api);
  const files = phoneFiles();
  let live: LiveSync | null = null;
  const media: MediaStore = createMediaStore({ files, catalog: createCatalog(sqlite()), ack: (id) => live?.ackDownloaded(id) });
  live = createLiveSync({
    api, sockets, media,
    dispatch: (a) => { state = reducer(state, a); },
    getState: () => state,
    toast: (t) => toasts.push(t),
    readFile: async (uri) => new Blob([picked.get(uri) as Uint8Array<ArrayBuffer>], { type: 'image/png' }),
  });
  const unbind = live.bind();
  const l = live;
  const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
  return {
    api, sockets, live: l, toasts, media, files,
    get state() { return state; },
    send(chatId: string, text: string) {
      const id = newId();
      const m: Message = { id, clientId: id, chatId, senderId: 'me', kind: 'text', text, createdAt: Date.now(), status: 'pending', local: true };
      state = reducer(state, { type: 'ADD_MESSAGE', message: m });
      l.send(m);
      return m;
    },
    sendPhoto(chatId: string) {
      const id = newId();
      const m: Message = { id, clientId: id, chatId, senderId: 'me', kind: 'image', createdAt: Date.now(), status: 'pending', local: true, media: { localUri: 'file:///photo.png', mimeType: 'image/png', width: 10, height: 10 } };
      state = reducer(state, { type: 'ADD_MESSAGE', message: m });
      l.send(m);
      return m;
    },
    msgs: (chatId: string) => state.messages[chatId] ?? [],
    shutdown() { unbind(); sockets.close(); },
  };
}

async function until<T>(what: string, fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 8000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('next wave against the real backend', { skip: !HAS_BACKEND && 'backend not installed next to frontend', timeout: 120_000 }, () => {
  let server: Awaited<ReturnType<Helpers['startTestServer']>>;
  let alice: ReturnType<typeof phone>;
  let bob: ReturnType<typeof phone>;
  let a: User;
  let b: User;
  let chatId = '';
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-e2e-server-media-'));
  tmp.push(mediaDir);

  before(async () => {
    const h = (await import(pathToFileURL(helpersPath).href)) as Helpers;
    server = await h.startTestServer({ MEDIA_DIR: mediaDir, MEDIA_DELETE_AFTER_DOWNLOAD: 'true', MEDIA_KEEP_SELF_CHAT: 'true' });
    [a, b] = [await h.signup(server, { name: 'Alice Wave' }), await h.signup(server, { name: 'Bob Wave' })];
    alice = phone(server.url);
    bob = phone(server.url);
    const payload = (u: User) => ({ accessToken: u.accessToken, refreshToken: u.refreshToken, deviceId: u.deviceId, expiresIn: 1800, user: { id: u.id, name: u.name, username: u.username } } as unknown as AuthPayload);
    await alice.api.adopt(payload(a));
    await bob.api.adopt(payload(b));
    await alice.media.hydrate();
    await bob.media.hydrate();
    alice.sockets.connect();
    bob.sockets.connect();
    await until('both online', () => alice.state.online && bob.state.online);
    chatId = (await alice.live.openDirect(b.id))!;
    assert.ok(chatId);
  });

  after(async () => {
    alice?.shutdown();
    bob?.shutdown();
    await server?.close();
    for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
  });

  it('Message yourself: one self chat, messages go pending → sent, nobody else gets them', async () => {
    const self = (await alice.live.openSelf())!;
    assert.ok(self);
    assert.equal(await alice.live.openSelf(), self, 'same chat every time');
    assert.equal(alice.state.chats.find((c) => c.id === self)?.isSelf, true);
    const m = alice.send(self, 'buy milk');
    assert.equal(alice.msgs(self).find((x) => x.clientId === m.clientId)?.status, 'pending');
    const sent = await until('self note confirmed', () => alice.msgs(self).find((x) => x.clientId === m.clientId && x.server));
    assert.equal(sent.status, 'sent');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(bob.msgs(self).length, 0);
  });

  it('photo: saved in Media/Sent, receiver downloads it into Media/Received, ACK → server deletes its copy', async () => {
    const m = alice.sendPhoto(chatId);
    const mine = await until('photo confirmed', () => alice.msgs(chatId).find((x) => x.clientId === m.clientId && x.server));
    assert.ok(alice.media.localUri({ id: mine.id })?.includes('/PingUp/Media/Sent/'));
    const got = await until('bob gets the photo', () => bob.msgs(chatId).find((x) => x.id === mine.id));
    const local = await until('bob saved it locally', () => bob.media.localUri({ id: got.id }));
    assert.ok(local.includes('/PingUp/Media/Received/'));
    assert.equal(bob.files.list('Media/Received').length, 1);
    // every recipient downloaded → the cloud copy is cleaned up
    await until('server copy deleted', async () => (await fetch(got.media!.url!)).status === 404);
  });

  it('forward: same stored file (no upload), "Forwarded" flag, into Message yourself', async () => {
    const m = alice.sendPhoto(chatId);
    const original = await until('photo confirmed', () => alice.msgs(chatId).find((x) => x.clientId === m.clientId && x.server));
    const self = (await bob.live.openSelf())!;
    const got = await until('bob has the photo', () => bob.msgs(chatId).find((x) => x.id === original.id));
    assert.equal(await bob.live.forward([got], [self]), true);
    const fwd = await until('forwarded copy', () => bob.msgs(self).find((x) => x.forwarded));
    assert.equal(fwd.kind, 'image');
    assert.equal(fwd.media?.url, original.media?.url, 'reuses the stored file');
    // the self-chat copy keeps the file alive even after bob's download ACK
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await fetch(fwd.media!.url!)).status, 200);
    // and it already resolves to bob's downloaded file — no second download
    await until('found locally by URL', () => bob.media.localUri({ id: fwd.id, url: fwd.media?.url }));
  });

  it('delete for everyone removes the receiver’s local file too', async () => {
    const m = alice.sendPhoto(chatId);
    const mine = await until('photo confirmed', () => alice.msgs(chatId).find((x) => x.clientId === m.clientId && x.server));
    await until('bob saved it', () => bob.media.localUri({ id: mine.id }));
    const before = bob.files.list('Media/Received').length;
    await alice.live.deleteMessage(chatId, mine, true);
    await until('bob’s file removed', () => !bob.media.localUri({ id: mine.id }) && bob.files.list('Media/Received').length === before - 1);
    assert.ok(bob.msgs(chatId).find((x) => x.id === mine.id)?.deleted);
  });

  it('call: consented recording (decline / auto refused / stop), screen share, low data, ICE', async () => {
    const ice = await alice.live.iceServers();
    assert.ok(ice.some((s) => JSON.stringify(s.urls).includes('stun:')));

    assert.equal(await alice.live.startCall(b.id, 'video'), true);
    const inc = await until('bob rings', () => bob.state.incomingCall);
    assert.equal(await bob.live.acceptCall(inc.callId), true);
    await until('alice connected', () => alice.state.activeCall?.phase === 'connected');
    assert.equal(alice.state.activeCall?.outgoing, true, 'the caller sends the WebRTC offer');

    // screen share: the other side is told who is sharing
    assert.equal(await alice.live.shareScreen(true), true);
    await until('bob sees alice sharing', () => bob.state.activeCall?.screenShare === 'peer');
    assert.equal(alice.state.activeCall?.screenShare, 'me');
    assert.equal(await bob.live.shareScreen(true), false, 'only one sharer');
    assert.equal(await alice.live.shareScreen(false), true);
    await until('share stopped', () => !bob.state.activeCall?.screenShare);

    // manual recording → bob is told at once → bob declines → alice's recording ends as "declined"
    assert.equal(await alice.live.startRecording('manual'), true);
    assert.equal(alice.state.activeCall?.recording?.by, 'me');
    const seen = await until('bob sees the recording', () => bob.state.activeCall?.recording);
    assert.equal(seen.by, 'peer');
    assert.equal(seen.mode, 'manual');
    await bob.live.declineRecording();
    await until('alice told it was declined', () => alice.state.activeCall?.recordingEnded === 'declined' && !alice.state.activeCall.recording);
    assert.ok(alice.toasts.some((t) => /declined/i.test(t)));
    // auto-record can't override a decline
    assert.equal(await alice.live.startRecording('auto'), false);

    // bob records, then stops himself
    assert.equal(await bob.live.startRecording('manual'), true);
    await until('alice sees bob recording', () => alice.state.activeCall?.recording?.by === 'peer');
    await bob.live.stopRecording();
    await until('recording stopped on both', () => !alice.state.activeCall?.recording && alice.state.activeCall?.recordingEnded === 'stopped');

    // low data: bob pauses video → alice sees it
    await bob.live.setCallMediaState(false, true);
    await until('alice sees video paused', () => alice.state.activeCall?.peerVideoPaused === true);
    assert.equal(bob.state.activeCall?.lowData, true);

    // both cameras off → a voice call on both phones; one camera on → video again (the server passes the news on)
    await bob.live.setCallMediaState(true, false);
    await until('alice sees bob again', () => alice.state.activeCall?.peerVideoPaused === false);
    const kinds = () => [callKind(alice.state.activeCall!, aliceOff).kind, callKind(bob.state.activeCall!, bobOff).kind];
    let aliceOff = true;
    let bobOff = false;
    await alice.live.setCallMediaState(false, false);
    await until('bob sees alice off', () => bob.state.activeCall?.peerVideoPaused === true);
    assert.deepEqual(kinds(), ['video', 'video']);
    bobOff = true;
    await bob.live.setCallMediaState(false, false);
    await until('voice on both', () => kinds().join() === 'voice,voice');
    aliceOff = false;
    await alice.live.setCallMediaState(true, false);
    await until('video on both', () => kinds().join() === 'video,video');

    await alice.live.endCall();
    await until('call ended on both', () => !alice.state.activeCall && !bob.state.activeCall);
  });
});
