/// <reference types="node" />
/** Shared mobile-network addresses (CGNAT), FCM errors, the handshake's app state, ring pushes, request alerts,
 *  delivery ranges, ring deadlines, and the group call upgrade fixes. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { io as ioClient, type Socket } from 'socket.io-client';
import { after, before, beforeEach, describe, test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { loadConfig } from '../src/config/env.js';
import type { AppContext } from '../src/context.js';
import { calls, sessions } from '../src/db/schema.js';
import { createLimiters } from '../src/middleware/rateLimit.js';
import { callTimings } from '../src/services/call.service.js';
import { classifyFcmError, FcmPush, pushRetry, type PushOptions } from '../src/services/push.service.js';
import { pushWaiting } from '../src/services/relay.service.js';
import { signAccess } from '../src/services/token.service.js';
import { auth, cid, connect, emitAck, pair, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
const was = { delays: pushRetry.delaysMs, unreached: callTimings.unreachedMs };
before(async () => {
  s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false', CALL_RING_TIMEOUT_SECONDS: '20' });
  pushRetry.delaysMs = [10, 10];
});
after(async () => {
  pushRetry.delaysMs = was.delays;
  callTimings.unreachedMs = was.unreached;
  await s.close();
});
beforeEach(() => { s.push.sent.length = 0; });
const T = { timeout: 120_000 };
const b64 = (n: number) => randomBytes(n).toString('base64');
const opaque = () => JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 0 }, ct: b64(80) });
const pushes = (u: TestUser, type: string) => s.push.sent.filter((x) => x.userId === u.id && x.payload.data?.type === type).map((x) => x.payload.data!);
const current = async (u: TestUser) => (await s.api.get('/api/v1/calls/current').set(auth(u))).body;
/** connect, listening for `event` from the first moment (redeliveries come right on connect) */
function connectHearing<P = any>(u: TestUser, extra: object, event: string): Promise<{ socket: Socket; got: Promise<P> }> {
  const socket = ioClient(s.url, { auth: { token: u.accessToken, ...extra }, transports: ['websocket'], reconnection: false, forceNew: true });
  const got = new Promise<P>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), 3000);
    socket.once(event, (p: P) => { clearTimeout(t); resolve(p); });
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve({ socket, got }));
    socket.once('connect_error', reject);
  });
}
const block = (by: TestUser, who: TestUser) => s.api.put(`/api/v1/users/${who.id}/block`).set(auth(by)).send({});

/* ------------------------------------------------------------------ rate limits */
describe('rate limits behind one shared address', T, () => {
  // 0.1 ×: call push 3 per call+person, 3 bad per address; refresh 2 per token, 6 failures per address; global 100 per user, 300 per address
  const config = loadConfig({ NODE_ENV: 'test', RATE_LIMIT_MULTIPLIER: '0.1', JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123456789' });
  const status = async (p: Promise<request.Response>) => (await p).status;

  test('Decline / Ringing from a push: per call and person, bad tokens on a small per-address budget', async () => {
    const limit = createLimiters(config);
    const app = express().use(express.json());
    app.post('/push/:id', ...limit.callPush((req) => (String(req.body.token).startsWith('ok') ? `c:${req.params.id}:${req.body.token}` : null)), (_req, res) => { res.json({ ok: true }); });
    // 40 people behind one address each decline their own call: the old shared 30/min bucket refused some
    for (let i = 0; i < 40; i++) assert.equal(await status(request(app).post(`/push/call${i}`).send({ token: `ok-${i}` })), 200);
    // one call and person: their own small bucket
    for (let i = 0; i < 3; i++) assert.equal(await status(request(app).post('/push/same').send({ token: 'ok-x' })), 200);
    assert.equal(await status(request(app).post('/push/same').send({ token: 'ok-x' })), 429);
    // bad tokens run out fast, and don't block real ones
    for (let i = 0; i < 3; i++) assert.equal(await status(request(app).post('/push/z').send({ token: `bad${i}` })), 200);
    assert.equal(await status(request(app).post('/push/z').send({ token: 'bad9' })), 429);
    assert.equal(await status(request(app).post('/push/other').send({ token: 'ok-y' })), 200);
  });

  test('token refresh: per device token, failures on a per-address budget', async () => {
    const limit = createLimiters(config);
    const app = express().use(express.json());
    app.post('/refresh', limit.refresh, (req: express.Request, res: express.Response) => { res.status(String(req.body.refreshToken).startsWith('good') ? 200 : 401).json({}); });
    // 40 phones refresh from one address (was 3 at this multiplier)
    for (let i = 0; i < 40; i++) assert.equal(await status(request(app).post('/refresh').send({ refreshToken: `good-token-number-${i}` })), 200);
    for (let i = 0; i < 2; i++) assert.equal(await status(request(app).post('/refresh').send({ refreshToken: 'good-token-repeated' })), 200);
    assert.equal(await status(request(app).post('/refresh').send({ refreshToken: 'good-token-repeated' })), 429, 'one token, too often');
    for (let i = 0; i < 6; i++) assert.equal(await status(request(app).post('/refresh').send({ refreshToken: `stolen-guess-${i}-xxxxxxxx` })), 401);
    assert.equal(await status(request(app).post('/refresh').send({ refreshToken: 'stolen-guess-7-xxxxxxxx' })), 429, 'failures are limited per address');
  });

  test('global limit: per signed-in user, not per address; signed-out requests per address (trust proxy honoured)', async () => {
    const limit = createLimiters(config);
    const app = express();
    app.set('trust proxy', config.trustProxy);
    app.use(limit.global);
    app.get('/x', (_req, res) => { res.json({}); });
    const tok = (u: string) => signAccess({ config } as AppContext, u, 'd', 0);
    const users = Array.from({ length: 150 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    // 150 users × 2 requests from one address: 300 (more than one address' signed-out budget) all pass
    for (const u of users) for (let k = 0; k < 2; k++) assert.equal(await status(request(app).get('/x').set('Authorization', `Bearer ${tok(u)}`)), 200);
    const one = tok(users[0]);
    for (let k = 0; k < 98; k++) await request(app).get('/x').set('Authorization', `Bearer ${one}`);
    assert.equal(await status(request(app).get('/x').set('Authorization', `Bearer ${one}`)), 429, 'one user still has a limit');
    // a forged token counts as signed out (per address); X-Forwarded-For picks the address behind the proxy
    for (let k = 0; k < 300; k++) await request(app).get('/x').set('X-Forwarded-For', '100.64.0.1').set('Authorization', 'Bearer forged');
    assert.equal(await status(request(app).get('/x').set('X-Forwarded-For', '100.64.0.1')), 429);
    assert.equal(await status(request(app).get('/x').set('X-Forwarded-For', '100.64.0.2')), 200, 'another address');
  });

  test('/relay/delivered: per signed recipient', async () => {
    const limit = createLimiters(loadConfig({ NODE_ENV: 'test', RATE_LIMIT_MULTIPLIER: '0.01', JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123456789' }));
    const app = express().use(express.json());
    // 0.01 ×: 6 per recipient, 1 bad per address
    app.post('/d', ...limit.pushDelivered((req) => (req.body.k === 'valid' ? `d:${req.body.u}` : null)), (_req, res) => { res.json({}); });
    for (let i = 0; i < 30; i++) assert.equal(await status(request(app).post('/d').send({ u: `user${i}`, k: 'valid' })), 200);
    for (let i = 0; i < 6; i++) await request(app).post('/d').send({ u: 'busy', k: 'valid' });
    assert.equal(await status(request(app).post('/d').send({ u: 'busy', k: 'valid' })), 429);
    assert.equal(await status(request(app).post('/d').send({ u: 'x', k: 'bad' })), 200);
    assert.equal(await status(request(app).post('/d').send({ u: 'x', k: 'bad' })), 429);
  });

  test('the real routes: Decline from a push still works, a bad token is refused', async () => {
    const r = await s.api.post(`/api/v1/calls/${cid()}/decline-from-push`).send({ token: 'nope' });
    assert.equal(r.status, 403);
  });
});

/* ------------------------------------------------------------------ FCM errors */
describe('FCM errors', T, () => {
  const fcmErr = (code: number, status: string, errorCode?: string) =>
    JSON.stringify({ error: { code, status, message: 'x', details: errorCode ? [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }] : [] } });

  test('classified by FCM error code, not the status alone', () => {
    assert.equal(classifyFcmError(404, fcmErr(404, 'NOT_FOUND', 'UNREGISTERED')), 'dead');
    assert.equal(classifyFcmError(404, fcmErr(404, 'NOT_FOUND')), 'permanent', 'a wrong project id is not about the token');
    assert.equal(classifyFcmError(403, fcmErr(403, 'PERMISSION_DENIED', 'SENDER_ID_MISMATCH')), 'dead');
    assert.equal(classifyFcmError(400, fcmErr(400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT')), 'permanent', 'a bad payload');
    assert.equal(classifyFcmError(400, JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token' } })), 'dead');
    assert.equal(classifyFcmError(503, ''), 'temporary');
    assert.equal(classifyFcmError(429, fcmErr(429, 'RESOURCE_EXHAUSTED', 'QUOTA_EXCEEDED')), 'temporary');
  });

  async function run(status: number, body: string, opts: PushOptions = {}) {
    const u = await signup(s);
    await s.ctx.db.update(sessions).set({ pushToken: 'tok-1' }).where(eq(sessions.userId, u.id));
    let asked = 0;
    const fetchFn = (async () => { asked++; return new Response(body, { status }); }) as unknown as typeof fetch;
    const push = new FcmPush(s.ctx.db, { projectId: 'p', clientEmail: 'e@x', privateKey: 'k' }, fetchFn);
    (push as unknown as { jwt: object }).jwt = { getAccessToken: async () => ({ token: 't' }) };
    await push.sendToUser(u.id, { title: 'a', body: 'b', data: { type: 'message' } }, opts);
    await sleep(150);
    const [row] = await s.ctx.db.select({ t: sessions.pushToken }).from(sessions).where(eq(sessions.userId, u.id));
    return { asked, token: row.t };
  }

  test('a wrong project (404 without UNREGISTERED) keeps the token and says it failed', async () => {
    let failed = 0;
    const r = await run(404, fcmErr(404, 'NOT_FOUND'), { onFailed: () => { failed++; } });
    assert.deepEqual([r.asked, r.token, failed], [1, 'tok-1', 1]);
  });
  test('SENDER_ID_MISMATCH removes the token', async () => {
    const r = await run(403, fcmErr(403, 'PERMISSION_DENIED', 'SENDER_ID_MISMATCH'));
    assert.equal(r.token, null);
  });
  test('a refused payload (400) is not retried, and the caller hears of it', async () => {
    let failed = 0;
    const r = await run(400, fcmErr(400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT'), { onFailed: () => { failed++; } });
    assert.deepEqual([r.asked, r.token, failed], [1, 'tok-1', 1]);
  });
  test('UNREGISTERED removes the token', async () => {
    assert.equal((await run(404, fcmErr(404, 'NOT_FOUND', 'UNREGISTERED'))).token, null);
  });
});

/* ------------------------------------------------------------------ handshake app state */
describe('the app state in the handshake', T, () => {
  test('background in the handshake, unknown = background, any socket in front = in front', async () => {
    const u = await signup(s);
    const bg = await connect(s, u, { background: true });
    assert.equal(s.ctx.presence.isOnline(u.id), true);
    assert.equal(s.ctx.presence.isForeground(u.id), false);
    // an older app says nothing in the handshake: background until app:state
    const unknown = await connect(s, u, { background: undefined });
    assert.equal(s.ctx.presence.isForeground(u.id), false);
    assert.ok((await emitAck(unknown, 'app:state', { background: false })).ok);
    assert.equal(s.ctx.presence.isForeground(u.id), true);
    unknown.close();
    await sleep(100);
    assert.equal(s.ctx.presence.isForeground(u.id), false);
    const fg = await connect(s, u, { background: false });
    assert.equal(s.ctx.presence.isForeground(u.id), true);
    for (const x of [bg, fg]) x.close();
  });

  test('a phone reconnecting while locked is rung by push at once', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b, { background: true })]);
    try {
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv.ok);
      await sleep(50);
      assert.equal(pushes(b, 'call').length, 1, 'no 6 s wait');
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
    } finally { sa.close(); sb.close(); }
  });
});

/* ------------------------------------------------------------------ ring pushes */
describe('ring pushes', T, () => {
  test('1-to-1: one ring push per call, even when the phone drops again; ru = the ring deadline', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const sa = await connect(s, a);
    try {
      const before = Date.now();
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await sleep(50);
      const rang = pushes(b, 'call');
      assert.equal(rang.length, 1);
      const ru = Number(rang[0].ru);
      assert.ok(ru >= before + 20_000 && ru <= Date.now() + 20_000, 'ru is the server ring deadline (epoch ms)');
      // the phone wakes from the push, gets the call again with ringUntil, then its connection drops
      const { socket: sb, got } = await connectHearing<{ ringUntil: number }>(b, { background: true }, 'call:incoming');
      const inc = await got;
      assert.equal(inc.ringUntil, ru);
      sb.close();
      await sleep(200);
      assert.equal(pushes(b, 'call').length, 1, 'no second ring push');
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
    } finally { sa.close(); }
  });

  test('1-to-1: a failed ring push may be sent again after a drop', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const sa = await connect(s, a);
    const orig = s.push.sendToUser.bind(s.push);
    let first = true;
    s.push.sendToUser = async (id: string, p: Parameters<typeof orig>[1], o?: PushOptions) => {
      await orig(id, p);
      if (first && p.data?.type === 'call') { first = false; await o?.onFailed?.(); }
    };
    try {
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await sleep(50);
      const sb = await connect(s, b, { background: true });
      sb.close();
      await sleep(200);
      assert.equal(pushes(b, 'call').length, 2);
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
    } finally { s.push.sendToUser = orig; sa.close(); }
  });

  test('group: one ring push, ru in the push and ringUntil in gcall:incoming', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const sa = await connect(s, a);
    try {
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'video' });
      assert.ok(st.ok, JSON.stringify(st.error));
      await sleep(50);
      const rang = pushes(b, 'group_call');
      assert.equal(rang.length, 1);
      assert.ok(Number(rang[0].ru) > Date.now() + 15_000);
      assert.ok(Buffer.byteLength(JSON.stringify(rang[0])) < 4096);
      const { socket: sb, got } = await connectHearing<{ ringUntil: number }>(b, { background: true }, 'gcall:incoming');
      const inc = await got;
      assert.equal(inc.ringUntil, Number(rang[0].ru));
      // a cold-started phone asks: the ring payload comes with /calls/current
      const cur = await current(b);
      assert.deepEqual([cur.group.state, cur.group.incoming.roomId, cur.group.incoming.ringUntil, cur.group.incoming.media, cur.group.incoming.from.id], ['ringing', st.data!.roomId, inc.ringUntil, 'video', a.id]);
      assert.equal(typeof cur.group.incoming.dt, 'string');
      sb.close();
      await sleep(200);
      assert.equal(pushes(b, 'group_call').length, 1, 'no second ring push');
      await emitAck(sa, 'gcall:leave', { roomId: st.data!.roomId });
    } finally { sa.close(); }
  });
});

/* ------------------------------------------------------------------ group missed call */
describe('group missed call with the app in front', T, () => {
  test('no missed-call push while connected and in front; pushed if the connection drops soon after', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      // b's app is in front, gets the call over its connection, never says "ringing"; the caller gives up at once
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      await emitAck(sa, 'gcall:leave', { roomId: st.data!.roomId });
      await sleep(150);
      assert.deepEqual([pushes(b, 'group_call').length, pushes(b, 'missed_call').length], [0, 0]);
    } finally { for (const x of [sa, sb, sc, sd]) x.close(); }
  });

  test('a dead connection: the missed call is pushed when it drops', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    try {
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      await emitAck(sa, 'gcall:leave', { roomId: st.data!.roomId });
      await sleep(100);
      assert.equal(pushes(b, 'missed_call').length, 0);
      sb.close();
      await sleep(200);
      assert.equal(pushes(b, 'missed_call').length, 1);
    } finally { sa.close(); sb.close(); }
  });
});

/* ------------------------------------------------------------------ message requests and delivery */
describe('message request alerts', T, () => {
  test('a blocked stranger doesn’t use up the window for a real request', async () => {
    const [r, x, y] = await Promise.all([signup(s), signup(s), signup(s)]);
    const cx = (await s.api.post('/api/v1/chats/direct').set(auth(x)).send({ userId: r.id })).body.id as string;
    const cy = (await s.api.post('/api/v1/chats/direct').set(auth(y)).send({ userId: r.id })).body.id as string;
    // r's app is in front while both arrive (nothing pushed yet), then r blocks x and the connection goes
    const sr = await connect(s, r);
    await s.api.post('/api/v1/relay/send').set(auth(x)).send({ chatId: cx, messageId: cid(), envelopes: [{ to: r.id, type: 'msg', body: opaque() }] });
    await s.api.post('/api/v1/relay/send').set(auth(y)).send({ chatId: cy, messageId: cid(), envelopes: [{ to: r.id, type: 'msg', body: opaque() }] });
    await block(r, x);
    sr.close();
    await sleep(50);
    s.push.sent.length = 0;
    await pushWaiting(s.ctx, [r.id]);
    assert.equal(pushes(r, 'message_request').length, 1);
  });
});

describe('✓✓ for a long backlog', T, () => {
  test('one push confirms every waiting message of the chat, not just the newest 80', async () => {
    const { a, b, chatId } = await pair(s);
    const sb = await connect(s, b); // in front: nothing is pushed while these arrive
    const sa = await connect(s, a);
    try {
      for (let i = 0; i < 120; i++) await emitAck(sa, 'relay:send', { chatId, messageId: cid(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] });
      s.push.sent.length = 0;
      await pushWaiting(s.ctx, [b.id], new Date(0), { force: true });
      const p = pushes(b, 'message')[0];
      assert.ok(p?.dk && p.dk.length < 200);
      const r = await s.api.post('/api/v1/relay/delivered').send({ u: b.id, k: p.dk });
      assert.equal(r.body.delivered, 120);
    } finally { sa.close(); sb.close(); }
  });
});

/* ------------------------------------------------------------------ group call upgrade (Add participant) */
describe('Add participant', T, () => {
  async function connected(sa: Socket, sb: Socket, b: TestUser) {
    const inc = waitFor(sb, 'call:incoming');
    const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
    await inc;
    assert.ok((await emitAck(sb, 'call:accept', { callId: inv.data!.callId })).ok);
    return inv.data!.callId;
  }

  test('someone ringing for another group call: refused as busy, the 1-to-1 call goes on', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const callId = await connected(sa, sb, b);
      const other = await emitAck<{ roomId: string }>(sd, 'gcall:start', { userIds: [c.id], media: 'voice' });
      assert.ok(other.ok);
      const add = await emitAck(sa, 'call:add-people', { callId, userIds: [c.id] });
      assert.equal(add.error?.code, 'busy');
      const ca = await current(a);
      assert.deepEqual([ca.direct?.callId, ca.direct?.state, ca.group], [callId, 'ongoing', null]);
      const [row] = await s.ctx.db.select({ g: calls.isGroup }).from(calls).where(eq(calls.id, callId));
      assert.equal(row.g, false);
      assert.ok((await emitAck(sa, 'call:end', { callId })).ok, 'still an ordinary call');
      await emitAck(sd, 'gcall:leave', { roomId: other.data!.roomId });
    } finally { for (const x of [sa, sb, sc, sd]) x.close(); }
  });

  test('the moved person gets call:to-group again after a reconnect, and /calls/current carries it', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    let sb2: Socket | undefined;
    try {
      const callId = await connected(sa, sb, b);
      const moved = waitFor(sb, 'call:to-group');
      assert.ok((await emitAck(sa, 'call:add-people', { callId, userIds: [c.id] })).ok);
      await moved;
      const cb = await current(b);
      assert.deepEqual([cb.group.roomId, cb.group.state, cb.group.callId, cb.group.toGroup.room.roomId, cb.group.toGroup.from], [callId, 'joined', callId, callId, a.id]);
      sb.close();
      await sleep(100);
      const h = await connectHearing<{ callId: string; again?: boolean }>(b, { background: true }, 'call:to-group');
      sb2 = h.socket;
      const again = await h.got;
      assert.deepEqual([again.callId, again.again], [callId, true]);
      assert.ok((await emitAck(sb2, 'gcall:rejoin', { roomId: callId })).ok);
      await emitAck(sa, 'gcall:leave', { roomId: callId });
      await emitAck(sb2, 'gcall:leave', { roomId: callId });
    } finally { for (const x of [sa, sb, sc, sb2]) x?.close(); }
  });

  test('a call ringing as call waiting stays call waiting once the call becomes a group call', async () => {
    const [a, b, c, e] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, se] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, e)]);
    try {
      const callId = await connected(sa, sb, b);
      const waiting = waitFor(sa, 'call:incoming', (p) => p.waiting === true);
      const inv = await emitAck<{ callId: string }>(se, 'call:invite', { toUserId: a.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv.error));
      await waiting;
      assert.ok((await emitAck(sa, 'call:add-people', { callId, userIds: [c.id] })).ok);
      const mine = (s.ctx.calls!.all(a.id)).find((x) => x.callId === inv.data!.callId);
      assert.equal(mine?.waiting, true);
      await emitAck(se, 'call:end', { callId: inv.data!.callId });
      await emitAck(sa, 'gcall:leave', { roomId: callId });
      await emitAck(sb, 'gcall:leave', { roomId: callId });
    } finally { for (const x of [sa, sb, sc, se]) x.close(); }
  });

  test('re-adding someone already ringing is fine (no false "up to 4 people")', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const inc = waitFor(sb, 'gcall:incoming');
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      await inc;
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId: st.data!.roomId })).ok);
      assert.deepEqual((await emitAck<{ rung: string[] }>(sa, 'gcall:add', { roomId: st.data!.roomId, userIds: [c.id, d.id] })).data?.rung, [c.id, d.id]);
      // the room is full (2 in, 2 ringing): a double tap is still ok
      const again = await emitAck<{ rung: string[] }>(sa, 'gcall:add', { roomId: st.data!.roomId, userIds: [c.id] });
      assert.ok(again.ok, JSON.stringify(again.error));
      assert.deepEqual(again.data?.rung, []);
      assert.equal((await emitAck(sa, 'gcall:add', { roomId: st.data!.roomId, userIds: [randomUUID()] })).error?.code, 'user_unavailable');
      for (const x of [sa, sb]) await emitAck(x, 'gcall:leave', { roomId: st.data!.roomId });
    } finally { for (const x of [sa, sb, sc, sd]) x.close(); }
  });
});

/* ------------------------------------------------------------------ socket signalling bucket */
describe('call signalling has its own socket budget', T, () => {
  test('a burst of ICE candidates goes through; other events keep their limit', async () => {
    const own = await startTestServer({ RATE_LIMIT_MULTIPLIER: '1' });
    try {
      const [a, b] = [await signup(own), await signup(own)];
      const [sa, sb] = await Promise.all([connect(own, a), connect(own, b)]);
      const inc = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await inc;
      assert.ok((await emitAck(sb, 'call:accept', { callId: inv.data!.callId })).ok);
      const acks = await Promise.all(Array.from({ length: 250 }, (_, i) => emitAck(sa, 'call:ice-candidate', { callId: inv.data!.callId, candidate: { candidate: `candidate:${i} 1 udp 1 10.0.0.1 ${1000 + i} typ host`, sdpMid: '0', sdpMLineIndex: 0 } })));
      assert.equal(acks.filter((x) => !x.ok).length, 0, JSON.stringify(acks.find((x) => !x.ok)?.error));
      const beats = await Promise.all(Array.from({ length: 100 }, () => emitAck(sa, 'heartbeat')));
      assert.ok(beats.some((x) => x.error?.code === 'rate_limited'), 'still bounded for everything else');
      sa.close(); sb.close();
    } finally { await own.close(); }
  });
});

