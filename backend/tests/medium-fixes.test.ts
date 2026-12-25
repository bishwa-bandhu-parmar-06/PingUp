/// <reference types="node" />
/** Failed pushes sent again, group calls on a dead connection, hanging up while people are added, background alerts. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { sessions } from '../src/db/schema.js';
import { callTimings } from '../src/services/call.service.js';
import { FcmPush, pushRetry, type PushOptions } from '../src/services/push.service.js';
import { auth, connect, emitAck, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
const was = { delays: pushRetry.delaysMs, unreached: callTimings.unreachedMs };
before(async () => {
  s = await startTestServer({ CALL_RING_TIMEOUT_SECONDS: '20' });
  pushRetry.delaysMs = [10, 10];
  callTimings.unreachedMs = 150;
});
after(async () => {
  pushRetry.delaysMs = was.delays;
  callTimings.unreachedMs = was.unreached;
  await s.close();
});
beforeEach(() => { s.push.sent.length = 0; });
const T = { timeout: 60_000 };
const pushes = (u: TestUser, type: string) => s.push.sent.filter((x) => x.userId === u.id && x.payload.data?.type === type).map((x) => x.payload.data!);
const gm = () => s.ctx.groupCalls as unknown as { busy(id: string): boolean; rooms: Map<string, object> };

describe('a push Google’s service refused', T, () => {
  /** `answers`: the status of each request in turn (the last one repeats) */
  async function run(answers: number[], opts: PushOptions = {}, tokens = ['one']) {
    const u = await signup(s);
    await s.ctx.db.update(sessions).set({ pushToken: tokens[0] }).where(eq(sessions.userId, u.id));
    const [row] = await s.ctx.db.select().from(sessions).where(eq(sessions.userId, u.id));
    for (const t of tokens.slice(1)) await s.ctx.db.insert(sessions).values({ userId: u.id, familyId: row.familyId, tokenHash: `${t}-${u.id}`, expiresAt: row.expiresAt, pushToken: t });
    const asked: string[] = [];
    const fetchFn = (async (_url: string, init: { body: string }) => {
      asked.push(JSON.parse(init.body).message.token);
      const status = answers[Math.min(asked.length, answers.length) - 1];
      return new Response(status === 404 ? 'UNREGISTERED' : '', { status });
    }) as unknown as typeof fetch;
    const push = new FcmPush(s.ctx.db, { projectId: 'p', clientEmail: 'e@x', privateKey: 'k' }, fetchFn);
    (push as unknown as { jwt: object }).jwt = { getAccessToken: async () => ({ token: 't' }) };
    await push.sendToUser(u.id, { title: 'a', body: 'b', data: { type: 'message' } }, opts);
    await sleep(250);
    return asked;
  }

  test('is sent again until it goes through', async () => {
    assert.equal((await run([503, 429, 200])).length, 3);
    assert.equal((await run([200])).length, 1);
  });
  test('only to the phone that missed it', async () => {
    const asked = await run([200, 500, 200], {}, ['one', 'two']);
    assert.equal(asked.length, 3);
    assert.equal(asked[2], asked[1]);
  });
  test('not once it is out of date, and never for a token that is gone', async () => {
    assert.equal((await run([503], { still: () => false })).length, 1);
    assert.equal((await run([404])).length, 1);
    assert.equal((await run([400])).length, 1);
  });
  test('says so after the last try', async () => {
    let failed = 0;
    assert.equal((await run([503], { onFailed: () => { failed++; } })).length, 3);
    assert.equal(failed, 1);
  });
});

describe('group call to an app that looks connected', T, () => {
  async function ring(rings: boolean) {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    const inc = waitFor(sb, 'gcall:incoming');
    const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
    assert.ok(st.ok, JSON.stringify(st.error));
    const roomId = st.data!.roomId;
    await inc;
    if (rings) assert.ok((await emitAck(sb, 'gcall:ringing', { roomId })).ok);
    await sleep(350);
    const rang = pushes(b, 'group_call');
    await emitAck(sa, 'gcall:leave', { roomId });
    await sleep(150);
    sa.close(); sb.close();
    return { rang, missed: pushes(b, 'missed_call') };
  }
  test('never answers: it rings by push, and the missed call is pushed too', async () => {
    const r = await ring(false);
    assert.equal(r.rang.length, 1);
    assert.equal(r.rang[0].late, '1');
    assert.equal(r.missed.length, 1);
  });
  test('says it rings: no push at all', async () => {
    const r = await ring(true);
    assert.deepEqual([r.rang.length, r.missed.length], [0, 0]);
  });
});

describe('people added as a call ends', T, () => {
  test('everyone leaves a group call while someone is added: nothing keeps ringing', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const inc = waitFor(sb, 'gcall:incoming');
      const { roomId } = (await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' })).data!;
      await inc;
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId })).ok);
      let ringing = false;
      sc.on('gcall:incoming', () => { ringing = true; });
      sc.on('gcall:ended', () => { ringing = false; });
      await Promise.all([emitAck(sa, 'gcall:add', { roomId, userIds: [c.id] }), emitAck(sa, 'gcall:leave', { roomId }), emitAck(sb, 'gcall:leave', { roomId })]);
      await sleep(300);
      assert.equal(ringing, false);
      assert.equal(gm().rooms.has(roomId), false);
      assert.deepEqual([a, b, c].map((u) => gm().busy(u.id)), [false, false, false]);
    } finally { for (const x of [sa, sb, sc]) x.close(); }
  });

  test('hanging up during "Add participant" leaves no one behind in the call', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      for (const who of ['me', 'peer'] as const) {
        const inc = waitFor(sb, 'call:incoming');
        const { callId } = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!;
        await inc;
        assert.ok((await emitAck(sb, 'call:accept', { callId })).ok);
        await Promise.all([emitAck(sa, 'call:add-people', { callId, userIds: [c.id] }), emitAck(who === 'me' ? sa : sb, 'call:end', { callId })]);
        await sleep(300);
        assert.equal(gm().busy(who === 'me' ? a.id : b.id), false, who);
        // whoever is still in it can leave as usual
        await emitAck(who === 'me' ? sb : sa, 'gcall:leave', { roomId: callId });
        await sleep(100);
        assert.deepEqual([a, b, c].map((u) => gm().busy(u.id)), [false, false, false], who);
      }
    } finally { for (const x of [sa, sb, sc]) x.close(); }
  });
});

test('a hang-up the other phone sent just before it heard of the group call still counts', T, async () => {
  const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
  const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
  try {
    const inc = waitFor(sb, 'call:incoming');
    const { callId } = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!;
    await inc;
    assert.ok((await emitAck(sb, 'call:accept', { callId })).ok);
    assert.ok((await emitAck(sa, 'call:add-people', { callId, userIds: [c.id] })).ok);
    assert.ok((await emitAck(sb, 'call:end', { callId })).ok);
    assert.equal(gm().busy(b.id), false);
    assert.equal((await emitAck(sb, 'call:end', { callId })).error?.code, 'call_not_found', 'only once');
  } finally { for (const x of [sa, sb, sc]) x.close(); }
});

test('a scheduled call reaches a guest whose app is in the background', T, async () => {
  const [host, guest] = await Promise.all([signup(s), signup(s)]);
  const sg = await connect(s, guest);
  try {
    const create = async () => {
      const r = await s.api.post('/api/v1/calls/events').set(auth(host)).send({ title: 'Call', startsAt: new Date(Date.now() + 3_600_000).toISOString(), endsAt: new Date(Date.now() + 7_200_000).toISOString(), media: 'voice', guestIds: [guest.id] });
      assert.ok(r.status < 300, JSON.stringify(r.body));
      await sleep(50);
    };
    await create();
    assert.equal(pushes(guest, 'call_event').length, 0, 'in front: over the connection');
    assert.ok((await emitAck(sg, 'app:state', { background: true })).ok);
    await create();
    assert.equal(pushes(guest, 'call_event').length, 1);
  } finally { sg.close(); }
});
