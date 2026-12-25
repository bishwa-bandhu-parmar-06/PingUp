/// <reference types="node" />
/** Hold a group call to take a 1-to-1 call: the room keeps my place, then I return (or swap back and forth). */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Socket } from 'socket.io-client';
import { auth, connect, emitAck, expectNo, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ CALL_RECONNECT_GRACE_SECONDS: '1', CALL_RING_TIMEOUT_SECONDS: '20' }); });
after(async () => { await s.close(); });
const T = { timeout: 60_000 };
const current = async (u: TestUser) => (await s.api.get('/api/v1/calls/current').set(auth(u))).body;

/** a starts a group call with b and c; both answer */
async function room(sa: Socket, sb: Socket, sc: Socket, b: TestUser, c: TestUser) {
  const incB = waitFor(sb, 'gcall:incoming');
  const incC = waitFor(sc, 'gcall:incoming');
  const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'voice' });
  assert.ok(st.ok, JSON.stringify(st.error));
  await Promise.all([incB, incC]);
  const roomId = st.data!.roomId;
  assert.ok((await emitAck(sb, 'gcall:accept', { roomId })).ok);
  assert.ok((await emitAck(sc, 'gcall:accept', { roomId })).ok);
  return roomId;
}

describe('hold a group call for a 1-to-1 call', T, () => {
  test('hold & accept, others see "on hold", busy rules, swap both ways, back when the call ends', async () => {
    const [a, b, c, d, e] = await Promise.all([signup(s), signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd, se] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d), connect(s, e)]);
    try {
      const roomId = await room(sa, sb, sc, b, c);

      // holding with no 1-to-1 call to take is refused
      assert.equal((await emitAck(sa, 'gcall:hold', { roomId, held: true })).error?.code, 'no_call');

      // d calls a: call waiting; answering without holding the room is refused
      const inc = waitFor(sa, 'call:incoming', (p) => p.from.id === d.id);
      const inv = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: a.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv.error));
      const direct = inv.data!.callId;
      assert.equal((await inc).waiting, true);
      assert.equal((await emitAck(sa, 'call:accept', { callId: direct })).error?.code, 'already_in_call');

      // Hold & accept: b and c are told a is on hold
      const heldB = waitFor(sb, 'gcall:hold', (p) => p.userId === a.id);
      assert.deepEqual((await emitAck(sa, 'gcall:hold', { roomId, held: true })).data, { held: true, swapped: null });
      assert.deepEqual(await heldB, { roomId, userId: a.id, held: true, onHold: [a.id] });
      assert.ok((await emitAck(sa, 'call:accept', { callId: direct })).ok);
      assert.equal((await current(a)).direct.callId, direct);

      // a stays in the room: signals still reach them, and a rejoin shows them on hold
      const rj = await emitAck<{ joined: string[]; onHold: string[] }>(sb, 'gcall:rejoin', { roomId });
      assert.ok(rj.data!.joined.includes(a.id));
      assert.deepEqual(rj.data!.onHold, [a.id]);
      assert.ok((await emitAck(sb, 'gcall:signal', { roomId, to: a.id, kind: 'ice', candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 9 typ host' } })).ok);

      // both places used: another caller gets busy; a can't start anything else, or turn the call into a group
      assert.equal((await emitAck(se, 'call:invite', { toUserId: a.id, media: 'voice' })).error?.code, 'busy');
      assert.equal((await emitAck(sa, 'call:invite', { toUserId: e.id, media: 'voice' })).error?.code, 'already_in_call');
      assert.equal((await emitAck(sa, 'gcall:start', { userIds: [e.id], media: 'voice' })).error?.code, 'already_in_call');
      assert.equal((await emitAck(sd, 'call:add-people', { callId: direct, userIds: [e.id] })).error?.code, 'in_group_call');

      // Return to the group: the 1-to-1 call goes on hold (swap)
      const heldD = waitFor(sd, 'call:hold', (p) => p.callId === direct);
      const backB = waitFor(sb, 'gcall:hold', (p) => p.userId === a.id && !p.held);
      assert.deepEqual((await emitAck(sa, 'gcall:hold', { roomId, held: false })).data, { held: false, swapped: direct });
      assert.equal((await heldD).held, true);
      assert.deepEqual((await backB).onHold, []);
      assert.equal((await current(a)).direct.held, 'me');

      // Swap again from the group screen: resuming the 1-to-1 call holds the room
      const heldAgain = waitFor(sc, 'gcall:hold', (p) => p.userId === a.id && p.held);
      assert.ok((await emitAck(sa, 'call:hold', { callId: direct, held: false })).ok);
      await heldAgain;

      // the 1-to-1 call ends: a is back in the room automatically, everyone (a's phone too) is told
      const resumedA = waitFor(sa, 'gcall:hold', (p) => p.userId === a.id && !p.held);
      const resumedB = waitFor(sb, 'gcall:hold', (p) => p.userId === a.id && !p.held);
      assert.ok((await emitAck(sd, 'call:end', { callId: direct })).ok);
      await Promise.all([resumedA, resumedB]);
      assert.equal((await current(a)).direct, null);

      // a is free for 1-to-1 waiting again, and the room is intact
      const st = await emitAck<{ joined: string[] }>(sa, 'gcall:rejoin', { roomId });
      assert.equal(st.data!.joined.length, 3);
    } finally {
      for (const x of [sa, sb, sc, sd, se]) x.close();
    }
  });

  test('the caller gives up after I held the room: it comes back; leaving clears my hold', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const roomId = await room(sa, sb, sc, b, c);
      const inc = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: b.id, media: 'video' });
      await inc;
      assert.ok((await emitAck(sb, 'gcall:hold', { roomId, held: true })).ok);
      // d hangs up before b answers: b's hold ends by itself
      const back = waitFor(sa, 'gcall:hold', (p) => p.userId === b.id && !p.held);
      assert.ok((await emitAck(sd, 'call:end', { callId: inv.data!.callId })).ok);
      await back;

      // held again for a new call, then b leaves the room: the 1-to-1 call goes on, nobody waits for b
      const inc2 = waitFor(sb, 'call:incoming');
      const inv2 = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: b.id, media: 'voice' });
      await inc2;
      assert.ok((await emitAck(sb, 'gcall:hold', { roomId, held: true })).ok);
      assert.ok((await emitAck(sb, 'call:accept', { callId: inv2.data!.callId })).ok);
      const left = waitFor(sa, 'gcall:state', (p) => !p.joined.includes(b.id));
      assert.ok((await emitAck(sb, 'gcall:leave', { roomId })).ok);
      assert.deepEqual((await left).onHold, []);
      await expectNo(sb, 'call:ended');
      assert.equal((await current(b)).direct.callId, inv2.data!.callId);
      await emitAck(sd, 'call:end', { callId: inv2.data!.callId });
    } finally {
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });

  test('a held person whose connection drops keeps their place for the grace period only', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const roomId = await room(sa, sb, sc, b, c);
      const inc = waitFor(sc, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: c.id, media: 'voice' });
      await inc;
      assert.ok((await emitAck(sc, 'gcall:hold', { roomId, held: true })).ok);
      assert.ok((await emitAck(sc, 'call:accept', { callId: inv.data!.callId })).ok);
      // held for a while with a live connection: still in the room
      await sleep(1500);
      assert.ok((await emitAck<{ joined: string[] }>(sa, 'gcall:rejoin', { roomId })).data!.joined.includes(c.id));
      // the connection drops: gone after the grace period, like anyone else
      const gone = waitFor(sa, 'gcall:left', (p) => p.userId === c.id, 5000);
      sc.close();
      await gone;
    } finally {
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });
});

describe('hold a group call for a call in another app (SIM, WhatsApp)', T, () => {
  test('everyone sees "on hold", no 1-to-1 call needed, nothing swapped, back on request', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const roomId = await room(sa, sb, sc, b, c);
      const heldB = waitFor(sb, 'gcall:hold', (p) => p.userId === a.id && p.held);
      assert.deepEqual((await emitAck(sa, 'gcall:hold', { roomId, held: true, external: true })).data, { held: true, swapped: null });
      assert.deepEqual(await heldB, { roomId, userId: a.id, held: true, onHold: [a.id] });
      // the room doesn't bring a back by itself (no 1-to-1 call ended)
      await sleep(300);
      assert.deepEqual((await emitAck<{ onHold: string[] }>(sb, 'gcall:rejoin', { roomId })).data!.onHold, [a.id]);
      const backC = waitFor(sc, 'gcall:hold', (p) => p.userId === a.id && !p.held);
      assert.deepEqual((await emitAck(sa, 'gcall:hold', { roomId, held: false, external: true })).data, { held: false, swapped: null });
      assert.deepEqual((await backC).onHold, []);
      // a plain hold with no call to take is still refused
      assert.equal((await emitAck(sa, 'gcall:hold', { roomId, held: true })).error?.code, 'no_call');
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });
});
