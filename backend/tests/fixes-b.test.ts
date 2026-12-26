/// <reference types="node" />
/** Messaging, status, group and call fixes from the 24 December 2026 review (numbers = the report's). */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { AppContext } from '../src/context.js';
import { MIGRATIONS_DIR } from '../src/db/index.js';
import * as schema from '../src/db/schema.js';
import { callEvents, callParticipants, calls, chatMembers, chats, groupJoinRequests, pendingMessages, relayMedia, relayMediaRecipients, statuses, users } from '../src/db/schema.js';
import type { GroupCallManager } from '../src/services/groupcall.service.js';
import { cleanupRelayMedia, pushLeftWaiting } from '../src/services/relay.service.js';
import { feed, postStatus, purgeExpiredStatuses } from '../src/services/status.service.js';
import { auth, cid, connect, emitAck, expectNo, pair, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
const mediaDir = mkdtempSync(path.join(tmpdir(), 'pingup-fixes-b-'));
before(async () => { s = await startTestServer({ MEDIA_DIR: mediaDir, CALL_RECONNECT_GRACE_SECONDS: '2', CALL_RING_TIMEOUT_SECONDS: '20' }); });
after(async () => {
  await s.close();
  rmSync(mediaDir, { recursive: true, force: true });
});
const api = () => s.api;
const T = { timeout: 120_000 };
type Room = { roomId: string; joined: string[]; peers: string[]; waiting: boolean };

const b64 = (n: number) => randomBytes(n).toString('base64');
let nextKeyId = 1;
const uploadKeys = async (u: TestUser, count = 25) => {
  const r = await api().post('/api/v1/keys/bundle').set(auth(u)).send({
    registrationId: 1, identityKey: b64(32), signedPreKey: { keyId: 1, publicKey: b64(32), signature: b64(64) },
    oneTimePreKeys: Array.from({ length: count }, () => ({ keyId: nextKeyId++, publicKey: b64(32) })),
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
const bundles = (u: TestUser, userIds: string[]) => api().post('/api/v1/keys/bundles').set(auth(u)).send({ userIds });
const opaque = () => JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 0 }, ct: b64(80) });
const groupBody = () => JSON.stringify({ v: 1, g: { kid: 42, it: 0, ct: b64(60), sig: b64(64) } });
const relay = (u: TestUser, chatId: string, to: string[], extra: object = {}, group = false) =>
  api().post('/api/v1/relay/send').set(auth(u)).send({ chatId, messageId: cid(), envelopes: to.map((id) => ({ to: id, type: group ? 'group' : 'msg', body: group ? groupBody() : opaque() })), ...extra });
const newGroup = async (owner: TestUser, members: TestUser[], title = 'Trip') => {
  // members must be contacts of the owner to be added directly
  for (const m of members) for (const [x, y] of [[owner, m], [m, owner]]) await api().post('/api/v1/chats/direct').set(auth(x)).send({ userId: y.id });
  const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title, memberIds: members.map((m) => m.id) });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  return g.body.chat.id as string;
};
const block = (u: TestUser, target: TestUser) => api().put(`/api/v1/users/${target.id}/block`).set(auth(u));
const current = async (u: TestUser) => (await api().get('/api/v1/calls/current').set(auth(u))).body;
const file = (purpose: 'status' | 'avatar', owner: string) => {
  const key = `${purpose}/${owner}/2026/12/${randomUUID()}.jpg`;
  const at = path.join(mediaDir, key);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, 'x');
  return { key, at, url: `${s.url}/media/${key}` };
};
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await sleep(20); return ok(); };
const closeAll = (...sockets: (Socket | undefined)[]) => { for (const x of sockets) x?.close(); };

describe('keys and group messages (7, 14, 40)', T, () => {
  test('POST /keys/bundles: everyone at once, each with their own one-time key; nobody makes it fail', async () => {
    const [me, a, b, noKeys, blocked] = await Promise.all([1, 2, 3, 4, 5].map(() => signup(s)));
    for (const u of [a, b, blocked]) await uploadKeys(u, 2);
    await block(blocked, me);
    const r = await bundles(me, [a.id, b.id, noKeys.id, blocked.id, randomUUID()]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.bundles.map((x: { userId: string }) => x.userId).sort(), [a.id, b.id].sort());
    assert.ok(r.body.bundles.every((x: { oneTimePreKey: unknown; identityKey: string }) => x.oneTimePreKey && x.identityKey));
    assert.equal(r.body.missing.length, 3);
    // exactly one key was taken from each
    for (const u of [a, b]) assert.equal((await api().get('/api/v1/keys/count').set(auth(u))).body.count, 1);
    assert.equal((await api().get('/api/v1/keys/count').set(auth(blocked))).body.count, 2);
    const again = await bundles(me, [a.id]);
    assert.notDeepEqual(again.body.bundles[0].oneTimePreKey, r.body.bundles.find((x: { userId: string }) => x.userId === a.id).oneTimePreKey);
    assert.equal((await bundles(me, [a.id])).body.bundles[0].oneTimePreKey, null, 'out of one-time keys: still a bundle');
    assert.equal((await bundles(me, Array.from({ length: 101 }, () => randomUUID()))).status, 400);
    assert.equal((await bundles(me, [])).status, 400);
  });

  test('a blocked pair in the same group gets each other’s keys and group messages; one-to-one stays blocked', async () => {
    const [owner, a, b] = await Promise.all([signup(s), signup(s), signup(s)]);
    const gid = await newGroup(owner, [a, b]);
    const direct = (await api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id })).body.id as string;
    await Promise.all([uploadKeys(a), uploadKeys(b)]);
    await block(b, a);
    for (const [x, y] of [[a, b], [b, a]]) {
      assert.deepEqual((await bundles(x, [y.id])).body.missing, []);
      assert.equal((await api().get(`/api/v1/keys/bundle/${y.id}`).set(auth(x))).status, 200, 'the installed app asks one by one');
      assert.equal((await relay(x, gid, [y.id], {}, true)).body.accepted, 1);
    }
    assert.equal((await relay(a, direct, [b.id])).body.accepted, 0);
    assert.equal((await relay(b, direct, [a.id])).body.error.code, 'you_blocked');
    // no longer in the group together: hidden again
    await api().post(`/api/v1/groups/${gid}/exit`).set(auth(b));
    assert.deepEqual((await bundles(a, [b.id])).body.missing, [b.id]);
  });
});

describe('waiting messages are announced when a phone drops off (22)', T, () => {
  // muted chats get a quiet 'delivered' push (for ✓✓), not an announcement
  const sentTo = (u: TestUser) => s.push.sent.filter((x) => x.userId === u.id && x.payload.data?.type !== 'delivered').map((x) => x.payload);

  test('one push per chat for what was never collected; not for muted chats, receipts, or twice', async () => {
    const [b, a, c, muted] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const chat = async (x: TestUser) => (await api().post('/api/v1/chats/direct').set(auth(x)).send({ userId: b.id })).body.id as string;
    const [ca, cc, cm] = [await chat(a), await chat(c), await chat(muted)];
    // b knows them (not message requests, which get one quiet summary instead)
    for (const x of [a, c, muted]) await api().post(`/api/v1/chats/${(await api().post('/api/v1/chats/direct').set(auth(b)).send({ userId: x.id })).body.id}/accept`).set(auth(b));
    await api().post('/api/v1/chats/actions').set(auth(b)).send({ chatIds: [cm], action: 'mute' });
    let sb = await connect(s, b);
    const got: { id: string; chatId: string }[] = [];
    sb.on('relay:message', (m) => got.push(m));
    s.push.sent.length = 0;
    await relay(a, ca, [b.id]);
    await relay(a, ca, [b.id]);
    await relay(c, cc, [b.id], { control: true });
    await relay(muted, cm, [b.id]);
    await sleep(100);
    assert.equal(sentTo(b).length, 0, 'online: no push');
    sb.close();
    await sleep(2_400);
    // plus mid (message id), to (recipient) and dk (signed delivery code for ✓✓ while closed)
    assert.deepEqual(sentTo(b).map(({ data }) => ({ type: data?.type, chatId: data?.chatId, senderId: data?.senderId, group: data?.group })), [{ type: 'message', chatId: ca, senderId: a.id, group: '0' }]);
    const d = sentTo(b)[0]?.data ?? {};
    assert.ok(d.dk && d.mid && d.to === b.id);

    // back and gone again without collecting: already announced
    sb = await connect(s, b);
    sb.close();
    await sleep(2_400);
    assert.equal(sentTo(b).length, 1);

    // sent while offline: pushed at once, and not again at the next drop
    await relay(a, ca, [b.id]);
    await sleep(100);
    assert.equal(sentTo(b).length, 2);
    sb = await connect(s, b);
    sb.close();
    await sleep(2_400);
    assert.equal(sentTo(b).length, 2);
  });

  test('a quick reconnect, or messages already collected, need no push', async () => {
    const { a, b, chatId } = await pair(s);
    let sb = await connect(s, b);
    const got = waitFor<{ id: string }>(sb, 'relay:message');
    s.push.sent.length = 0;
    await relay(a, chatId, [b.id]);
    assert.ok((await emitAck(sb, 'message:ack', { ids: [(await got).id] })).ok);
    await relay(a, chatId, [b.id]);
    sb.close();
    await sleep(200);
    sb = await connect(s, b);
    await sleep(2_300);
    assert.equal(sentTo(b).length, 0);
    await api().post('/api/v1/relay/ack').set(auth(b)).send({ ids: (await s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.recipientId, b.id))).map((r) => r.id) });
    sb.close();
    await sleep(2_300);
    assert.equal(sentTo(b).length, 0, 'nothing waiting');
  });
});

test('after a restart, what the previous run never announced is pushed once, not the old or the online', T, async () => {
  const [a, off, on, old, late] = await Promise.all([1, 2, 3, 4, 5].map(() => signup(s)));
  const startedAt = new Date();
  const add = async (to: TestUser, minutesAgo: number) => {
    const chatId = (await api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: to.id })).body.id as string;
    await s.ctx.db.insert(pendingMessages).values({ messageId: cid(), senderId: a.id, recipientId: to.id, chatId, type: 'msg', body: 'x', pushKind: 'message', createdAt: new Date(startedAt.getTime() - minutesAgo * 60_000) });
  };
  await add(off, 5);
  await add(off, 3);
  await add(off, 60 * 24);
  await add(on, 5);
  await add(old, 60 * 24);
  await add(late, -1);
  const socket = await connect(s, on);
  s.push.sent.length = 0;
  await Promise.all([pushLeftWaiting(s.ctx, startedAt), pushLeftWaiting(s.ctx, startedAt)]);
  await pushLeftWaiting(s.ctx, startedAt);
  assert.deepEqual(s.push.sent.map((x) => x.userId), [off.id]);
  socket.close();
});

test('slow mode: an app that doesn’t know it gets rate_limited, so it keeps the message', T, async () => {
  const [owner, a] = await Promise.all([signup(s), signup(s)]);
  const gid = await newGroup(owner, [a]);
  assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ slowModeSeconds: 30 })).status, 200);
  assert.equal((await relay(a, gid, [owner.id], {}, true)).status, 200);
  const code = async (extra: object) => {
    const socket = await connect(s, a, extra);
    const r = await emitAck(socket, 'relay:send', { chatId: gid, messageId: cid(), envelopes: [{ to: owner.id, type: 'group', body: groupBody() }] });
    socket.close();
    return r.error?.code;
  };
  assert.equal(await code({}), 'rate_limited');
  assert.equal(await code({ caps: ['slow_mode'] }), 'slow_mode');
  for (const caps of ['slow_mode', { 0: 'slow_mode' }, ['slow_mode', 1], ['slow_mode', 'x'.repeat(33)], Array(17).fill('slow_mode')]) assert.equal(await code({ caps }), 'rate_limited');
});

describe('status (59, 66, 113)', T, () => {
  test('the same clientId posts once, also when both requests arrive together', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const post = (u: TestUser, clientId?: string) => api().post('/api/v1/statuses').set(auth(u)).send({ kind: 'text', text: 'hi', clientId });
    const id = cid();
    const first = await post(a, id);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal((await post(a, id)).body.id, first.body.id);
    const both = cid();
    const [x, y] = await Promise.all([post(a, both), post(a, both)]);
    assert.equal(x.body.id, y.body.id);
    assert.notEqual((await post(b, id)).body.id, first.body.id, 'another person’s id is their own');
    await post(a);
    await post(a);
    assert.equal((await api().get('/api/v1/statuses').set(auth(a))).body.mine.length, 4);
    assert.equal((await post(a, 'x'.repeat(65))).status, 400);
  });

  test('audience settings still decide who sees a status, old and new', async () => {
    const me = await signup(s);
    const [c1, c2, c3] = await Promise.all([signup(s), signup(s), signup(s)]);
    for (const c of [c1, c2, c3]) for (const [x, y] of [[me, c], [c, me]]) await api().post('/api/v1/chats/direct').set(auth(x)).send({ userId: y.id });
    await block(c3, me);
    await api().put('/api/v1/statuses/close-friends').set(auth(me)).send({ userIds: [c2.id, c3.id] });
    const sees = async (u: TestUser, id: string) => JSON.stringify((await feed(s.ctx, u.id)).updates).includes(id);
    for (const [audience, extra, expected] of [
      ['contacts', {}, [true, true]],
      ['except', { except: [c1.id] }, [false, true]],
      ['only', { only: [c1.id] }, [true, false]],
    ] as const) {
      await api().put('/api/v1/statuses/audience').set(auth(me)).send({ audience, ...extra });
      const st = await postStatus(s.ctx, me.id, { kind: 'text', text: audience });
      const check = async (label: string) => assert.deepEqual([await sees(c1, st.id), await sees(c2, st.id), await sees(c3, st.id)], [...expected, false], `${audience} ${label}`);
      await check('posted now');
      // a status from before the audience was stored follows the current setting
      await s.ctx.db.update(statuses).set({ viewers: null }).where(eq(statuses.id, st.id));
      await check('older');
    }
    const close = await postStatus(s.ctx, me.id, { kind: 'text', text: 'close', audience: 'close_friends' });
    assert.deepEqual([await sees(c1, close.id), await sees(c2, close.id), await sees(c3, close.id)], [false, true, false]);
  });

  test('the feed and posting need as many queries for 1 contact as for 6', async () => {
    let n = 0;
    const db = new Proxy(s.ctx.db, { get: (t, k) => { if (['select', 'selectDistinct', 'execute'].includes(String(k))) n += 1; const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } });
    const ctx: AppContext = { ...s.ctx, db };
    const me = await signup(s);
    const befriend = async () => {
      const c = await signup(s);
      for (const [x, y] of [[me, c], [c, me]]) await api().post('/api/v1/chats/direct').set(auth(x)).send({ userId: y.id });
      const st = await postStatus(s.ctx, c.id, { kind: 'text', text: 'hey' });
      await s.ctx.db.update(statuses).set({ viewers: null }).where(eq(statuses.id, st.id));
    };
    const cost = async (fn: () => Promise<unknown>) => { n = 0; await fn(); return n; };
    await befriend();
    await postStatus(s.ctx, me.id, { kind: 'text', text: 'mine' });
    const one = [await cost(() => feed(ctx, me.id)), await cost(() => postStatus(ctx, me.id, { kind: 'text', text: 'x' }))];
    for (let i = 0; i < 5; i++) await befriend();
    assert.equal((await feed(s.ctx, me.id)).updates.length, 6);
    assert.deepEqual([await cost(() => feed(ctx, me.id)), await cost(() => postStatus(ctx, me.id, { kind: 'text', text: 'x' }))], one);
  });

  test('a storage error keeps only that status for the next cleanup', async () => {
    const u = await signup(s);
    const add = async () => {
      const f = file('status', u.id);
      const [row] = await s.ctx.db.insert(statuses).values({ userId: u.id, kind: 'image', media: { url: f.url, key: f.key, mimeType: 'image/jpeg', size: 1 }, expiresAt: new Date(Date.now() - 2 * 3_600_000) }).returning();
      return { ...f, id: row.id };
    };
    const [bad, good] = [await add(), await add()];
    // a folder in the file's place can't be deleted as a file
    rmSync(bad.at);
    mkdirSync(bad.at);
    const left = async () => (await s.ctx.db.select({ id: statuses.id }).from(statuses).where(inArray(statuses.id, [bad.id, good.id]))).map((r) => r.id);
    await purgeExpiredStatuses(s.ctx);
    assert.equal(existsSync(good.at), false, 'the others are still cleaned up');
    assert.deepEqual(await left(), [bad.id]);
    rmdirSync(bad.at);
    writeFileSync(bad.at, 'x');
    await purgeExpiredStatuses(s.ctx);
    assert.equal(existsSync(bad.at), false, 'tried again');
    assert.deepEqual(await left(), []);
  });
});

test('a reshare going keeps the owner’s file; the owner deleting removes it and ends the reshares', T, async () => {
  const [u, other] = await Promise.all([signup(s), signup(s)]);
  const f = file('status', u.id);
  const add = async (owner: TestUser) => (await s.ctx.db.insert(statuses).values({ userId: owner.id, kind: 'image', media: { url: f.url, key: f.key, mimeType: 'image/jpeg', size: 1 }, expiresAt: new Date(Date.now() + 3_600_000) }).returning())[0].id;
  const [first, reshare, reshare2] = [await add(u), await add(other), await add(other)];
  await api().delete(`/api/v1/statuses/${reshare}`).set(auth(other));
  await sleep(300);
  assert.equal(existsSync(f.at), true, 'the original still shows it');
  await api().delete(`/api/v1/statuses/${first}`).set(auth(u));
  assert.ok(await until(() => !existsSync(f.at)));
  const [r2] = await s.ctx.db.select().from(statuses).where(eq(statuses.id, reshare2));
  assert.ok(!r2 || r2.expiresAt.getTime() <= Date.now(), 'the other reshare ended too');
});

describe('groups and chats (32, 33, 34, 117)', T, () => {
  test('someone who left or was removed no longer gets the group’s details', async () => {
    const [owner, a, b] = await Promise.all([signup(s), signup(s), signup(s)]);
    const gid = await newGroup(owner, [a, b]);
    await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ description: 'Secret plan' });
    await api().delete(`/api/v1/groups/${gid}/members/${a.id}`).set(auth(owner));
    const gone = (await api().get(`/api/v1/groups/${gid}`).set(auth(a))).body;
    assert.equal(gone.left, true);
    assert.equal(gone.title, 'Trip');
    assert.deepEqual([gone.members, gone.description, gone.inviteCode, gone.requests], [[], null, null, []]);
    const member = (await api().get(`/api/v1/groups/${gid}`).set(auth(b))).body;
    assert.equal(member.members.length, 2);
    assert.equal(member.description, 'Secret plan');
  });

  test('a block stops the disappearing-messages line in a one-to-one chat, both ways', async () => {
    const { a, b, chatId } = await pair(s);
    const set = (u: TestUser) => api().put(`/api/v1/chats/${chatId}/disappearing`).set(auth(u)).send({ seconds: 86_400 });
    await block(b, a);
    for (const u of [a, b]) assert.equal((await set(u)).body.error?.code, 'user_unavailable');
    const [chat] = await s.ctx.db.select().from(chats).where(eq(chats.id, chatId));
    assert.equal(chat.disappearingSeconds, 0);
    await api().delete(`/api/v1/users/${a.id}/block`).set(auth(b));
    assert.equal((await set(a)).status, 200);
  });

  test('a replaced group photo is deleted, unless it is still used elsewhere', async () => {
    const [owner, m] = await Promise.all([signup(s), signup(s)]);
    const [g1, g2] = [await newGroup(owner, [m]), await newGroup(owner, [m], 'Two')];
    const [one, two] = [file('avatar', owner.id), file('avatar', owner.id)];
    const set = async (u: TestUser, gid: string, avatarUrl: string | null) => assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(u)).send({ avatarUrl })).status, 200);
    await set(owner, g1, one.url);
    await set(owner, g2, one.url);
    await set(owner, g1, two.url);
    await sleep(200);
    assert.equal(existsSync(one.at), true, 'the other group still shows it');
    await set(owner, g2, null);
    assert.ok(await until(() => !existsSync(one.at)));
    // changed by someone else: the first uploader's file goes too
    await set(m, g1, file('avatar', m.id).url);
    assert.ok(await until(() => !existsSync(two.at)));
  });

  test('approving someone into a full group keeps their request', async () => {
    const [owner, m, joiner] = await Promise.all([signup(s), signup(s), signup(s)]);
    const gid = await newGroup(owner, [m]);
    await s.ctx.db.insert(groupJoinRequests).values({ chatId: gid, userId: joiner.id });
    const extra = await s.ctx.db.insert(users).values(Array.from({ length: 254 }, (_, i) => ({ name: 'Full', username: `full_${i}`, email: `full${i}@example.com` }))).returning({ id: users.id });
    await s.ctx.db.insert(chatMembers).values(extra.map((u) => ({ chatId: gid, userId: u.id })));
    const answer = () => api().post(`/api/v1/groups/${gid}/requests/${joiner.id}`).set(auth(owner)).send({ approve: true });
    assert.equal((await answer()).body.error?.code, 'group_full');
    await s.ctx.db.delete(users).where(eq(users.id, extra[0].id));
    assert.equal((await answer()).body.approved, true);
    await s.ctx.db.delete(users).where(inArray(users.id, extra.map((u) => u.id)));
  });
});

describe('calls (93, 99, 100, 101, 115, 116, 118)', T, () => {
  test('GET /calls/current: ringing, ongoing, joined, waiting, nothing', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      assert.deepEqual(await current(a), { direct: null, group: null });
      const callId = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      assert.deepEqual((await current(a)).direct, { callId, state: 'ringing', role: 'caller', heldByMe: false, heldByPeer: false, media: 'voice', sharing: null });
      assert.deepEqual((await current(b)).direct, { callId, state: 'ringing', role: 'callee', heldByMe: false, heldByPeer: false, media: 'voice', sharing: null });
      await emitAck(sb, 'call:accept', { callId });
      assert.deepEqual((await current(b)).direct, { callId, state: 'ongoing', role: 'callee', heldByMe: false, heldByPeer: false, media: 'voice', sharing: null });
      await emitAck(sa, 'call:end', { callId });
      assert.deepEqual(await current(b), { direct: null, group: null });

      const roomId = (await emitAck<Room>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' })).data!.roomId;
      assert.deepEqual((await current(a)).group, { roomId, state: 'joined' });
      const gb = (await current(b)).group;
      assert.deepEqual([gb.roomId, gb.state, gb.incoming?.roomId], [roomId, 'ringing', roomId]); // + the ring payload again
      await emitAck(sa, 'gcall:leave', { roomId });

      const link = (await api().post('/api/v1/calls/links').set(auth(a)).send({ media: 'voice', requireApproval: true })).body;
      const open = (await emitAck<Room>(sa, 'gcall:link-join', { code: link.code })).data!;
      await emitAck(sc, 'gcall:link-join', { code: link.code });
      assert.deepEqual((await current(c)).group, { roomId: open.roomId, state: 'waiting' });

      // 116: c takes another call while waiting → can't also be let in
      await emitAck(sb, 'call:invite', { toUserId: c.id, media: 'voice' });
      const told = waitFor(sc, 'gcall:ended', (p) => p.reason === 'not_admitted');
      const r = await emitAck(sa, 'gcall:admit', { roomId: open.roomId, userId: c.id, allow: true });
      assert.equal(r.error?.code, 'busy');
      await told;
      assert.equal((await current(c)).group, null);
      await emitAck(sa, 'gcall:leave', { roomId: open.roomId });
    } finally {
      closeAll(sa, sb, sc);
    }
  });

  test('a ringing caller who drops for a moment keeps ringing; one who stays away ends the call', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const sb = await connect(s, b);
    let sa = await connect(s, a);
    try {
      const callId = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      const quiet = expectNo(sb, 'call:ended', () => true, 700);
      sa.close();
      await sleep(300);
      sa = await connect(s, a);
      await quiet;
      assert.equal((await current(a)).direct.state, 'ringing');
      await sleep(2_000);
      assert.equal((await current(b)).direct?.callId, callId, 'the waiting timer was cleared');
      const ended = waitFor(sb, 'call:ended', () => true, 4_000);
      sa.close();
      assert.equal((await ended).callId, callId);
      assert.equal((await current(b)).direct, null);
    } finally {
      closeAll(sa, sb);
    }
  });

  test('answered while the caller was away: they hear it on return, until their media starts', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const sb = await connect(s, b);
    let sa = await connect(s, a);
    // listeners exist before the phone connects, like the app's
    const reconnect = async () => {
      const x = ioClient(s.url, { auth: { token: a.accessToken }, transports: ['websocket'], reconnection: false, forceNew: true, autoConnect: false });
      const heard: string[] = [];
      x.on('call:accepted', (p: { callId: string }) => heard.push(p.callId));
      x.connect();
      await sleep(400);
      return { x, heard };
    };
    try {
      const callId = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      sa.close();
      await sleep(300);
      assert.ok((await emitAck(sb, 'call:accept', { callId })).ok);
      const back = await reconnect();
      sa = back.x;
      assert.deepEqual(back.heard, [callId]);
      assert.ok((await emitAck(sa, 'call:offer', { callId, sdp: { type: 'offer', sdp: 'v=0' } })).ok);
      sa.close();
      await sleep(300);
      const again = await reconnect();
      sa = again.x;
      assert.deepEqual(again.heard, [], 'media already set up');
      await emitAck(sa, 'call:end', { callId });
    } finally {
      closeAll(sa, sb);
    }
  });

  test('calling again from a reopened app ends my own call that still rings', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    let sa = await connect(s, a);
    const [sb, sc] = await Promise.all([connect(s, b), connect(s, c)]);
    const reopen = async () => { sa.close(); await sleep(200); sa = await connect(s, a); };
    try {
      const first = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      const twice = await emitAck(sa, 'call:invite', { toUserId: c.id, media: 'voice' });
      assert.equal(twice.error?.code, 'already_in_call', 'a double tap is still refused');
      const stopped = waitFor(sb, 'call:ended', (p) => p.callId === first);
      await reopen();
      const second = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: c.id, media: 'voice' });
      assert.ok(second.ok, JSON.stringify(second.error));
      await stopped;
      await reopen();
      const group = await emitAck<Room>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      assert.ok(group.ok, JSON.stringify(group.error));
      assert.equal((await current(c)).direct, null);
      await emitAck(sa, 'gcall:leave', { roomId: group.data!.roomId });
      // answered, but the reopened app never set up its media: over for both sides too
      const lost = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      await emitAck(sb, 'call:accept', { callId: lost });
      assert.equal((await emitAck(sa, 'call:invite', { toUserId: c.id, media: 'voice' })).error?.code, 'already_in_call', 'same connection');
      await reopen();
      const over = waitFor(sb, 'call:ended', (p) => p.callId === lost);
      const next = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: c.id, media: 'voice' });
      assert.ok(next.ok, JSON.stringify(next.error));
      await over;
      await emitAck(sa, 'call:end', { callId: next.data!.callId });
      // a call with media running is never dropped this way
      const callId = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      await emitAck(sb, 'call:accept', { callId });
      await emitAck(sa, 'call:offer', { callId, sdp: { type: 'offer', sdp: 'v=0' } });
      await reopen();
      assert.equal((await emitAck(sa, 'call:invite', { toUserId: c.id, media: 'voice' })).error?.code, 'already_in_call');
      await emitAck(sa, 'call:end', { callId });
    } finally {
      closeAll(sa, sb, sc);
    }
  });

  test('missed call into a dead connection is pushed once it drops; not when the app had answered', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const sa = await connect(s, a);
    let sb = await connect(s, b);
    const missed = () => s.push.sent.filter((x) => x.userId === b.id && x.payload.data?.type === 'missed_call').length;
    const ring = async (reached: boolean) => {
      s.push.sent.length = 0;
      const callId = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      if (reached) await emitAck(sb, 'call:ringing', { callId });
      await emitAck(sa, 'call:end', { callId });
      assert.equal(missed(), 0);
      sb.close();
      await sleep(400);
    };
    try {
      await ring(false);
      assert.equal(missed(), 1);
      sb = await connect(s, b);
      await ring(true);
      assert.equal(missed(), 0);
    } finally {
      closeAll(sa, sb);
    }
  });

  test('missed calls from two people into a dead connection are both pushed', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      s.push.sent.length = 0;
      for (const x of [sa, sc]) {
        const callId = (await emitAck<{ callId: string }>(x, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
        await emitAck(x, 'call:end', { callId });
      }
      sb.close();
      const missed = () => s.push.sent.filter((x) => x.userId === b.id && x.payload.data?.type === 'missed_call').map((x) => x.payload.data!.callerId).sort();
      await until(() => missed().length >= 2);
      assert.deepEqual(missed(), [a.id, c.id].sort());
    } finally {
      closeAll(sa, sb, sc);
    }
  });

  test('a group call still ringing for me, or that I declined, is not missed', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    const log = async (u: TestUser) => { const x = (await api().get('/api/v1/calls').set(auth(u))).body.calls[0]; return [x.missed, x.state]; };
    try {
      const roomId = (await emitAck<Room>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'voice' })).data!.roomId;
      await emitAck(sb, 'gcall:accept', { roomId });
      assert.deepEqual(await log(c), [false, 'ongoing']);
      await emitAck(sc, 'gcall:decline', { roomId });
      assert.deepEqual(await log(c), [false, 'declined']);
      // rung again and not answered: the caller gives up
      await emitAck(sa, 'gcall:add', { roomId, userIds: [c.id] });
      await emitAck(sb, 'gcall:leave', { roomId });
      await emitAck(sa, 'gcall:leave', { roomId });
      assert.deepEqual(await log(c), [true, 'missed']);
      // the only person asked declines, which ends the call
      const two = (await emitAck<Room>(sa, 'gcall:start', { userIds: [c.id], media: 'voice' })).data!.roomId;
      await emitAck(sc, 'gcall:decline', { roomId: two });
      assert.deepEqual(await log(c), [false, 'declined']);
    } finally {
      closeAll(sa, sb, sc);
    }
  });

  test('reopening a call link after a crash keeps my place, and the others rebuild the connection', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    let back: Socket | undefined;
    try {
      const link = (await api().post('/api/v1/calls/links').set(auth(a)).send({ media: 'voice' })).body;
      await emitAck(sa, 'gcall:link-join', { code: link.code });
      const roomId = (await emitAck<Room>(sb, 'gcall:link-join', { code: link.code })).data!.roomId;
      sb.close();
      await sleep(300);
      const rebuild = waitFor(sa, 'gcall:left', (p) => p.userId === b.id);
      back = await connect(s, b);
      const r = await emitAck<Room>(back, 'gcall:link-join', { code: link.code });
      assert.deepEqual(r.data!.peers, [a.id]);
      await rebuild;
      const quiet = expectNo(sa, 'gcall:left', () => true, 2_400);
      // asking again on the same connection rebuilds nothing
      await emitAck(back, 'gcall:link-join', { code: link.code });
      await quiet;
      assert.deepEqual((await current(b)).group, { roomId, state: 'joined' });
      await emitAck(back, 'gcall:leave', { roomId });
      await emitAck(sa, 'gcall:leave', { roomId });
    } finally {
      closeAll(sa, sb, back);
    }
  });

  test('people opening an empty call link at the same moment meet in one call', async () => {
    const people = await Promise.all([signup(s), signup(s), signup(s)]);
    const sockets = await Promise.all(people.map((p) => connect(s, p)));
    try {
      const link = (await api().post('/api/v1/calls/links').set(auth(people[0])).send({ media: 'voice' })).body;
      // called directly: through the sockets the requests seldom overlap
      const manager = s.ctx.groupCalls as unknown as GroupCallManager;
      const r = await Promise.all(people.map((p) => manager.joinLink(p.id, link.code)));
      assert.equal(new Set(r.map((x) => x.roomId)).size, 1);
      assert.equal((await manager.linkPreview(people[0].id, link.code)).inCall.length, 3);
      for (const x of sockets) await emitAck(x, 'gcall:leave', { roomId: r[0].roomId });
    } finally {
      closeAll(...sockets);
    }
  });

  test('a group call others answered is missed in the log of someone who didn’t', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const roomId = (await emitAck<Room>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'voice' })).data!.roomId;
      await emitAck(sb, 'gcall:accept', { roomId });
      await sleep(1_100);
      await emitAck(sb, 'gcall:leave', { roomId });
      await emitAck(sa, 'gcall:leave', { roomId });
      const log = async (u: TestUser) => (await api().get('/api/v1/calls').set(auth(u))).body.calls[0];
      const mine = await log(c);
      assert.deepEqual([mine.id, mine.missed, mine.state, mine.durationSec], [roomId, true, 'missed', 0]);
      const theirs = await log(b);
      assert.equal(theirs.missed, false);
      assert.ok(theirs.durationSec >= 1);
      assert.equal((await log(a)).missed, false);
    } finally {
      closeAll(sa, sb, sc);
    }
  });

  test('adding someone while the other person is reconnecting doesn’t leave them in the call for good', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const callId = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      await emitAck(sb, 'call:accept', { callId });
      sb.close();
      await sleep(300);
      // moved while offline: the reconnect grace plus 10 s to learn of the room and rejoin (G3)
      const left = waitFor(sa, 'gcall:left', (p) => p.userId === b.id, 16_000);
      assert.ok((await emitAck(sa, 'call:add-people', { callId, userIds: [c.id] })).ok);
      await left;
      assert.equal((await current(b)).group, null);
      await emitAck(sa, 'gcall:leave', { roomId: callId });
    } finally {
      closeAll(sa, sb, sc);
    }
  });

  test('cleanup ends day-old calls only; a call another server may be running is left alone', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const add = async (hoursAgo: number, answered: boolean) => {
      const at = new Date(Date.now() - hoursAgo * 3_600_000);
      const [row] = await s.ctx.db.insert(calls).values({ callerId: a.id, media: 'voice', state: answered ? 'ongoing' : 'ringing', startedAt: at, answeredAt: answered ? at : null }).returning();
      await s.ctx.db.insert(callParticipants).values([{ callId: row.id, userId: a.id, joinedAt: at }, { callId: row.id, userId: b.id, joinedAt: answered ? at : null }]);
      return row.id;
    };
    const [old, oldRing, recent] = [await add(30, true), await add(30, false), await add(2, true)];
    await s.cleanup();
    const log = (await api().get('/api/v1/calls').set(auth(b))).body.calls as { id: string; state: string; durationSec: number }[];
    const get = (id: string) => log.find((x) => x.id === id)!;
    assert.deepEqual([get(old).state, get(old).durationSec, get(oldRing).state, get(recent).state], ['ended', 0, 'missed', 'ongoing']);
  });

  test('stopping the server ends its own live calls in the log', async () => {
    const own = await startTestServer();
    const [a, b, c, d] = await Promise.all([signup(own), signup(own), signup(own), signup(own)]);
    const [sa, sb, sc] = await Promise.all([connect(own, a), connect(own, b), connect(own, c)]);
    try {
      const callId = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!.callId;
      await emitAck(sb, 'call:accept', { callId });
      const roomId = (await emitAck<Room>(sc, 'gcall:start', { userIds: [d.id], media: 'voice' })).data!.roomId;
      const db = own.ctx.db;
      let rows: { id: string; state: string; endedAt: Date | null }[] = [];
      // look at the log at the last moment before the database closes
      const end = own.io.close.bind(own.io);
      own.io.close = (async (fn?: () => void) => {
        await sleep(300);
        rows = await db.select({ id: calls.id, state: calls.state, endedAt: calls.endedAt }).from(calls);
        return end(fn);
      }) as typeof own.io.close;
      await own.close();
      assert.deepEqual(rows.map((r) => [r.id, r.state, !!r.endedAt]).sort(), [[callId, 'ended', true], [roomId, 'missed', true]].sort());
    } finally {
      closeAll(sa, sb, sc);
      await own.close();
    }
  });
});

describe('scheduled calls (76, 84, 94)', T, () => {
  const event = (over: object = {}) => ({ title: 'Call', startsAt: new Date(Date.now() + 3_600_000).toISOString(), endsAt: new Date(Date.now() + 7_200_000).toISOString(), media: 'voice', guestIds: [], ...over });
  const create = (u: TestUser, over: object = {}) => api().post('/api/v1/calls/events').set(auth(u)).send(event(over));

  test('whoever changes an event hears about it on their own phone, marked as their own', async () => {
    const [host, guest] = await Promise.all([signup(s), signup(s)]);
    const [sh, sg] = await Promise.all([connect(s, host), connect(s, guest)]);
    try {
      // the installed app shows a banner for these two kinds, whoever sent them
      const mine = (x: Socket) => waitFor(x, 'call-event:changed', (p) => p.self === true && !['invited', 'cancelled'].includes(p.kind));
      const step = async (x: Socket, act: () => PromiseLike<{ status: number; body: { id?: string } }>) => {
        const heard = mine(x);
        const r = await act();
        assert.ok(r.status < 300, JSON.stringify(r.body));
        await heard;
        return r.body;
      };
      const invited = waitFor(sg, 'call-event:changed', (p) => p.kind === 'invited');
      const { id } = await step(sh, () => create(host, { guestIds: [guest.id] }));
      assert.equal((await invited).self, undefined);
      await step(sh, () => api().put(`/api/v1/calls/events/${id}`).set(auth(host)).send(event({ guestIds: [guest.id] })));
      await step(sg, () => api().put(`/api/v1/calls/events/${id}/rsvp`).set(auth(guest)).send({ going: false }));
      await step(sh, () => api().delete(`/api/v1/calls/events/${id}`).set(auth(host)));
    } finally {
      closeAll(sh, sg);
    }
  });

  test('pushes say what changed; a removed guest gets one too', async () => {
    const [host, g1, g2] = await Promise.all([signup(s), signup(s), signup(s)]);
    s.push.sent.length = 0;
    const kinds = (u: TestUser) => s.push.sent.filter((x) => x.userId === u.id).map((x) => x.payload.data?.kind);
    const { id } = (await create(host, { guestIds: [g1.id, g2.id] })).body;
    const later = new Date(Date.now() + 5_400_000);
    await api().put(`/api/v1/calls/events/${id}`).set(auth(host)).send(event({ guestIds: [g1.id], startsAt: later.toISOString() }));
    await api().delete(`/api/v1/calls/events/${id}`).set(auth(host));
    assert.deepEqual(kinds(g1), ['invited', 'updated', 'cancelled']);
    assert.deepEqual(kinds(g2), ['invited', 'removed']);
    // the new start time, so a closed app can move its saved reminder
    const changed = s.push.sent.find((x) => x.userId === g1.id && x.payload.data?.kind === 'updated');
    assert.equal(changed?.payload.data?.startsAt, String(later.getTime()));
    assert.ok(s.push.sent.every((x) => x.payload.data?.type !== 'call_event' || x.payload.data.eventId === id));
  });

  test('the cover is a built-in one or my own upload', async () => {
    const [host, other] = await Promise.all([signup(s), signup(s)]);
    for (const cover of ['https://tracker.example.com/pixel.png', file('avatar', other.id).url, 'preset:https://x.example', 'javascript:1']) {
      assert.equal((await create(host, { cover })).body.error?.code, 'invalid_cover', cover);
    }
    for (const cover of ['preset:party', file('avatar', host.id).url, null]) assert.equal((await create(host, { cover })).status, 201, String(cover));
    // an event saved before this rule can still be edited with its cover unchanged
    const { id } = (await create(host)).body;
    await s.ctx.db.update(callEvents).set({ cover: 'https://old.example.com/a.jpg' }).where(eq(callEvents.id, id));
    const put = (cover: string) => api().put(`/api/v1/calls/events/${id}`).set(auth(host)).send(event({ cover }));
    assert.equal((await put('https://old.example.com/a.jpg')).status, 200);
    assert.equal((await put('https://old.example.com/b.jpg')).status, 400);
  });

  test('a replaced or cancelled event’s cover is deleted, unless another event uses it', async () => {
    const host = await signup(s);
    const [one, two] = [file('avatar', host.id), file('avatar', host.id)];
    const [e1, e2] = [(await create(host, { cover: one.url })).body.id, (await create(host, { cover: one.url })).body.id];
    const put = async (id: string, cover: string) => assert.equal((await api().put(`/api/v1/calls/events/${id}`).set(auth(host)).send(event({ cover }))).status, 200);
    await put(e1, two.url);
    await put(e1, two.url);
    await sleep(200);
    assert.deepEqual([existsSync(one.at), existsSync(two.at)], [true, true]);
    await put(e2, 'preset:party');
    assert.ok(await until(() => !existsSync(one.at)));
    await api().delete(`/api/v1/calls/events/${e1}`).set(auth(host));
    assert.ok(await until(() => !existsSync(two.at)));
  });

  test('a guest who deleted their account is left out, without failing or a second event', async () => {
    const [host, guest] = await Promise.all([signup(s), signup(s)]);
    const r = await create(host, { guestIds: [guest.id, randomUUID()] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.guests.map((g: { user: { id: string } }) => g.user.id), [guest.id]);
    const e = await api().put(`/api/v1/calls/events/${r.body.id}`).set(auth(host)).send(event({ guestIds: [randomUUID()] }));
    assert.equal(e.status, 200, JSON.stringify(e.body));
    assert.equal((await api().get('/api/v1/calls/events').set(auth(host))).body.events.length, 1);
  });
});

test('records of files deleted a month ago are removed; recent ones stay', T, async () => {
  const u = await signup(s);
  const add = async (daysAgo: number | null) => {
    const key = `message/${u.id}/2026/12/${randomUUID()}.enc`;
    await s.ctx.db.insert(relayMedia).values({ key, uploaderId: u.id, purgedAt: daysAgo === null ? null : new Date(Date.now() - daysAgo * 86_400_000) });
    await s.ctx.db.insert(relayMediaRecipients).values({ key, userId: u.id });
    return key;
  };
  const [, recent, live] = [await add(31), await add(5), await add(null)];
  await cleanupRelayMedia(s.ctx);
  const rows = await s.ctx.db.select({ key: relayMedia.key }).from(relayMedia).where(and(eq(relayMedia.uploaderId, u.id)));
  assert.deepEqual(rows.map((r) => r.key).sort(), [recent, live].sort());
});

test('the newest migration snapshot matches the schema (21)', T, async () => {
  const { generateDrizzleJson, generateMigration } = createRequire(import.meta.url)('drizzle-kit/api') as typeof import('drizzle-kit/api');
  const { entries } = JSON.parse(readFileSync(`${MIGRATIONS_DIR}/meta/_journal.json`, 'utf8')) as { entries: { idx: number }[] };
  const name = `${String(entries[entries.length - 1].idx).padStart(4, '0')}_snapshot.json`;
  const latest = JSON.parse(readFileSync(`${MIGRATIONS_DIR}/meta/${name}`, 'utf8'));
  assert.deepEqual(await generateMigration(latest, generateDrizzleJson(schema, latest.id)), [], 'run db:generate after changing db/schema.ts');
});
