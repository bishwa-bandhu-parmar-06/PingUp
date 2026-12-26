/** Delivery while PingUp is closed or paused: pushes for background apps, ✓✓ from the push, and the fallbacks. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { io as ioClient } from 'socket.io-client';
import { pendingMessages } from '../src/db/schema.js';
import { callTimings } from '../src/services/call.service.js';
import { deliveryToken, legacyDeliveryToken, verifyDeliveryToken } from '../src/services/delivery.service.js';
import { pushTimings } from '../src/services/relay.service.js';
import { auth, cid, connect, emitAck, expectNo, pair, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => {
  s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false' });
});
after(async () => s.close());

const b64 = (n: number) => randomBytes(n).toString('base64');
const opaque = () => JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 0 }, ct: b64(80) });
const sentTo = (id: string) => s.push.sent.filter((x) => x.userId === id);
const U1 = '0b9c7a52-3c41-4a4f-9f5e-4d1b2a3c4d5e';
const U2 = '1c9c7a52-3c41-4a4f-9f5e-4d1b2a3c4d5f';
const delivered = (u: string, k: unknown) => s.api.post('/api/v1/relay/delivered').send({ u, k });

describe('delivery token', () => {
  // the token is now a range for one chat (small however long the backlog is); the old list form is still accepted
  const C1 = '2c9c7a52-3c41-4a4f-9f5e-4d1b2a3c4d60';
  test('bound to the person, the chat and the range, expires, refuses tampering', () => {
    const t = deliveryToken('secret', U1, C1, [9, 3, 7]);
    assert.deepEqual(verifyDeliveryToken('secret', U1, t), { chatId: C1, min: 3, max: 9 });
    assert.equal(verifyDeliveryToken('secret', U2, t), null, 'another person');
    assert.equal(verifyDeliveryToken('other', U1, t), null, 'another key');
    assert.equal(verifyDeliveryToken('secret', U1, t.replace('.3-9.', '.1-9.')), null, 'a wider range');
    assert.equal(verifyDeliveryToken('secret', U1, t.replace(C1, U2)), null, 'another chat');
    assert.equal(verifyDeliveryToken('secret', U1, t, Date.now() + 8 * 86_400_000), null, 'expired');
    assert.equal(verifyDeliveryToken('secret', 'not-a-uuid', t), null);
    assert.equal(verifyDeliveryToken('secret', U1, 'garbage'), null);
    // a 2 000-message backlog still makes a short token
    const many = deliveryToken('secret', U1, C1, Array.from({ length: 2000 }, (_, i) => i + 1));
    assert.ok(many.length < 150);
    assert.deepEqual(verifyDeliveryToken('secret', U1, many), { chatId: C1, min: 1, max: 2000 });
  });
  test('the old list form from pushes already sent still works', () => {
    const t = legacyDeliveryToken('secret', U1, [3, 7, 9]);
    assert.deepEqual(verifyDeliveryToken('secret', U1, t), { seqs: [3, 7, 9] });
    assert.equal(verifyDeliveryToken('secret', U1, t.replace('3-7-9', '3-7-10')), null, 'more messages');
    assert.deepEqual((verifyDeliveryToken('secret', U1, legacyDeliveryToken('secret', U1, Array.from({ length: 200 }, (_, i) => i + 1))) as { seqs: number[] }).seqs.length, 80);
  });
});

describe('✓✓ from the push', () => {
  test('offline recipient: the phone posts the push back → sender gets relay:delivered, once', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const messageId = cid();
      await emitAck(sa, 'relay:send', { chatId, messageId, envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      await sleep(80);
      const p = sentTo(b.id)[0]?.payload.data;
      assert.ok(p?.dk, 'push carries the delivery token');
      assert.equal(p.to, b.id);
      assert.equal(p.mid, messageId);

      assert.equal((await delivered(b.id, 'nope')).body.delivered, 0, 'bad token');
      assert.equal((await delivered(a.id, p.dk)).body.delivered, 0, 'someone else\'s token');
      const ev = waitFor<{ chatId: string; userId: string; messageIds: string[] }>(sa, 'relay:delivered');
      const r = await delivered(b.id, p.dk);
      assert.equal(r.status, 200);
      assert.equal(r.body.delivered, 1);
      assert.deepEqual(await ev, { chatId, userId: b.id, messageIds: [messageId] });
      // a repeat (FCM retries) or the app's own receipt later changes nothing
      const quiet = expectNo(sa, 'relay:delivered');
      assert.equal((await delivered(b.id, p.dk)).body.delivered, 0);
      await quiet;
    } finally {
      sa.disconnect();
    }
  });

  test('the sender was away: told when they reconnect', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    s.push.sent.length = 0;
    const messageId = cid();
    await emitAck(sa, 'relay:send', { chatId, messageId, envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
    sa.disconnect();
    await sleep(80);
    const dk = sentTo(b.id)[0]!.payload.data!.dk;
    assert.equal((await delivered(b.id, dk)).body.delivered, 1);
    // the app's listeners exist before it connects
    const sa2 = ioClient(s.url, { auth: { token: a.accessToken }, transports: ['websocket'], reconnection: false, forceNew: true, autoConnect: false });
    try {
      const ev = waitFor<{ messageIds: string[]; userId: string }>(sa2, 'relay:delivered', (x) => x.messageIds.includes(messageId));
      sa2.connect();
      assert.equal((await ev).userId, b.id);
    } finally {
      sa2.disconnect();
    }
  });

  test('blocked since it was sent: marked, but the sender is never told', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      await sleep(80);
      const dk = sentTo(b.id)[0]!.payload.data!.dk;
      assert.ok((await s.api.put(`/api/v1/users/${a.id}/block`).set(auth(b)).send({})).status < 300);
      const quiet = expectNo(sa, 'relay:delivered');
      assert.equal((await delivered(b.id, dk)).body.delivered, 1);
      await quiet;
    } finally {
      sa.disconnect();
    }
  });

  test('a reaction push carries no delivery token (only messages get ticks)', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }], control: true, notify: { kind: 'reaction', to: b.id } });
      await sleep(80);
      const p = sentTo(b.id)[0]?.payload.data;
      assert.equal(p?.type, 'reaction');
      assert.equal(p?.dk, undefined);
    } finally {
      sa.disconnect();
    }
  });
});

describe('connected but in the background, or not answering', () => {
  test('app in the background: pushed at once; back in front: not', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      assert.ok((await emitAck(sb, 'app:state', { background: true })).ok);
      s.push.sent.length = 0;
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      await sleep(80);
      assert.equal(sentTo(b.id).length, 1);
      assert.equal(sentTo(b.id)[0].payload.data?.type, 'message');

      await emitAck(sb, 'app:state', { background: false });
      s.push.sent.length = 0;
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      await sleep(80);
      assert.equal(sentTo(b.id).length, 0);
      assert.equal((await emitAck(sb, 'app:state', { background: 'yes' })).ok, false, 'validated');
    } finally {
      sa.disconnect();
      sb.disconnect();
    }
  });

  test('connected but never takes the message (frozen app): pushed after a while; taken in time: not', async () => {
    const before = pushTimings.unackedMs;
    pushTimings.unackedMs = 200;
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      s.push.sent.length = 0;
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      await sleep(80);
      assert.equal(sentTo(b.id).length, 0, 'not yet');
      await sleep(300);
      assert.equal(sentTo(b.id).length, 1, 'pushed once it went unanswered');

      // an app that decrypts and ACKs in time
      s.push.sent.length = 0;
      const got = waitFor<{ id: string }>(sb, 'relay:message');
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      assert.ok((await emitAck(sb, 'message:ack', { ids: [(await got).id] })).ok);
      await sleep(400);
      assert.equal(sentTo(b.id).length, 0);
      assert.equal((await s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.recipientId, b.id))).length, 1, 'only the unanswered one still waits');
    } finally {
      pushTimings.unackedMs = before;
      sa.disconnect();
      sb.disconnect();
    }
  });

  test('calls: a background callee rings by push at once; a connected one that never says "ringing" after a moment', async () => {
    const before = callTimings.unreachedMs;
    callTimings.unreachedMs = 200;
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      await emitAck(sb, 'app:state', { background: true });
      s.push.sent.length = 0;
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv));
      await sleep(80);
      const p = sentTo(b.id).find((x) => x.payload.data?.type === 'call');
      assert.ok(p, 'rung by push');
      assert.ok(p.payload.ttlSeconds && p.payload.ttlSeconds > 0, 'short TTL: only while it rings');
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });

      // in front, but the app never answers the ring
      await emitAck(sb, 'app:state', { background: false });
      await sleep(80);
      s.push.sent.length = 0;
      const inv2 = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'video' });
      assert.ok(inv2.ok, JSON.stringify(inv2));
      await sleep(80);
      assert.equal(sentTo(b.id).filter((x) => x.payload.data?.type === 'call').length, 0);
      await sleep(300);
      assert.equal(sentTo(b.id).filter((x) => x.payload.data?.type === 'call').length, 1);
      await emitAck(sa, 'call:end', { callId: inv2.data!.callId });

      // it says "ringing" in time: no push
      await sleep(80);
      s.push.sent.length = 0;
      const ring = waitFor<{ callId: string }>(sb, 'call:incoming');
      const inv3 = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await emitAck(sb, 'call:ringing', { callId: (await ring).callId });
      await sleep(400);
      assert.equal(sentTo(b.id).filter((x) => x.payload.data?.type === 'call').length, 0);
      await emitAck(sa, 'call:end', { callId: inv3.data!.callId });
    } finally {
      callTimings.unreachedMs = before;
      sa.disconnect();
      sb.disconnect();
    }
  });
});

describe('push priority', () => {
  test('calls and messages wake the phone (high); call pushes expire with the ring', async () => {
    const { fcmMessage } = await import('../src/services/push.service.js');
    assert.equal(fcmMessage('t', { title: 'a', body: 'b', data: { type: 'message' } }).message.android.priority, 'HIGH');
    assert.equal(fcmMessage('t', { title: 'a', body: 'b', ttlSeconds: 35 }).message.android.ttl, '35s');
    assert.equal(fcmMessage('t', { title: '', body: '', data: { type: 'delivered' }, priority: 'normal' }).message.android.priority, 'NORMAL');
  });
});
