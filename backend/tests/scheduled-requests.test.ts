/** Scheduled messages (ciphertext held until send time), message requests, broadcast reach and the GIF proxy. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { pendingMessages, scheduledMessages } from '../src/db/schema.js';
import { releaseDueMessages } from '../src/services/scheduled.service.js';
import { clearGifCache, gifDeps, parseGiphy, parseKlipy } from '../src/services/gif.service.js';
import { pushWaiting } from '../src/services/relay.service.js';
import { auth, cid, pair, signup, startTestServer, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false' }); });
after(async () => { await s.close(); });
const api = () => s.api;

const b64 = (n: number) => randomBytes(n).toString('base64');
const opaque = () => JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 3 }, ct: b64(80) });
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const pendingFor = (to: string, messageId: string) =>
  s.ctx.db.select().from(pendingMessages).where(and(eq(pendingMessages.recipientId, to), eq(pendingMessages.messageId, messageId)));

describe('scheduled messages', () => {
  test('stores ciphertext only, lists it, and relays it when due', async () => {
    const { a, b, chatId } = await pair(s);
    const messageId = cid();
    const plain = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId, sendAt: inMinutes(5), envelopes: [{ to: b.id, type: 'msg', body: JSON.stringify({ text: 'hello' }) }] });
    assert.equal(plain.status, 400);
    assert.equal(plain.body.error.code, 'not_encrypted');
    const early = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId, sendAt: new Date(Date.now() + 5_000).toISOString(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal(early.body.error.code, 'invalid_send_at');
    const late = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId, sendAt: inMinutes(32 * 24 * 60), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal(late.body.error.code, 'invalid_send_at');

    const ok = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId, sendAt: inMinutes(5), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.state, 'scheduled');
    // the same message id again: the same row (a retry)
    const again = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId, sendAt: inMinutes(9), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal(again.body.id, ok.body.id);
    assert.equal((await pendingFor(b.id, messageId)).length, 0, 'nothing is delivered before its time');
    const list = await api().get(`/api/v1/scheduled-messages?chatId=${chatId}`).set(auth(a));
    assert.deepEqual(list.body.scheduled.map((x: { id: string }) => x.id), [ok.body.id]);
    assert.equal((await api().get('/api/v1/scheduled-messages').set(auth(b))).body.scheduled.length, 0, 'only the sender sees it');

    // not due yet: nothing happens; due: relayed like relay:send, and the stored ciphertext is dropped
    await releaseDueMessages(s.ctx);
    assert.equal((await pendingFor(b.id, messageId)).length, 0);
    await releaseDueMessages(s.ctx, new Date(Date.now() + 6 * 60_000));
    const rows = await pendingFor(b.id, messageId);
    assert.equal(rows.length, 1);
    const [row] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, ok.body.id));
    assert.equal(row.state, 'sent');
    assert.deepEqual(row.input, {});
    // already sent: never deleted, the phone learns it went out
    const forget = await api().delete(`/api/v1/scheduled-messages/${ok.body.id}`).set(auth(a));
    assert.equal(forget.status, 409);
    assert.equal(forget.body.error.code, 'already_sent');
    assert.equal(forget.body.error.details.messageId, messageId);
  });

  test('send now and cancel', async () => {
    const { a, b, chatId } = await pair(s);
    const one = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId: cid(), sendAt: inMinutes(60), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    const now = await api().post(`/api/v1/scheduled-messages/${one.body.id}/send-now`).set(auth(a));
    assert.equal(now.body.state, 'sent');
    assert.equal((await pendingFor(b.id, one.body.messageId)).length, 1);
    const two = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId: cid(), sendAt: inMinutes(60), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal((await api().delete(`/api/v1/scheduled-messages/${two.body.id}`).set(auth(b))).status, 404, 'not someone else’s');
    const c = await api().delete(`/api/v1/scheduled-messages/${two.body.id}`).set(auth(a));
    assert.equal(c.body.cancelled, true);
    await releaseDueMessages(s.ctx, new Date(Date.now() + 2 * 3_600_000));
    assert.equal((await pendingFor(b.id, two.body.messageId)).length, 0);
  });

  test('my own block or deleting the chat cancels what is waiting; their block stays hidden', async () => {
    const { a, b, chatId } = await pair(s);
    const one = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId: cid(), sendAt: inMinutes(5), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    // b blocks a: a's message waits as before and goes out "sent", but is never delivered
    await api().put(`/api/v1/users/${a.id}/block`).set(auth(b));
    let [row] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, one.body.id));
    assert.equal(row.state, 'scheduled');
    const more = await api().post('/api/v1/scheduled-messages').set(auth(a)).send({ chatId, messageId: cid(), sendAt: inMinutes(5), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal(more.status, 201, 'their block is not revealed');
    await releaseDueMessages(s.ctx, new Date(Date.now() + 10 * 60_000));
    [row] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, one.body.id));
    assert.equal(row.state, 'sent');
    assert.equal((await pendingFor(b.id, one.body.messageId)).length, 0);
    // b's own waiting message to a is cancelled by b's block
    const p3 = await pair(s);
    const mine = await api().post('/api/v1/scheduled-messages').set(auth(p3.a)).send({ chatId: p3.chatId, messageId: cid(), sendAt: inMinutes(5), envelopes: [{ to: p3.b.id, type: 'msg', body: opaque() }] });
    await api().put(`/api/v1/users/${p3.b.id}/block`).set(auth(p3.a));
    [row] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, mine.body.id));
    assert.equal(row.state, 'cancelled');
    const blocked = await api().post('/api/v1/scheduled-messages').set(auth(p3.a)).send({ chatId: p3.chatId, messageId: cid(), sendAt: inMinutes(5), envelopes: [{ to: p3.b.id, type: 'msg', body: opaque() }] });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'you_blocked');

    const p2 = await pair(s);
    const two = await api().post('/api/v1/scheduled-messages').set(auth(p2.a)).send({ chatId: p2.chatId, messageId: cid(), sendAt: inMinutes(5), envelopes: [{ to: p2.b.id, type: 'msg', body: opaque() }] });
    await api().delete(`/api/v1/chats/${p2.chatId}`).set(auth(p2.a));
    const [r2] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, two.body.id));
    assert.equal(r2.state, 'cancelled');
  });

  test('leaving a group: its waiting messages are not sent', async () => {
    const owner = await signup(s);
    const m1 = await signup(s);
    const m2 = await signup(s);
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Plans', memberIds: [m1.id, m2.id] });
    const gid = g.body.chat.id as string;
    const groupCt = JSON.stringify({ kid: 1, it: 0, ct: b64(60), sig: b64(64) });
    const sch = await api().post('/api/v1/scheduled-messages').set(auth(m1)).send({
      chatId: gid, messageId: cid(), sendAt: inMinutes(5), group: groupCt,
      envelopes: [{ to: owner.id, type: 'group', body: JSON.stringify({ v: 1 }) }, { to: m2.id, type: 'group', body: JSON.stringify({ v: 1 }) }],
    });
    assert.equal(sch.status, 201, JSON.stringify(sch.body));
    await api().post(`/api/v1/groups/${gid}/exit`).set(auth(m1));
    await releaseDueMessages(s.ctx, new Date(Date.now() + 10 * 60_000));
    const [row] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, sch.body.id));
    assert.equal(row.state, 'cancelled');
    assert.equal(row.error, 'not_a_participant');
    assert.equal((await pendingFor(m2.id, sch.body.messageId)).length, 0);
  });
});

describe('message requests', () => {
  const chatOf = async (u: { accessToken: string }, chatId: string) => ((await api().get("/api/v1/chats").set(auth(u))).body.chats as { id: string; accepted: boolean }[]).find((c) => c.id === chatId);

  test('a stranger’s new chat is a request until accepted or answered', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const chatId = (await api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id })).body.id as string;
    assert.equal((await chatOf(a, chatId))?.accepted, true, 'the one who started it');
    assert.equal(await chatOf(b, chatId), undefined, 'only opened: b isn’t shown an empty request');

    // a quiet summary, never the sender's name
    s.push.sent.length = 0;
    await api().post('/api/v1/relay/send').set(auth(a)).send({ chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    await api().post('/api/v1/relay/send').set(auth(a)).send({ chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    assert.equal((await chatOf(b, chatId))?.accepted, false, 'written to: a request');
    await pushWaiting(s.ctx, [b.id]);
    const toB = s.push.sent.filter((x) => x.userId === b.id);
    assert.equal(toB.length, 1);
    assert.equal(toB[0].payload.data?.type, 'message_request');
    assert.doesNotMatch(JSON.stringify(toB[0].payload), new RegExp(a.name));

    const acc = await api().post(`/api/v1/chats/${chatId}/accept`).set(auth(b));
    assert.equal(acc.status, 200);
    assert.equal((await chatOf(b, chatId))?.accepted, true);
    s.push.sent.length = 0;
    await api().post('/api/v1/relay/send').set(auth(a)).send({ chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    await pushWaiting(s.ctx, [b.id]);
    assert.equal(s.push.sent.find((x) => x.userId === b.id)?.payload.data?.type, 'message');
  });

  test('replying accepts; chats opened by both are never requests', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const chatId = (await api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id })).body.id as string;
    await api().post('/api/v1/relay/send').set(auth(b)).send({ chatId, messageId: cid(), envelopes: [{ to: a.id, type: 'msg', body: opaque() }] });
    assert.equal((await chatOf(b, chatId))?.accepted, true);
    const p = await pair(s);
    assert.equal((await chatOf(p.b, p.chatId))?.accepted, true);
  });
});

describe('broadcast reach', () => {
  test('only people who have me as a contact', async () => {
    const me = await signup(s);
    const friend = await signup(s);
    const stranger = await signup(s);
    const fc = (await api().post('/api/v1/chats/direct').set(auth(me)).send({ userId: friend.id })).body.id;
    await api().post('/api/v1/chats/direct').set(auth(friend)).send({ userId: me.id });
    await api().post('/api/v1/chats/direct').set(auth(me)).send({ userId: stranger.id });
    assert.ok(fc);
    const r = await api().post('/api/v1/broadcasts/reach').set(auth(me)).send({ userIds: [friend.id, stranger.id] });
    assert.deepEqual(r.body.reachable, [friend.id]);
  });
});

describe('GIF proxy', () => {
  test('hidden without a key', async () => {
    const a = await signup(s);
    assert.equal((await api().get('/api/v1/gifs/config').set(auth(a))).body.enabled, false);
    assert.equal((await api().get('/api/v1/gifs/search?q=cat').set(auth(a))).status, 404);
  });

  test('searches through the server with a strict rating, caches, and proxies files', async () => {
    const g = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false', GIF_PROVIDER: 'giphy', GIF_API_KEY: 'test-key' });
    const realFetch = gifDeps.fetch;
    const calls: string[] = [];
    gifDeps.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('https://api.giphy.com/')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'abc', title: 'Cat', images: { fixed_width: { url: 'https://media1.giphy.com/a.gif', mp4: 'https://media1.giphy.com/a.mp4', webp: 'https://media1.giphy.com/a.webp', width: '200', height: '150' } } },
            { id: 'bad', title: 'Elsewhere', images: { fixed_width: { mp4: 'https://evil.example/a.mp4', webp: 'https://evil.example/a.webp', width: '200', height: '150' } } },
          ],
          pagination: { offset: 0, count: 2, total_count: 2 },
        }), { headers: { 'content-type': 'application/json' } });
      }
      if (url === 'https://media1.giphy.com/a.mp4') return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), { headers: { 'content-type': 'video/mp4' } });
      return new Response('no', { status: 404 });
    }) as typeof fetch;
    try {
      clearGifCache();
      const u = await signup(g);
      assert.equal((await g.api.get('/api/v1/gifs/config').set(auth(u))).body.enabled, true);
      const r = await g.api.get('/api/v1/gifs/search?q=cat').set(auth(u));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.items.length, 1, 'files on other hosts are dropped');
      const item = r.body.items[0];
      assert.match(item.file.url, /^\/api\/v1\/gifs\/media\//);
      assert.doesNotMatch(JSON.stringify(r.body), /giphy\.com|test-key/, 'the phone never gets provider URLs or the key');
      assert.match(calls[0], /rating=pg(&|$)/);
      await g.api.get('/api/v1/gifs/search?q=cat').set(auth(u));
      assert.equal(calls.filter((c) => c.startsWith('https://api.giphy.com/')).length, 1, 'cached');

      const file = await g.api.get(item.file.url).set(auth(u)).buffer(true);
      assert.equal(file.status, 200);
      assert.equal(file.headers['content-type'], 'video/mp4');
      assert.equal((await g.api.get(item.file.url).send()).status, 401, 'signed in only');
      const forged = item.file.url.replace(/\.[^.]+$/, '.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
      assert.equal((await g.api.get(forged).set(auth(u))).status, 400);
    } finally {
      gifDeps.fetch = realFetch;
      await g.close();
    }
  });

  test('provider parsers keep what the app needs', () => {
    const k = parseKlipy({ data: { has_next: true, data: [{ slug: 'x', title: 'Hi', file: { md: { mp4: { url: 'https://static.klipy.com/x.mp4', width: 220, height: 160 }, webp: { url: 'https://static.klipy.com/x.webp', width: 220, height: 160 } }, sm: { webp: { url: 'https://static.klipy.com/s.webp', width: 100, height: 70 } } } }] } }, 'gifs');
    assert.equal(k.hasNext, true);
    assert.equal(k.items[0].file?.mime, 'video/mp4');
    assert.equal(k.items[0].preview?.url, 'https://static.klipy.com/s.webp');
    const st = parseGiphy({ data: [{ id: '1', images: { fixed_width: { webp: 'https://media.giphy.com/s.webp', width: 200, height: 200 } } }] }, 'stickers');
    assert.equal(st.items[0].file?.mime, 'image/webp');
  });
});
