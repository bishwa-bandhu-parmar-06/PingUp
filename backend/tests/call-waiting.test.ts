/// <reference types="node" />
/** Call waiting and hold: one active + one held call per person, busy only when both are used. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Socket } from 'socket.io-client';
import { auth, connect, emitAck, expectNo, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ CALL_RECONNECT_GRACE_SECONDS: '1', CALL_RING_TIMEOUT_SECONDS: '20' }); });
after(async () => { await s.close(); });
const T = { timeout: 60_000 };
const current = async (u: TestUser) => (await s.api.get('/api/v1/calls/current').set(auth(u))).body;

async function connected(sa: Socket, sb: Socket, b: TestUser) {
  const inc = waitFor(sb, 'call:incoming');
  const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'video' });
  assert.ok(inv.ok, JSON.stringify(inv.error));
  await inc;
  assert.ok((await emitAck(sb, 'call:accept', { callId: inv.data!.callId })).ok);
  return inv.data!.callId;
}

describe('call waiting and hold', T, () => {
  test('a second call rings as call waiting (caller hears ringing), hold & accept, swap, end', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const first = await connected(sa, sb, b);

      // c calls b during the call: it rings (waiting), and c is told it's ringing
      const inc = waitFor(sb, 'call:incoming', (p) => p.from.id === c.id);
      const ringing = waitFor(sc, 'call:ringing');
      const inv = await emitAck<{ callId: string }>(sc, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv.error));
      const second = inv.data!.callId;
      assert.equal((await inc).waiting, true);
      await emitAck(sb, 'call:ringing', { callId: second });
      await ringing;

      // both of b's places are used: a third caller gets busy
      assert.equal((await emitAck(sd, 'call:invite', { toUserId: b.id, media: 'voice' })).error?.code, 'busy');
      // a (whose call is live) can still be called; c can't place another call
      assert.equal((await emitAck(sc, 'call:invite', { toUserId: d.id, media: 'voice' })).error?.code, 'already_in_call');

      // answering without holding or ending the live call is refused
      assert.equal((await emitAck(sb, 'call:accept', { callId: second })).error?.code, 'hold_first');

      // Hold & accept
      const heldA = waitFor(sa, 'call:hold', (p) => p.callId === first);
      assert.deepEqual((await emitAck(sb, 'call:hold', { callId: first, held: true })).data, { held: true, swapped: null });
      assert.deepEqual(await heldA, { callId: first, from: b.id, held: true });
      const accepted = waitFor(sc, 'call:accepted');
      assert.ok((await emitAck(sb, 'call:accept', { callId: second })).ok);
      await accepted;

      const now = await current(b);
      assert.equal(now.direct.callId, second, 'the active call comes first');
      assert.deepEqual(now.calls.map((x: { callId: string; held?: string }) => [x.callId, x.held ?? null]).sort(), [[first, 'me'], [second, null]].sort());
      assert.equal((await current(a)).direct.held, 'peer');

      // only one call on hold
      assert.equal((await emitAck(sb, 'call:hold', { callId: second, held: true })).error?.code, 'one_on_hold');
      // the held call can't be turned into a group call
      assert.equal((await emitAck(sa, 'call:add-people', { callId: first, userIds: [d.id] })).error?.code, 'on_hold');

      // swap: resuming the first holds the second
      const resumedA = waitFor(sa, 'call:hold', (p) => p.held === false);
      const heldC = waitFor(sc, 'call:hold', (p) => p.held === true);
      assert.deepEqual((await emitAck(sb, 'call:hold', { callId: first, held: false })).data, { held: false, swapped: second });
      await Promise.all([resumedA, heldC]);
      assert.equal((await current(b)).direct.callId, first);

      // the active call ends: the held one stays
      const endedA = waitFor(sa, 'call:ended');
      assert.ok((await emitAck(sb, 'call:end', { callId: first })).ok);
      await endedA;
      const left = await current(b);
      assert.equal(left.direct.callId, second);
      assert.equal(left.direct.held, 'me');
      assert.equal(left.calls, undefined, 'one call: same answer as before');
      // one call (held) again: a new call rings as waiting
      const inc2 = waitFor(sb, 'call:incoming', (p) => p.from.id === d.id);
      const inv2 = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv2.ok);
      assert.equal((await inc2).waiting, true);
      // Decline: the caller is told, the held call is untouched
      const declined = waitFor(sd, 'call:declined');
      assert.ok((await emitAck(sb, 'call:decline', { callId: inv2.data!.callId })).ok);
      await declined;
      assert.ok((await emitAck(sb, 'call:hold', { callId: second, held: false })).ok);
      assert.equal((await current(b)).direct.held, undefined);
      assert.ok((await emitAck(sc, 'call:end', { callId: second })).ok);
      assert.equal((await current(b)).direct, null);
    } finally {
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });

  test('End & accept; a call that is still ringing makes the callee busy; waiting becomes ordinary when the call ends', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      // a ringing (unanswered) call: a second caller is busy, as before
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.equal((await emitAck(sc, 'call:invite', { toUserId: b.id, media: 'voice' })).error?.code, 'busy');
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });

      const first = await connected(sa, sb, b);
      const inv2 = await emitAck<{ callId: string }>(sc, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv2.ok);
      // End & accept
      assert.ok((await emitAck(sb, 'call:end', { callId: first })).ok);
      assert.ok((await emitAck(sb, 'call:accept', { callId: inv2.data!.callId })).ok);
      assert.equal((await current(b)).direct.callId, inv2.data!.callId);
      assert.equal((await current(b)).direct.waiting, undefined);

      // the other side ends its live call while a waiting one rings: it's an ordinary incoming call now
      const inv3 = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv3.ok);
      assert.equal((await current(b)).calls.find((x: { callId: string }) => x.callId === inv3.data!.callId).waiting, true);
      await emitAck(sc, 'call:end', { callId: inv2.data!.callId });
      const solo = await current(b);
      assert.equal(solo.direct.callId, inv3.data!.callId);
      assert.equal(solo.direct.waiting, undefined);
      await emitAck(sd, 'call:end', { callId: inv3.data!.callId });
    } finally {
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });

  test('connection drop: both calls get the grace, and both end when it runs out', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const first = await connected(sa, sb, b);
      await emitAck(sb, 'call:hold', { callId: first, held: true });
      const second = await connected(sc, sb, b);
      const recA = waitFor(sa, 'call:peer-reconnecting');
      const recC = waitFor(sc, 'call:peer-reconnecting');
      const endA = waitFor(sa, 'call:ended', () => true, 5000);
      const endC = waitFor(sc, 'call:ended', () => true, 5000);
      sb.close();
      await Promise.all([recA, recC]);
      assert.equal((await endA).reason, 'connection_lost');
      assert.equal((await endC).reason, 'connection_lost');
      assert.equal((await current(a)).direct, null);
      assert.ok(second);
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });

  test('hold is only for people in a live call', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.equal((await emitAck(sa, 'call:hold', { callId: inv.data!.callId, held: true })).error?.code, 'call_not_connected');
      await emitAck(sb, 'call:accept', { callId: inv.data!.callId });
      assert.equal((await emitAck(sc, 'call:hold', { callId: inv.data!.callId, held: true })).error?.code, 'not_in_call');
      // the other side may hold too; each resumes their own hold
      await emitAck(sa, 'call:hold', { callId: inv.data!.callId, held: true });
      await emitAck(sb, 'call:hold', { callId: inv.data!.callId, held: true });
      await emitAck(sa, 'call:hold', { callId: inv.data!.callId, held: false });
      assert.equal((await current(a)).direct.held, 'peer');
      await expectNo(sb, 'call:ended', () => true, 200);
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
      await sleep(50);
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });
});
