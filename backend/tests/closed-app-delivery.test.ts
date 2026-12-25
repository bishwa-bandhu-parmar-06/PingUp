/** WhatsApp-style delivery to a phone whose PingUp is closed, locked in the background, or frozen. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { fcmMessage } from '../src/services/push.service.js';
import { pushTimings } from '../src/services/relay.service.js';
import { auth, cid, connect, emitAck, pair, signup, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
const RING_S = 5;
before(async () => {
  s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false', CALL_RING_TIMEOUT_SECONDS: String(RING_S) });
});
after(async () => s.close());

const b64 = (n: number) => randomBytes(n).toString('base64');
const opaque = () => JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 0 }, ct: b64(80) });
const sentTo = (id: string, type?: string) => s.push.sent.filter((x) => x.userId === id && (!type || x.payload.data?.type === type));
const relay = (sock: Awaited<ReturnType<typeof connect>>, chatId: string, to: string, messageId = cid()) =>
  emitAck(sock, 'relay:send', { chatId, messageId, envelopes: [{ to, type: 'msg', body: opaque() }] });
/** polls the captured pushes until one matches (or the time runs out) */
async function pushed(id: string, type: string, withinMs: number) {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    const p = sentTo(id, type)[0];
    if (p) return p;
    await sleep(25);
  }
  return undefined;
}
const T = { timeout: 30_000 };

describe('messages to a closed or locked phone', T, () => {
  test('(a) app closed: pushed within 2.5 s with a delivery token; the phone\'s ack gives the sender ✓✓', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const messageId = cid();
      const t0 = Date.now();
      assert.ok((await relay(sa, chatId, b.id, messageId)).ok);
      const p = await pushed(b.id, 'message', 2_500);
      assert.ok(p, 'pushed');
      assert.ok(Date.now() - t0 < 2_500);
      const d = p.payload.data!;
      assert.equal(d.chatId, chatId);
      assert.equal(d.mid, messageId);
      assert.equal(d.to, b.id);
      assert.ok(d.dk, 'delivery token');
      assert.notEqual(p.payload.priority, 'normal', 'high priority wakes a dozing phone');
      assert.equal(fcmMessage('tok', p.payload).message.android.priority, 'HIGH');
      // what PingUpMessagingService / DeliveryAck.kt post back
      const ticks = waitFor<{ messageIds: string[]; userId: string }>(sa, 'relay:delivered');
      const r = await s.api.post('/api/v1/relay/delivered').send({ u: b.id, k: d.dk });
      assert.equal(r.body.delivered, 1);
      assert.deepEqual((await ticks).messageIds, [messageId]);
    } finally {
      sa.disconnect();
    }
  });

  test('(b) app in the background (locked phone): pushed at once', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      assert.ok((await emitAck(sb, 'app:state', { background: true })).ok);
      s.push.sent.length = 0;
      await relay(sa, chatId, b.id);
      assert.ok(await pushed(b.id, 'message', 300), 'no waiting for the fallback');
    } finally {
      sa.disconnect();
      sb.disconnect();
    }
  });

  test('(c) connected but frozen (never acks): pushed after the fallback, not before', async () => {
    const before = pushTimings.unackedMs;
    pushTimings.unackedMs = 400;
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      s.push.sent.length = 0;
      await relay(sa, chatId, b.id);
      await sleep(150);
      assert.equal(sentTo(b.id).length, 0, 'not yet: the app may still take it');
      const p = await pushed(b.id, 'message', 1_000);
      assert.ok(p?.payload.data?.dk, 'pushed with its delivery token');
    } finally {
      pushTimings.unackedMs = before;
      sa.disconnect();
      sb.disconnect();
    }
  });

  test('(g) muted chat: one quiet push (normal priority, nothing to show) that still confirms delivery', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      assert.ok((await s.api.post('/api/v1/chats/actions').set(auth(b)).send({ chatIds: [chatId], action: 'mute' })).status < 300);
      s.push.sent.length = 0;
      await relay(sa, chatId, b.id);
      await sleep(150);
      const got = sentTo(b.id);
      assert.deepEqual(got.map((x) => x.payload.data?.type), ['delivered']);
      assert.equal(got[0].payload.priority, 'normal');
      assert.equal(got[0].payload.body, '');
      assert.ok(got[0].payload.data?.dk);
    } finally {
      sa.disconnect();
    }
  });

  test('(h) a blocked sender: no push at all', async () => {
    const { a, b, chatId } = await pair(s);
    assert.ok((await s.api.put(`/api/v1/users/${a.id}/block`).set(auth(b)).send({})).status < 300);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      await relay(sa, chatId, b.id);
      // a blocked caller can't ring either
      const inv = await emitAck(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.equal(inv.ok, false);
      await sleep(200);
      assert.equal(sentTo(b.id).length, 0);
    } finally {
      sa.disconnect();
    }
  });
});

describe('calls to a closed or locked phone', T, () => {
  test('(d) 1-to-1 call, app closed: ring push (high priority, TTL = the ring) with the decline token', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      for (const media of ['voice', 'video'] as const) {
        const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media });
        assert.ok(inv.ok, JSON.stringify(inv));
        const p = (await pushed(b.id, 'call', 500))!;
        assert.ok(p, 'ring push');
        const d = p.payload.data!;
        assert.equal(d.callId, inv.data!.callId);
        assert.equal(d.chatId, chatId);
        assert.equal(d.media, media);
        assert.equal(d.callerId, a.id);
        assert.ok(d.dt, 'Decline works from the lock screen');
        assert.equal(p.payload.title, a.name);
        const m = fcmMessage('tok', p.payload).message;
        assert.equal(m.android.priority, 'HIGH');
        assert.ok(p.payload.ttlSeconds! > 0 && p.payload.ttlSeconds! <= RING_S, 'never rings after the call is over');
        assert.equal(m.android.ttl, `${p.payload.ttlSeconds}s`);
        await emitAck(sa, 'call:end', { callId: inv.data!.callId });
        await sleep(80);
        s.push.sent.length = 0;
      }
    } finally {
      sa.disconnect();
    }
  });

  test('(e) caller hangs up: the closed app gets the missed-call push (stops the ring); once, high priority', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'video' });
      assert.ok(await pushed(b.id, 'call', 500));
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
      const m = await pushed(b.id, 'missed_call', 500);
      assert.ok(m, 'missed-call push');
      assert.equal(m.payload.data?.callId, inv.data!.callId);
      assert.equal(m.payload.data?.media, 'video');
      assert.equal(m.payload.title, a.name);
      assert.notEqual(m.payload.priority, 'normal');
      await sleep(150);
      assert.equal(sentTo(b.id, 'missed_call').length, 1, 'no duplicates');
    } finally {
      sa.disconnect();
    }
  });

  test('(e) locked phone, app in the background (rung by push): the hang-up is pushed too', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      await emitAck(sb, 'app:state', { background: true });
      s.push.sent.length = 0;
      const ring = waitFor<{ callId: string }>(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      // its JavaScript still ran and said "ringing" before Android paused it
      await emitAck(sb, 'call:ringing', { callId: (await ring).callId });
      assert.ok(await pushed(b.id, 'call', 500));
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
      assert.ok(await pushed(b.id, 'missed_call', 500), 'a paused app can\'t stop the native ring itself');
    } finally {
      sa.disconnect();
      sb.disconnect();
    }
  });

  test('(e) app open in front: rung in the app, no ring or missed push', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      s.push.sent.length = 0;
      const ring = waitFor<{ callId: string }>(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await emitAck(sb, 'call:ringing', { callId: (await ring).callId });
      const missed = waitFor(sb, 'call:missed');
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
      await missed;
      await sleep(150);
      assert.equal(sentTo(b.id).length, 0);
    } finally {
      sa.disconnect();
      sb.disconnect();
    }
  });

  test('(e) nobody answers: when the ring times out the closed app gets the missed-call push', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv.ok);
      const m = await pushed(b.id, 'missed_call', RING_S * 1000 + 1_500);
      assert.ok(m, 'missed after the ring time');
      assert.equal(m.payload.data?.callId, inv.data!.callId);
    } finally {
      sa.disconnect();
    }
  });

  test('(f) group call to a closed app and to a locked (background) one: ring push, then a missed push when it stops', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const sa = await connect(s, a);
    const sc = await connect(s, c);
    try {
      await emitAck(sc, 'app:state', { background: true });
      s.push.sent.length = 0;
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'video' });
      assert.ok(st.ok, JSON.stringify(st.error));
      const roomId = st.data!.roomId;
      for (const id of [b.id, c.id]) {
        const p = await pushed(id, 'group_call', 500);
        assert.ok(p, 'group ring push');
        assert.equal(p.payload.data?.roomId, roomId);
        assert.equal(p.payload.data?.media, 'video');
        assert.equal(p.payload.data?.callerId, a.id);
        assert.ok(p.payload.data?.dt);
        assert.equal(fcmMessage('tok', p.payload).message.android.priority, 'HIGH');
        assert.ok(p.payload.ttlSeconds! > 0 && p.payload.ttlSeconds! <= RING_S);
      }
      await emitAck(sa, 'gcall:leave', { roomId });
      for (const id of [b.id, c.id]) {
        const m = await pushed(id, 'missed_call', 500);
        assert.ok(m, 'missed push stops the ring');
        assert.equal(m.payload.data?.callId, roomId);
        assert.equal(m.payload.data?.group, '1');
      }
      await sleep(150);
      assert.equal(sentTo(b.id, 'missed_call').length, 1);
      assert.equal(sentTo(c.id, 'missed_call').length, 1);
    } finally {
      sa.disconnect();
      sc.disconnect();
    }
  });

  test('(i) Silence unknown callers is decided on the phone: the ring push names the caller, the missed push the call', async () => {
    // never chatted: the caller isn't one of b's contacts
    const a = await signup(s);
    const b = await signup(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv));
      const ring = await pushed(b.id, 'call', 500);
      // Notifier.silenceCall checks callerId against the saved contacts and stays quiet
      assert.equal(ring?.payload.data?.callerId, a.id);
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
      const m = await pushed(b.id, 'missed_call', 500);
      // the silenced call is listed once, by id (Notifier.showMissedCall dedupes)
      assert.equal(m?.payload.data?.callId, inv.data!.callId);
    } finally {
      sa.disconnect();
    }
  });
});
