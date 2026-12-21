/**
 * End-to-end encryption, server side: the server is an untrusted relay.
 *  - X3DH pre-key bundles: upload, atomic one-time-key pop (concurrent fetches never share a key),
 *    replenishment signals, identity-key change (reinstall) → contacts told, old keys dropped
 *  - store-and-forward relay: only opaque envelopes accepted (readable text refused), delivered live or
 *    queued, rows hold ciphertext only and are deleted on ACK (duplicate ACKs are harmless), 30-day TTL
 *  - encrypted attachments: only .enc blobs for chat files; the blob is deleted once everyone has it
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { pendingMessages } from '../src/db/schema.js';
import { isOpaqueEnvelope, purgeRelay } from '../src/services/relay.service.js';
import { auth, cid, connect, emitAck, expectNo, pair, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

const mediaDir = mkdtempSync(path.join(tmpdir(), 'pingup-e2ee-'));
let s: TestServer;
before(async () => {
  // the production default: the server refuses plaintext
  s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false', MEDIA_DIR: mediaDir });
});
after(async () => {
  await s.close();
  rmSync(mediaDir, { recursive: true, force: true });
});
const api = () => s.api;

const b64 = (n: number) => randomBytes(n).toString('base64');
let nextKeyId = 1;
const bundle = (over: Partial<{ identityKey: string; count: number; replace: boolean }> = {}) => ({
  registrationId: 1234,
  identityKey: over.identityKey ?? b64(32),
  signedPreKey: { keyId: 1, publicKey: b64(32), signature: b64(64) },
  oneTimePreKeys: Array.from({ length: over.count ?? 5 }, () => ({ keyId: nextKeyId++, publicKey: b64(32) })),
  replace: over.replace,
});
/** A structurally valid pairwise envelope body: header + base64 ciphertext (random bytes here). */
const opaque = (prekey = false) => JSON.stringify({
  v: 1, h: { dh: b64(32), pn: 0, n: 0 }, ct: b64(80),
  ...(prekey ? { pk: { ik: b64(32), ek: b64(32), spk: 1, opk: 7, reg: 1234 } } : {}),
});
const groupBody = () => JSON.stringify({ v: 1, d: JSON.parse(opaque(true)), g: { kid: 42, it: 0, ct: b64(60), sig: b64(64) } });

describe('pre-key bundles', () => {
  test('upload → count → fetch pops exactly one one-time key; empty pool still gives a bundle', async () => {
    const [alice, bob] = [await signup(s), await signup(s)];
    const b = bundle({ count: 3 });
    const up = await api().post('/api/v1/keys/bundle').set(auth(bob)).send(b);
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal(up.body.count, 3);
    const st = await api().get('/api/v1/keys/count').set(auth(bob));
    assert.deepEqual(st.body, { count: 3, identityKey: b.identityKey, signedPreKeyId: 1 });

    const got = new Set<number>();
    for (let i = 0; i < 3; i++) {
      const r = await api().get(`/api/v1/keys/bundle/${bob.id}`).set(auth(alice));
      assert.equal(r.status, 200);
      assert.equal(r.body.identityKey, b.identityKey);
      assert.deepEqual(r.body.signedPreKey, b.signedPreKey);
      got.add(r.body.oneTimePreKey.keyId);
    }
    assert.equal(got.size, 3, 'each fetch got a different one-time key');
    assert.equal((await api().get('/api/v1/keys/count').set(auth(bob))).body.count, 0);
    const empty = await api().get(`/api/v1/keys/bundle/${bob.id}`).set(auth(alice));
    assert.equal(empty.status, 200);
    assert.equal(empty.body.oneTimePreKey, null, 'no one-time key left → bundle without one (X3DH still works)');
  });

  test('concurrent fetches never hand out the same one-time key (atomic pop)', async () => {
    const [bob, ...askers] = [await signup(s), await signup(s), await signup(s), await signup(s), await signup(s)];
    await api().post('/api/v1/keys/bundle').set(auth(bob)).send(bundle({ count: 20 }));
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => api().get(`/api/v1/keys/bundle/${bob.id}`).set(auth(askers[i % askers.length]))));
    const ids = results.map((r) => r.body.oneTimePreKey?.keyId);
    assert.ok(ids.every((x) => typeof x === 'number'));
    assert.equal(new Set(ids).size, 20, 'no key handed out twice');
  });

  test('running low → the owner is told to replenish (keys:low), and replenishing adds keys', async () => {
    const [alice, bob] = [await signup(s), await signup(s)];
    await api().post('/api/v1/keys/bundle').set(auth(bob)).send(bundle({ count: 21 }));
    const sb = await connect(s, bob);
    try {
      const low = waitFor<{ count: number }>(sb, 'keys:low');
      await api().get(`/api/v1/keys/bundle/${bob.id}`).set(auth(alice)); // 20 left: fine
      await api().get(`/api/v1/keys/bundle/${bob.id}`).set(auth(alice)); // 19 left: low
      assert.equal((await low).count, 19);
      const more = await api().post('/api/v1/keys/bundle').set(auth(bob)).send({ ...bundle({ count: 100 }), identityKey: (await api().get('/api/v1/keys/count').set(auth(bob))).body.identityKey });
      assert.equal(more.body.count, 119);
      assert.equal(more.body.identityChanged, false);
    } finally {
      sb.close();
    }
  });

  test('identity key change (reinstall) → old one-time keys dropped, contacts get keys:changed', async () => {
    const { a, b } = await pair(s);
    await api().post('/api/v1/keys/bundle').set(auth(b)).send(bundle({ count: 5 }));
    const sa = await connect(s, a);
    try {
      const changed = waitFor<{ userId: string }>(sa, 'keys:changed');
      const fresh = bundle({ count: 2 });
      const r = await api().post('/api/v1/keys/bundle').set(auth(b)).send(fresh);
      assert.equal(r.body.identityChanged, true);
      assert.equal(r.body.count, 2, 'the 5 keys of the old install are gone');
      assert.equal((await changed).userId, b.id);
      const ids = await api().post('/api/v1/keys/identities').set(auth(a)).send({ userIds: [b.id] });
      assert.equal(ids.body.identities[b.id], fresh.identityKey);
    } finally {
      sa.close();
    }
  });

  test('bad bundles are refused (not base64, too many keys)', async () => {
    const u = await signup(s);
    const bad = await api().post('/api/v1/keys/bundle').set(auth(u)).send({ ...bundle(), identityKey: 'hello world' });
    assert.equal(bad.status, 400);
    const many = await api().post('/api/v1/keys/bundle').set(auth(u)).send(bundle({ count: 201 }));
    assert.equal(many.status, 400);
  });
});

describe('ciphertext-only relay', () => {
  test('plaintext is refused everywhere: message:send, REST send, edits, unencrypted chat uploads, readable envelopes', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      const r = await emitAck(sa, 'message:send', { chatId, clientMessageId: cid(), kind: 'text', text: 'hello in clear' });
      assert.equal(r.ok, false);
      assert.equal(r.error!.code, 'e2ee_required');
      const rest = await api().post(`/api/v1/chats/${chatId}/messages`).set(auth(a)).send({ clientMessageId: cid(), kind: 'text', text: 'hi' });
      assert.equal(rest.body.error.code, 'e2ee_required');
      const up = await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'message', mimeType: 'image/jpeg', size: 100 });
      assert.equal(up.body.error.code, 'e2ee_required');
      // an "envelope" that isn't ciphertext
      for (const body of [JSON.stringify({ text: 'hello in clear' }), JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 0 }, ct: 'not base64 at all!' }), 'hello']) {
        const x = await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body }] });
        assert.equal(x.ok, false);
        assert.equal(x.error!.code, 'not_encrypted', body);
      }
      assert.equal(isOpaqueEnvelope('prekey', opaque(false)), false, 'a "prekey" envelope must carry the X3DH header');
      assert.equal(isOpaqueEnvelope('group', groupBody()), true);
    } finally {
      sa.close();
    }
  });

  test('online recipient: delivered at once; the row is ciphertext only and is deleted on ACK (duplicate ACK is a no-op)', async () => {
    const { a, b, chatId } = await pair(s);
    const [sa, sb] = [await connect(s, a), await connect(s, b)];
    try {
      const messageId = cid();
      const body = opaque(true);
      const live = waitFor<{ id: string; messageId: string; senderId: string; chatId: string; type: string; body: string }>(sb, 'relay:message');
      const sent = await emitAck<{ accepted: number }>(sa, 'relay:send', { chatId, messageId, envelopes: [{ to: b.id, type: 'prekey', body }] });
      assert.equal(sent.ok, true, JSON.stringify(sent));
      assert.equal(sent.data!.accepted, 1);
      const got = await live;
      assert.deepEqual({ ...got, id: undefined, createdAt: undefined }, { id: undefined, createdAt: undefined, messageId, senderId: a.id, chatId, type: 'prekey', body });

      // zero plaintext: the stored row has exactly these columns, the body is the opaque envelope
      const rows = await s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.id, got.id));
      assert.equal(rows.length, 1);
      assert.deepEqual(Object.keys(rows[0]).sort(), ['body', 'chatId', 'createdAt', 'id', 'messageId', 'recipientId', 'senderId', 'seq', 'type']);
      assert.ok(isOpaqueEnvelope('prekey', rows[0].body));

      // someone else can't ACK it away
      const mallory = await signup(s);
      const sm = await connect(s, mallory);
      assert.equal((await emitAck<{ deleted: number }>(sm, 'message:ack', { ids: [got.id] })).data!.deleted, 0);
      sm.close();
      assert.equal((await s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.id, got.id))).length, 1);

      const ack = await emitAck<{ deleted: number }>(sb, 'message:ack', { ids: [got.id] });
      assert.equal(ack.data!.deleted, 1);
      assert.equal((await s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.id, got.id))).length, 0, 'gone from the server');
      const again = await emitAck<{ deleted: number }>(sb, 'message:ack', { ids: [got.id] });
      assert.equal(again.ok, true);
      assert.equal(again.data!.deleted, 0, 'a duplicate ACK is harmless');
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('offline recipient: queued, fetched in order after reconnect, resends are idempotent; the chat shows up for them', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      const ids = [cid(), cid(), cid()];
      for (const messageId of ids) await emitAck(sa, 'relay:send', { chatId, messageId, envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      const dup = await emitAck<{ accepted: number; duplicates: number }>(sa, 'relay:send', { chatId, messageId: ids[0], envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      assert.deepEqual([dup.data!.accepted, dup.data!.duplicates], [0, 1]);

      const p = await api().get('/api/v1/relay/pending').set(auth(b));
      assert.deepEqual(p.body.messages.map((m: { messageId: string }) => m.messageId), ids, 'oldest first');
      assert.equal(p.body.hasMore, false);
      const list = await api().get('/api/v1/chats').set(auth(b));
      const chat = list.body.chats.find((c: { id: string }) => c.id === chatId);
      assert.ok(chat, 'listed for the recipient');
      assert.equal(chat.lastMessage, null, 'the server has no message content to show');

      await api().post('/api/v1/relay/ack').set(auth(b)).send({ ids: p.body.messages.map((m: { id: string }) => m.id) });
      assert.equal((await api().get('/api/v1/relay/pending').set(auth(b))).body.messages.length, 0);
    } finally {
      sa.close();
    }
  });

  test('30-day TTL: undelivered envelopes expire', async () => {
    const { a, b, chatId } = await pair(s);
    await api().post('/api/v1/relay/send').set(auth(a)).send({ chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal((await api().get('/api/v1/relay/pending').set(auth(b))).body.messages.length, 1);
    assert.equal(await purgeRelay(s.ctx, new Date(Date.now() + 29 * 86_400_000)), 0, 'kept for 30 days');
    assert.ok((await purgeRelay(s.ctx, new Date(Date.now() + 31 * 86_400_000))) >= 1);
    assert.equal((await api().get('/api/v1/relay/pending').set(auth(b))).body.messages.length, 0);
  });

  test('blocked / not a member / self chat: refused or never delivered', async () => {
    const { a, b, chatId } = await pair(s);
    await api().put(`/api/v1/users/${a.id}/block`).set(auth(b));
    const r = await api().post('/api/v1/relay/send').set(auth(a)).send({ chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal(r.status, 200);
    assert.equal(r.body.accepted, 0, 'they blocked me: accepted, never delivered');
    assert.equal((await api().get('/api/v1/relay/pending').set(auth(b))).body.messages.length, 0);

    const self = await api().post('/api/v1/chats/self').set(auth(a)).send({});
    const s2 = await api().post('/api/v1/relay/send').set(auth(a)).send({ chatId: self.body.id, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal(s2.body.error.code, 'self_chat_local', '"Message yourself" never touches the server');
  });

  test('groups: envelopes for removed members are refused (the phone rotates its sender key)', async () => {
    const [owner, m1, m2] = [await signup(s), await signup(s), await signup(s)];
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Trip', memberIds: [m1.id, m2.id] });
    const groupId = g.body.chat.id as string;
    await api().delete(`/api/v1/groups/${groupId}/members/${m2.id}`).set(auth(owner));
    const sm2 = await connect(s, m2);
    try {
      const none = expectNo(sm2, 'relay:message');
      const r = await api().post('/api/v1/relay/send').set(auth(owner)).send({
        chatId: groupId, messageId: cid(),
        envelopes: [{ to: m1.id, type: 'group', body: groupBody() }, { to: m2.id, type: 'group', body: groupBody() }],
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.accepted, 1);
      assert.deepEqual(r.body.rejected, [m2.id]);
      await none;
      const notGroup = await api().post('/api/v1/relay/send').set(auth(owner)).send({ chatId: (await pair(s)).chatId, messageId: cid(), envelopes: [{ to: m1.id, type: 'group', body: groupBody() }] });
      assert.equal(notGroup.status, 404, 'not my chat');
    } finally {
      sm2.close();
    }
  });
});

describe('encrypted attachments', () => {
  async function uploadEnc(u: TestUser, bytes: Buffer) {
    const t = await api().post('/api/v1/media/upload-url').set(auth(u)).send({ purpose: 'message', mimeType: 'application/octet-stream', size: bytes.length });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.match(t.body.key, /\.enc$/);
    const up = new URL(t.body.uploadUrl);
    assert.equal((await api().put(up.pathname + up.search).set('Content-Type', 'application/octet-stream').send(bytes)).status, 201);
    return { key: t.body.key as string, url: t.body.publicUrl as string, file: path.join(mediaDir, t.body.key as string) };
  }

  test('only .enc blobs reach storage; deleted once every recipient ACKs the download', async () => {
    const [owner, m1, m2] = [await signup(s), await signup(s), await signup(s)];
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Pics', memberIds: [m1.id, m2.id] });
    const groupId = g.body.chat.id as string;
    const blob = randomBytes(300);
    const up = await uploadEnc(owner, blob);
    assert.ok(existsSync(up.file));
    const status = await api().post('/api/v1/media/upload-url').set(auth(owner)).send({ purpose: 'status', mimeType: 'application/octet-stream', size: 10 });
    assert.equal(status.status, 400, '.enc is for chat files only');

    await api().post('/api/v1/relay/send').set(auth(owner)).send({
      chatId: groupId, messageId: cid(), mediaKeys: [up.key, `message/${m1.id}/2026/01/${'0'.repeat(8)}-0000-0000-0000-000000000000.enc`],
      envelopes: [{ to: m1.id, type: 'group', body: groupBody() }, { to: m2.id, type: 'group', body: groupBody() }],
    });
    const r1 = await api().post('/api/v1/relay/media-downloaded').set(auth(m1)).send({ keys: [up.key] });
    assert.deepEqual(r1.body, { acked: 1, purged: 0 });
    assert.ok(existsSync(up.file), 'm2 still needs it');
    const sm2 = await connect(s, m2);
    const r2 = await emitAck<{ acked: number; purged: number }>(sm2, 'relay:media-downloaded', { keys: [up.key] });
    sm2.close();
    assert.deepEqual(r2.data, { acked: 1, purged: 1 });
    assert.equal(existsSync(up.file), false, 'everyone has it → the encrypted blob is deleted');
    const again = await api().post('/api/v1/relay/media-downloaded').set(auth(m2)).send({ keys: [up.key] });
    assert.deepEqual(again.body, { acked: 0, purged: 0 }, 'a duplicate ACK changes nothing');
  });
});

describe('hardening', () => {
  test('“Message yourself” comes back to the chat list when it is opened again after being deleted', async () => {
    const a = await signup(s);
    const { body: self } = await api().post('/api/v1/chats/self').set(auth(a)).send({});
    const id = (self.chat?.id ?? self.id) as string;
    assert.ok(id);
    assert.equal((await api().delete(`/api/v1/chats/${id}`).set(auth(a))).status < 300, true);
    const listed = async () => ((await api().get('/api/v1/chats').set(auth(a))).body.chats as { id: string }[]).some((c) => c.id === id);
    assert.equal(await listed(), false);
    await api().post('/api/v1/chats/self').set(auth(a)).send({});
    assert.equal(await listed(), true);
  });

  test('plaintext can’t sneak in through reactions or poll votes either', async () => {
    const [a] = [await signup(s)];
    const id = '00000000-0000-4000-8000-000000000001';
    const r = await api().put(`/api/v1/messages/${id}/reaction`).set(auth(a)).send({ emoji: '👍' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'e2ee_required');
    const v = await api().post(`/api/v1/messages/${id}/vote`).set(auth(a)).send({ optionIds: ['00000000-0000-4000-8000-000000000002'] });
    assert.equal(v.status, 400);
    assert.equal(v.body.error.code, 'e2ee_required');
  });

  test('one-time keys can’t be drained: 5 per requester per hour, then bundles come without one', async () => {
    const [victim, greedy, other] = [await signup(s), await signup(s), await signup(s)];
    await api().post('/api/v1/keys/bundle').set(auth(victim)).send(bundle({ count: 20 }));
    const popped: (number | null)[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await api().get(`/api/v1/keys/bundle/${victim.id}`).set(auth(greedy));
      assert.equal(r.status, 200);
      assert.ok(r.body.identityKey && r.body.signedPreKey, 'the bundle itself is always served');
      popped.push(r.body.oneTimePreKey?.keyId ?? null);
    }
    assert.equal(popped.filter((k) => k !== null).length, 5);
    assert.equal((await api().get('/api/v1/keys/count').set(auth(victim))).body.count, 15, 'the rest stay for real contacts');
    const fair = await api().get(`/api/v1/keys/bundle/${victim.id}`).set(auth(other));
    assert.ok(fair.body.oneTimePreKey, 'someone else still gets one');
  });

  test('group messages send their shared ciphertext once; the server rebuilds each envelope', async () => {
    const [owner, m1, m2] = [await signup(s), await signup(s), await signup(s)];
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Big', memberIds: [m1.id, m2.id] });
    const groupId = g.body.chat.id as string;
    const shared = { kid: 9, it: 3, ct: b64(60), sig: b64(64) };
    const d = JSON.parse(opaque(true));
    const messageId = cid();
    const r = await api().post('/api/v1/relay/send').set(auth(owner)).send({
      chatId: groupId, messageId, group: JSON.stringify(shared),
      envelopes: [{ to: m1.id, type: 'group', body: JSON.stringify({ v: 1, d }) }, { to: m2.id, type: 'group', body: JSON.stringify({ v: 1 }) }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.accepted, 2);
    const rows = await s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.messageId, messageId));
    const byTo = new Map(rows.map((x) => [x.recipientId, JSON.parse(x.body)]));
    assert.deepEqual(byTo.get(m1.id), { v: 1, d, g: shared });
    assert.deepEqual(byTo.get(m2.id), { v: 1, g: shared });
    // readable text can't ride in the shared part, and envelopes can't carry their own g as well
    const bad = await api().post('/api/v1/relay/send').set(auth(owner)).send({
      chatId: groupId, messageId: cid(), group: JSON.stringify({ kid: 1, it: 0, ct: 'hello there!', sig: b64(64) }), envelopes: [{ to: m1.id, type: 'group', body: '{"v":1}' }],
    });
    assert.equal(bad.status, 400);
    const twice = await api().post('/api/v1/relay/send').set(auth(owner)).send({
      chatId: groupId, messageId: cid(), group: JSON.stringify(shared), envelopes: [{ to: m1.id, type: 'group', body: groupBody() }],
    });
    assert.equal(twice.status, 400);
  });

  test('an encrypted upload that is never sent is still deleted by the TTL sweep', async () => {
    const { cleanupRelayMedia } = await import('../src/services/relay.service.js');
    const u = await signup(s);
    const t = await api().post('/api/v1/media/upload-url').set(auth(u)).send({ purpose: 'message', mimeType: 'application/octet-stream', size: 50 });
    const up = new URL(t.body.uploadUrl);
    await api().put(up.pathname + up.search).set('Content-Type', 'application/octet-stream').send(randomBytes(50));
    const file = path.join(mediaDir, t.body.key as string);
    assert.ok(existsSync(file));
    await cleanupRelayMedia(s.ctx, new Date());
    assert.ok(existsSync(file), 'not before the TTL');
    await cleanupRelayMedia(s.ctx, new Date(Date.now() + 15 * 86_400_000));
    assert.equal(existsSync(file), false);
  });
});
