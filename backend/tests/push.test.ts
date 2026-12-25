/** Push notifications (FCM, data-only). */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { io as ioClient } from 'socket.io-client';
import { fcmAccount } from '../src/config/env.js';
import { declineToken, verifyDeclineToken } from '../src/services/call.service.js';
import { fcmMessage, isDeadToken } from '../src/services/push.service.js';
import { eq } from 'drizzle-orm';
import { sessions } from '../src/db/schema.js';
import { auth, cid, connect, emitAck, pair, signup, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => {
  s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false' });
});
after(async () => s.close());

const b64 = (n: number) => randomBytes(n).toString('base64');
const opaque = () => JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 0 }, ct: b64(80) });
const sentTo = (id: string) => s.push.sent.filter((x) => x.userId === id);

describe('FCM message', () => {
  test('data-only, high priority, title/body as h/b, reserved keys dropped', () => {
    const m = fcmMessage('tok', { title: 'Asha', body: 'New message', data: { type: 'message', chatId: 'c1', title: 'x', message: 'y' }, ttlSeconds: 30 });
    assert.equal(m.message.token, 'tok');
    assert.equal((m.message as Record<string, unknown>).notification, undefined);
    assert.deepEqual(m.message.data, { type: 'message', chatId: 'c1', h: 'Asha', b: 'New message' });
    assert.equal(m.message.android.priority, 'HIGH');
    assert.equal(m.message.android.ttl, '30s');
    assert.ok(!('collapse_key' in m.message.android), 'Google holds back pushes with a collapse key');
    assert.equal(fcmMessage('t', { title: 'a', body: 'b' }).message.android.ttl, `${28 * 86400}s`);
  });

  test('dead tokens', () => {
    assert.ok(isDeadToken(404, '{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}'));
    assert.ok(isDeadToken(400, '{"error":{"status":"INVALID_ARGUMENT","message":"The registration token is not a valid FCM registration token"}}'));
    assert.ok(!isDeadToken(500, 'internal'));
    assert.ok(!isDeadToken(429, 'quota'));
  });

  test('service account from env: raw JSON, base64, \\n-escaped key; bad input fails without echoing it', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const json = JSON.stringify({ project_id: 'pingup-test', client_email: 'push@pingup-test.iam.gserviceaccount.com', private_key: pem.replace(/\n/g, '\\n') });
    const a = fcmAccount({ FIREBASE_SERVICE_ACCOUNT: json, FIREBASE_SERVICE_ACCOUNT_FILE: undefined })!;
    assert.equal(a.projectId, 'pingup-test');
    assert.ok(a.privateKey.includes('\n') && a.privateKey.startsWith('-----BEGIN PRIVATE KEY-----'));
    const b = fcmAccount({ FIREBASE_SERVICE_ACCOUNT: Buffer.from(JSON.stringify({ project_id: 'p', client_email: 'e@x', private_key: pem })).toString('base64'), FIREBASE_SERVICE_ACCOUNT_FILE: undefined })!;
    assert.equal(b.projectId, 'p');
    assert.equal(fcmAccount({ FIREBASE_SERVICE_ACCOUNT: undefined, FIREBASE_SERVICE_ACCOUNT_FILE: undefined }), undefined);
    assert.equal(fcmAccount({ FIREBASE_SERVICE_ACCOUNT: undefined, FIREBASE_SERVICE_ACCOUNT_FILE: 'D:\\missing\\no-such-key.json' }), undefined, 'a missing key file only turns push off');
    assert.throws(() => fcmAccount({ FIREBASE_SERVICE_ACCOUNT: '{"project_id":"p","private_key":"SECRETVALUE"}', FIREBASE_SERVICE_ACCOUNT_FILE: undefined }), (e: Error) => !e.message.includes('SECRETVALUE'));
  });
});

describe('message pushes', () => {
  test('offline recipient gets "New message" (no content); online or muted gets nothing', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const r = await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      assert.ok(r.ok, JSON.stringify(r));
      await sleep(80);
      const got = sentTo(b.id);
      assert.equal(got.length, 1);
      assert.equal(got[0].payload.title, a.name);
      assert.equal(got[0].payload.body, 'New message');
      const { mid, dk, ...rest } = got[0].payload.data ?? {};
      assert.deepEqual(rest, { type: 'message', chatId, senderId: a.id, group: '0', to: b.id });
      assert.ok(mid && dk, 'message id (to merge with the app\'s own notification) and the delivery token');

      // a receipt / edit (control) without notify: no push
      s.push.sent.length = 0;
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }], control: true });
      await sleep(80);
      assert.equal(sentTo(b.id).length, 0);

      // a reaction to b's message
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }], control: true, notify: { kind: 'reaction', to: b.id } });
      await sleep(80);
      assert.equal(sentTo(b.id).length, 1);
      assert.equal(sentTo(b.id)[0].payload.data?.type, 'reaction');
      assert.equal(sentTo(b.id)[0].payload.body, 'Reacted to your message');

      // b online → no push
      const sb = await connect(s, b);
      s.push.sent.length = 0;
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      await sleep(80);
      assert.equal(sentTo(b.id).length, 0);
      sb.disconnect();
      await sleep(80);

      // b mutes the chat → nothing to show, only a quiet delivery push
      const mute = await s.api.post('/api/v1/chats/actions').set(auth(b)).send({ chatIds: [chatId], action: 'mute' });
      assert.ok(mute.status < 300, JSON.stringify(mute.body));
      s.push.sent.length = 0;
      await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      await sleep(80);
      assert.deepEqual(sentTo(b.id).map((x) => [x.payload.data?.type, x.payload.priority]), [['delivered', 'normal']]);
    } finally {
      sa.disconnect();
    }
  });
});

describe('call pushes', () => {
  test('decline token: one call, one person', () => {
    const t = declineToken('secret', 'call-1', '0b9c7a52-3c41-4a4f-9f5e-4d1b2a3c4d5e');
    assert.equal(verifyDeclineToken('secret', 'call-1', t), '0b9c7a52-3c41-4a4f-9f5e-4d1b2a3c4d5e');
    assert.equal(verifyDeclineToken('secret', 'call-2', t), null);
    assert.equal(verifyDeclineToken('other', 'call-1', t), null);
    assert.equal(verifyDeclineToken('secret', 'call-1', 'garbage'), null);
  });

  test('offline callee: push with token → Decline from the notification ends it for the caller', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv));
      const callId = inv.data!.callId;
      await sleep(80);
      const p = sentTo(b.id).find((x) => x.payload.data?.type === 'call')!;
      assert.ok(p, 'call push');
      assert.equal(p.payload.data?.callId, callId);
      assert.equal(p.payload.data?.callerId, a.id);
      assert.ok(p.payload.ttlSeconds && p.payload.ttlSeconds <= 120);

      const bad = await s.api.post(`/api/v1/calls/${callId}/decline-from-push`).send({ token: 'nope.nope' });
      assert.equal(bad.status, 403);
      const declined = waitFor(sa, 'call:declined', (x: { callId: string }) => x.callId === callId);
      const ok = await s.api.post(`/api/v1/calls/${callId}/decline-from-push`).send({ token: p.payload.data!.dt });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.declined, true);
      await declined;
      const again = await s.api.post(`/api/v1/calls/${callId}/decline-from-push`).send({ token: p.payload.data!.dt });
      assert.equal(again.body.declined, false);
    } finally {
      sa.disconnect();
    }
  });

  test('callee opens the app while it rings → call:incoming again; caller cancels → missed-call push', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    try {
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'video' });
      const callId = inv.data!.callId;
      // the app's listeners exist before it connects
      const sb = ioClient(s.url, { auth: { token: b.accessToken }, transports: ['websocket'], reconnection: false, forceNew: true, autoConnect: false });
      const ringAgain = waitFor<{ callId: string; media: string; from: { id: string } }>(sb, 'call:incoming', (x) => x.callId === callId);
      sb.connect();
      const again = await ringAgain;
      assert.equal(again.media, 'video');
      assert.equal(again.from.id, a.id);
      sb.disconnect();
      await sleep(80);

      s.push.sent.length = 0;
      await emitAck(sa, 'call:end', { callId });
      await sleep(80);
      const missed = sentTo(b.id).find((x) => x.payload.data?.type === 'missed_call');
      assert.ok(missed, 'missed-call push');
    } finally {
      sa.disconnect();
    }
  });
});

describe('push token registration', () => {
  test('a token registered by a second account leaves the first account (one phone, one account)', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const token = `tok-${randomBytes(12).toString('hex')}`;
    const tokenOf = async (userId: string) => (await s.ctx.db.select({ t: sessions.pushToken }).from(sessions).where(eq(sessions.userId, userId))).map((r) => r.t);
    assert.equal((await s.api.put('/api/v1/users/me/push-token').set(auth(a)).send({ token })).status < 300, true);
    assert.ok((await tokenOf(a.id)).includes(token));
    assert.equal((await s.api.put('/api/v1/users/me/push-token').set(auth(b)).send({ token })).status < 300, true);
    assert.ok((await tokenOf(b.id)).includes(token));
    assert.ok(!(await tokenOf(a.id)).includes(token), 'the old account no longer gets this phone\'s pushes');
    // the same session registering again keeps it
    await s.api.put('/api/v1/users/me/push-token').set(auth(b)).send({ token });
    assert.ok((await tokenOf(b.id)).includes(token));
  });
});
