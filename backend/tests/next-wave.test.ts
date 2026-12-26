/** Message yourself, forwarding, media ACKs and cloud cleanup, ICE servers, screen share and call recording. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createHmac } from 'node:crypto';
import { loadConfig } from '../src/config/env.js';
import { iceServersFor } from '../src/services/ice.service.js';
import { cloudinaryDestroyRequest } from '../src/services/media.service.js';
import { cleanupMedia, mediaDeletable, type MediaRef } from '../src/services/mediaLifecycle.service.js';
import { auth, cid, connect, emitAck, expectNo, pair, send, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

const mediaDir = mkdtempSync(path.join(tmpdir(), 'pingup-wave-'));
let s: TestServer;
before(async () => {
  s = await startTestServer({ MEDIA_DIR: mediaDir, TURN_URL: 'turn:turn.example.org:3478', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'p' });
});
after(async () => {
  await s.close();
  rmSync(mediaDir, { recursive: true, force: true });
});
const api = () => s.api;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 200 }, (_, i) => i % 256)]);
const fileOf = (url: string) => path.join(mediaDir, decodeURIComponent(new URL(url).pathname).replace(/^\/media\//, ''));

/** Upload a photo as `u` and send it to `chatId`; returns the message + the stored file path. */
async function sendPhoto(u: TestUser, chatId: string) {
  const t = await api().post('/api/v1/media/upload-url').set(auth(u)).send({ purpose: 'message', mimeType: 'image/jpeg', size: JPEG.length });
  const up = new URL(t.body.uploadUrl);
  assert.equal((await api().put(up.pathname + up.search).set('Content-Type', 'image/jpeg').send(JPEG)).status, 201);
  const res = await send(s, u, chatId, '', { kind: 'image', text: undefined, media: { url: t.body.publicUrl, key: t.body.key, mimeType: 'image/jpeg', size: JPEG.length } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { message: res.body.message, file: fileOf(t.body.publicUrl), key: t.body.key as string };
}
const ack = (u: TestUser, messageIds: string[]) => api().post('/api/v1/messages/media-downloaded').set(auth(u)).send({ messageIds });
const until = async (what: string, ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe('Message yourself', () => {
  test('one self chat per user, titled "You", listed once, messages stay at one tick (sent)', async () => {
    const me = await signup(s);
    const a = await api().post('/api/v1/chats/self').set(auth(me)).send({});
    assert.equal(a.status, 200);
    assert.equal(a.body.isSelf, true);
    assert.equal(a.body.title, 'You');
    assert.equal(a.body.peer, null);
    const again = await api().post('/api/v1/chats/direct').set(auth(me)).send({ userId: me.id });
    assert.equal(again.body.id, a.body.id, '"chat with myself" = the same self chat');

    const r = await send(s, me, a.body.id, 'Buy milk 🥛');
    assert.equal(r.status, 201);
    assert.equal(r.body.message.status, 'sent');
    const dup = await api().post(`/api/v1/chats/${a.body.id}/messages`).set(auth(me)).send({ clientMessageId: r.body.message.clientMessageId, kind: 'text', text: 'Buy milk 🥛' });
    assert.equal(dup.body.message.id, r.body.message.id, 'offline queue retry is idempotent');

    const list = await api().get('/api/v1/chats').set(auth(me));
    const mine = list.body.chats.filter((c: { isSelf: boolean }) => c.isSelf);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].unreadCount, 0, 'my own notes are never unread');
    assert.equal((await api().post('/api/v1/chats/actions').set(auth(me)).send({ chatIds: [a.body.id], action: 'pin' })).status, 200);
    assert.equal((await api().get('/api/v1/chats').set(auth(me))).body.chats[0].id, a.body.id, 'pinned to the top');

    const star = await api().put(`/api/v1/messages/${r.body.message.id}/star`).set(auth(me)).send({ starred: true });
    assert.ok([200, 204].includes(star.status));
    const other = await signup(s);
    assert.equal((await api().get(`/api/v1/chats/${a.body.id}`).set(auth(other))).status, 404, 'nobody else can see it');
  });

  test('a second device gets self-chat messages live', async () => {
    const me = await signup(s);
    const { body: chat } = await api().post('/api/v1/chats/self').set(auth(me)).send({});
    const sock = await connect(s, me);
    const got = waitFor(sock, 'message:new', (m) => m.chatId === chat.id);
    await send(s, me, chat.id, 'note to self');
    assert.equal((await got).text, 'note to self');
    sock.close();
  });
});

describe('Forward', () => {
  test('text + photo forwarded to a friend and to myself: "forwarded", same stored file, no re-upload', async () => {
    const { a, b, chatId } = await pair(s);
    const photo = await sendPhoto(a, chatId);
    const text = (await send(s, a, chatId, 'see this')).body.message;
    const { body: self } = await api().post('/api/v1/chats/self').set(auth(b)).send({});
    const c = await signup(s);
    const { body: bc } = await api().post('/api/v1/chats/direct').set(auth(b)).send({ userId: c.id });

    const f = await api().post('/api/v1/messages/forward').set(auth(b)).send({ messageIds: [photo.message.id, text.id], chatIds: [self.id, bc.id] });
    assert.equal(f.status, 201, JSON.stringify(f.body));
    assert.equal(f.body.messages.length, 4);
    for (const m of f.body.messages) assert.equal(m.forwarded, true);
    const photos = f.body.messages.filter((m: { kind: string }) => m.kind === 'image');
    for (const m of photos) assert.equal(m.media.url, photo.message.media.url, 'the stored file is reused');
    assert.equal(f.body.messages.find((m: { kind: string; chatId: string }) => m.kind === 'text' && m.chatId === bc.id).text, 'see this');
    const again = await api().post('/api/v1/messages/forward').set(auth(b)).send({ messageIds: [text.id], chatIds: [bc.id] });
    assert.equal(again.body.messages[0].id, f.body.messages.find((m: { kind: string; chatId: string }) => m.kind === 'text' && m.chatId === bc.id).id, 'double tap = one copy');
  });

  test('only chats I belong to, at most 5 chats, polls/deleted refused', async () => {
    const { a, chatId } = await pair(s);
    const m = (await send(s, a, chatId, 'hi')).body.message;
    const stranger = await pair(s);
    assert.equal((await api().post('/api/v1/messages/forward').set(auth(a)).send({ messageIds: [m.id], chatIds: [stranger.chatId] })).status, 404);
    const six = Array.from({ length: 6 }, () => stranger.chatId);
    assert.equal((await api().post('/api/v1/messages/forward').set(auth(a)).send({ messageIds: [m.id], chatIds: six })).status, 400);
  });
});

describe('media lifecycle: download ACK → cloud copy deleted', () => {
  test('1-to-1: the file stays until the recipient saved it, then it is deleted and marked expired', async () => {
    const { a, b, chatId } = await pair(s);
    const p = await sendPhoto(a, chatId);
    assert.ok(existsSync(p.file));
    assert.equal((await ack(a, [p.message.id])).body.acked, 0, 'the sender can’t ACK their own file');
    assert.ok(existsSync(p.file));
    assert.equal((await ack(b, [p.message.id])).body.acked, 1);
    await until('file deleted', () => !existsSync(p.file));
    const list = await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b));
    const m = list.body.messages.find((x: { id: string }) => x.id === p.message.id);
    assert.equal(m.media.expired, true);
    // forwarding an expired file is refused (the phone re-sends its saved copy instead)
    const f = await api().post('/api/v1/messages/forward').set(auth(b)).send({ messageIds: [p.message.id], chatIds: [chatId] });
    assert.equal(f.status, 400);
    assert.equal(f.body.error.code, 'media_expired');
  });

  test('ACK over Socket.io; a group waits for every member', async () => {
    const owner = await signup(s);
    const [m1, m2] = [await signup(s), await signup(s)];
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Trip', memberIds: [m1.id, m2.id] });
    const p = await sendPhoto(owner, g.body.chat.id);
    const s1 = await connect(s, m1);
    assert.ok((await emitAck(s1, 'media:downloaded', { messageIds: [p.message.id] })).ok);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(existsSync(p.file), 'one member still hasn’t saved it');
    await ack(m2, [p.message.id]);
    await until('file deleted', () => !existsSync(p.file));
    s1.close();
  });

  test('a forwarded copy keeps the file alive until its recipients saved it too', async () => {
    const { a, b, chatId } = await pair(s);
    const p = await sendPhoto(a, chatId);
    const c = await signup(s);
    const { body: bc } = await api().post('/api/v1/chats/direct').set(auth(b)).send({ userId: c.id });
    const fwd = (await api().post('/api/v1/messages/forward').set(auth(b)).send({ messageIds: [p.message.id], chatIds: [bc.id] })).body.messages[0];
    await ack(b, [p.message.id]);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(existsSync(p.file), 'C hasn’t downloaded the forwarded copy yet');
    await ack(c, [fwd.id]);
    await until('file deleted', () => !existsSync(p.file));
  });

  test('delete for everyone removes the cloud copy at once and tells phones to drop theirs', async () => {
    const { a, b, chatId } = await pair(s);
    const p = await sendPhoto(a, chatId);
    const sb = await connect(s, b);
    const gone = waitFor(sb, 'message:deleted', (x) => x.messageId === p.message.id);
    assert.equal((await api().delete(`/api/v1/messages/${p.message.id}`).set(auth(a)).send({ forEveryone: true })).status < 300, true);
    assert.equal((await gone).hadMedia, true);
    await until('file deleted', () => !existsSync(p.file));
    sb.close();
  });

  test('TTL sweep deletes files nobody fetched; self-chat backups are kept', async () => {
    const { a, chatId } = await pair(s);
    const p = await sendPhoto(a, chatId);
    const { body: self } = await api().post('/api/v1/chats/self').set(auth(a)).send({});
    const note = await sendPhoto(a, self.id);
    assert.equal(await cleanupMedia(s.ctx, { now: new Date() }), 0, 'nothing is old enough yet');
    const later = new Date(Date.now() + 15 * 86_400_000);
    assert.ok((await cleanupMedia(s.ctx, { now: later })) >= 1);
    assert.ok(!existsSync(p.file), 'unfetched file gone after 14 days');
    assert.ok(existsSync(note.file), 'Message yourself backup kept (MEDIA_KEEP_SELF_CHAT)');
  });

  test('ACK input is validated and needs auth', async () => {
    const u = await signup(s);
    assert.equal((await api().post('/api/v1/messages/media-downloaded').send({ messageIds: [] })).status, 401);
    assert.equal((await ack(u, [])).status, 400);
    assert.equal((await ack(u, ['not-a-uuid'])).status, 400);
    assert.equal((await ack(u, Array.from({ length: 201 }, () => crypto.randomUUID()))).status, 400);
  });

  test('deletable rules (pure)', () => {
    const now = new Date('2026-12-19T00:00:00Z');
    const ref = (o: Partial<MediaRef>): MediaRef => ({ id: 'x', createdAt: now, deleted: false, isSelf: false, missing: 0, ...o });
    const opts = { now, ttlDays: 14, deleteAfterDownload: true, keepSelfChat: true };
    assert.equal(mediaDeletable([ref({ missing: 1 })], opts), null);
    assert.equal(mediaDeletable([ref({})], opts), 'downloaded');
    assert.equal(mediaDeletable([ref({})], { ...opts, deleteAfterDownload: false }), null);
    assert.equal(mediaDeletable([ref({ missing: 1, createdAt: new Date(now.getTime() - 15 * 86_400_000) })], opts), 'ttl');
    assert.equal(mediaDeletable([ref({ isSelf: true })], opts), null);
    assert.equal(mediaDeletable([ref({ isSelf: true })], { ...opts, keepSelfChat: false }), null, 'self chat only goes by TTL');
    assert.equal(mediaDeletable([ref({ deleted: true })], opts), 'deleted');
    assert.equal(mediaDeletable([], opts), 'deleted');
  });

  test('Cloudinary destroy request is signed like the upload', () => {
    const r = cloudinaryDestroyRequest({ cloudName: 'demo', apiKey: 'k', apiSecret: 's' }, 'message/u/2026/12/f.jpg', 'image/jpeg', 1_766_102_400_000);
    assert.equal(r.url, 'https://api.cloudinary.com/v1_1/demo/image/destroy');
    assert.equal(r.fields.public_id, 'message/u/2026/12/f');
    assert.match(r.fields.signature, /^[a-f0-9]{40}$/);
    const audio = cloudinaryDestroyRequest({ cloudName: 'demo', apiKey: 'k', apiSecret: 's' }, 'message/u/2026/12/v.m4a', 'audio/mp4', 0);
    assert.equal(audio.url, 'https://api.cloudinary.com/v1_1/demo/video/destroy');
  });
});

describe('calls: ICE, screen share, consented recording', () => {
  async function connected(media: 'voice' | 'video' = 'video') {
    const { a, b } = await pair(s);
    const [sa, sb] = [await connect(s, a), await connect(s, b)];
    const incoming = waitFor(sb, 'call:incoming');
    const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media });
    const callId = inv.data!.callId;
    await incoming;
    assert.ok((await emitAck(sb, 'call:accept', { callId })).ok);
    return { a, b, sa, sb, callId, close: () => { sa.close(); sb.close(); } };
  }

  test('ICE servers: STUN + TURN for signed-in users only', async () => {
    const u = await signup(s);
    assert.equal((await api().get('/api/v1/calls/ice-servers')).status, 401);
    const r = await api().get('/api/v1/calls/ice-servers').set(auth(u));
    assert.equal(r.status, 200);
    assert.ok(r.body.iceServers[0].urls.some((x: string) => x.startsWith('stun:')));
    // a plain turn: URL now also comes over TCP (networks that block UDP)
    assert.deepEqual(r.body.iceServers[1], { urls: ['turn:turn.example.org:3478', 'turn:turn.example.org:3478?transport=tcp'], username: 'u', credential: 'p' });
    assert.throws(() => loadConfig({ NODE_ENV: 'test', TURN_URL: 'http://bad' }), /TURN_URL/);
    const bare = loadConfig({ NODE_ENV: 'test', TURN_URL: 'relay.example.com:3478, turns:relay.example.com:5349', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'c' });
    assert.deepEqual(bare.ice.iceServers.at(-1)!.urls, ['turn:relay.example.com:3478', 'turn:relay.example.com:3478?transport=tcp', 'turns:relay.example.com:5349'], 'a missing turn: prefix is added');
    // explicit transports stay as written, no duplicates, never a turns: added
    const exp = loadConfig({ NODE_ENV: 'test', TURN_URL: 'turn:r.example.com:3478?transport=udp, turn:r.example.com:80, turn:r.example.com:80?transport=tcp', TURN_USERNAME: 'u', TURN_CREDENTIAL: 'c' });
    assert.deepEqual(exp.ice.iceServers.at(-1)!.urls, ['turn:r.example.com:3478?transport=udp', 'turn:r.example.com:80', 'turn:r.example.com:80?transport=tcp']);
    assert.throws(() => loadConfig({ NODE_ENV: 'test', TURN_URL: 'turn:x:3478' }), /TURN_USERNAME/);
  });

  test('ICE servers with TURN_SECRET: a per-user TURN password that expires (coturn REST API)', () => {
    const cfg = loadConfig({ NODE_ENV: 'test', TURN_URL: 'turn:turn.example.org:3478', TURN_SECRET: 'a-long-shared-turn-secret', TURN_CREDENTIAL_TTL: '1h' });
    assert.equal(cfg.ice.iceServers.some((x) => x.credential), false, 'no shared password is handed out');
    const now = Date.UTC(2026, 0, 1);
    const r = iceServersFor(cfg.ice, 'user-1', now);
    const turn = r.iceServers.at(-1)!;
    assert.deepEqual(turn.urls, ['turn:turn.example.org:3478', 'turn:turn.example.org:3478?transport=tcp']);
    assert.equal(turn.username, `${now / 1000 + 3600}:user-1`);
    assert.equal(turn.credential, createHmac('sha1', 'a-long-shared-turn-secret').update(turn.username!).digest('base64'));
    assert.notEqual(iceServersFor(cfg.ice, 'user-2', now).iceServers.at(-1)!.credential, turn.credential);
    assert.equal(r.ttlSeconds, 1800, 'the app refreshes at half-life');
    assert.throws(() => loadConfig({ NODE_ENV: 'test', TURN_SECRET: 'a-long-shared-turn-secret' }), /TURN_URL/);
    assert.throws(() => loadConfig({ NODE_ENV: 'test', TURN_URL: 'turn:x:3478', TURN_SECRET: 'short' }), /16 characters/);
  });

  test('screen share start/stop reaches the other side; one sharer; video calls only; needs a connected call', async () => {
    const c = await connected();
    const started = waitFor(c.sb, 'call:screen-share-start');
    assert.ok((await emitAck(c.sa, 'call:screen-share-start', { callId: c.callId })).ok);
    assert.equal((await started).from, c.a.id);
    const busy = await emitAck(c.sb, 'call:screen-share-start', { callId: c.callId });
    assert.equal(busy.error?.code, 'already_sharing');
    const stopped = waitFor(c.sb, 'call:screen-share-stop');
    assert.ok((await emitAck(c.sa, 'call:screen-share-stop', { callId: c.callId })).ok);
    assert.equal((await stopped).from, c.a.id);
    c.close();

    const v = await connected('voice');
    assert.equal((await emitAck(v.sa, 'call:screen-share-start', { callId: v.callId })).error?.code, 'video_only');
    v.close();

    const { a, b } = await pair(s);
    const [sa, sb] = [await connect(s, a), await connect(s, b)];
    const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'video' });
    assert.equal((await emitAck(sa, 'call:screen-share-start', { callId: inv.data!.callId })).error?.code, 'call_not_connected');
    const stranger = await connect(s, await signup(s));
    assert.equal((await emitAck(stranger, 'call:screen-share-start', { callId: inv.data!.callId })).error?.code, 'not_in_call');
    sa.close(); sb.close(); stranger.close();
  });

  test('manual recording: the other side is told at once and can stop it', async () => {
    const c = await connected();
    const notice = waitFor(c.sb, 'call:recording-started');
    const r = await emitAck<{ recording: boolean; mode: string }>(c.sa, 'call:recording-start', { callId: c.callId, mode: 'manual' });
    assert.deepEqual(r.data, { recording: true, mode: 'manual' });
    assert.deepEqual(await notice, { callId: c.callId, by: c.a.id, mode: 'manual' });
    assert.equal((await emitAck(c.sb, 'call:recording-start', { callId: c.callId })).error?.code, 'already_recording');

    const stopped = waitFor(c.sa, 'call:recording-stopped');
    assert.ok((await emitAck(c.sb, 'call:recording-decline', { callId: c.callId })).ok);
    assert.deepEqual(await stopped, { callId: c.callId, by: c.b.id, reason: 'declined' });
    // auto-record doesn't come back in this call; asking again by hand is allowed (and announced)
    assert.equal((await emitAck(c.sa, 'call:recording-start', { callId: c.callId, mode: 'auto' })).error?.code, 'recording_declined');
    const again = waitFor(c.sb, 'call:recording-started');
    assert.ok((await emitAck(c.sa, 'call:recording-start', { callId: c.callId, mode: 'manual' })).ok);
    await again;
    const bye = waitFor(c.sb, 'call:recording-stopped');
    assert.ok((await emitAck(c.sa, 'call:recording-stop', { callId: c.callId })).ok);
    assert.equal((await bye).reason, 'stopped');
    c.close();
  });

  test('voice → video: turning video on in a voice call makes it a video call (peer told, screen share allowed)', async () => {
    const c = await connected('voice');
    assert.equal((await emitAck(c.sa, 'call:screen-share-start', { callId: c.callId })).error?.code, 'video_only');
    const told = waitFor(c.sb, 'call:media-state');
    const r = await emitAck<{ media: string }>(c.sa, 'call:media-state', { callId: c.callId, video: true, lowData: false });
    assert.equal(r.data?.media, 'video');
    const m = await told;
    assert.equal(m.media, 'video');
    assert.equal(m.video, true);
    assert.ok((await emitAck(c.sa, 'call:screen-share-start', { callId: c.callId })).ok);
    c.close();
  });

  test('auto-record mode is announced the same way; recording can’t start before the call connects; ending clears it', async () => {
    const c = await connected('voice');
    const notice = waitFor(c.sb, 'call:recording-started');
    assert.ok((await emitAck(c.sa, 'call:recording-start', { callId: c.callId, mode: 'auto' })).ok);
    assert.equal((await notice).mode, 'auto');
    const state = waitFor(c.sb, 'call:media-state');
    assert.ok((await emitAck(c.sa, 'call:media-state', { callId: c.callId, video: false, lowData: true })).ok);
    assert.equal((await state).lowData, true);
    assert.ok((await emitAck(c.sa, 'call:end', { callId: c.callId })).ok);
    assert.equal((await emitAck(c.sa, 'call:recording-start', { callId: c.callId })).error?.code, 'call_not_found');
    await expectNo(c.sb, 'call:recording-started', () => true, 150);
    c.close();
  });
});

test('cid helper sanity', () => assert.match(cid(), /^c/));
