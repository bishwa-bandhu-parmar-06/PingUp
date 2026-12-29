/// <reference types="node" />
/** Merge: a 1-to-1 call (ringing as call waiting, or taken with the group call on hold) joins my group call. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Socket } from 'socket.io-client';
import { auth, connect, emitAck, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ CALL_RECONNECT_GRACE_SECONDS: '1', CALL_RING_TIMEOUT_SECONDS: '20' }); });
after(async () => { await s.close(); });
const T = { timeout: 60_000 };
const current = async (u: TestUser) => (await s.api.get('/api/v1/calls/current').set(auth(u))).body;

/** a starts a group call with the others; they all answer */
async function room(sa: Socket, others: [Socket, TestUser][]) {
  const rings = others.map(([sx]) => waitFor(sx, 'gcall:incoming'));
  const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: others.map(([, u]) => u.id), media: 'voice' });
  assert.ok(st.ok, JSON.stringify(st.error));
  await Promise.all(rings);
  const roomId = st.data!.roomId;
  for (const [sx] of others) assert.ok((await emitAck(sx, 'gcall:accept', { roomId })).ok);
  return roomId;
}

/** d calls a, who is in a group call: it rings as call waiting */
async function ring(sa: Socket, sd: Socket, a: TestUser, d: TestUser) {
  const inc = waitFor(sa, 'call:incoming', (p) => p.from.id === d.id);
  const inv = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: a.id, media: 'voice' });
  assert.ok(inv.ok, JSON.stringify(inv.error));
  assert.equal((await inc).waiting, true);
  return inv.data!.callId;
}

describe('merge a call into my group call', T, () => {
  test('while it rings: the caller joins the room without ringing again and offers everyone', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const roomId = await room(sa, [[sb, b], [sc, c]]);
      const callId = await ring(sa, sd, a, d);

      const moved = waitFor(sd, 'call:to-group', (p) => p.callId === callId);
      const joinedB = waitFor(sb, 'gcall:joined', (p) => p.userId === d.id);
      const endedA = waitFor(sa, 'call:ended', (p) => p.callId === callId);
      const r = await emitAck<{ roomId: string }>(sa, 'call:merge', { callId });
      assert.ok(r.ok, JSON.stringify(r.error));
      assert.equal(r.data!.roomId, roomId);

      const m = await moved;
      assert.equal(m.from, a.id);
      assert.equal(m.room.roomId, roomId);
      assert.deepEqual([...m.room.peers].sort(), [a.id, b.id, c.id].sort(), 'd offers everyone already there');
      await joinedB;
      assert.equal((await endedA).reason, 'merged');

      assert.equal((await current(a)).direct, null);
      const st = await emitAck<{ joined: string[] }>(sb, 'gcall:rejoin', { roomId });
      assert.equal(st.data!.joined.length, 4);
      // the old call id is gone: a late hang-up from d's phone changes nothing
      assert.equal((await emitAck(sd, 'call:end', { callId })).error?.code, 'call_not_found');
      assert.equal((await emitAck<{ joined: string[] }>(sb, 'gcall:rejoin', { roomId })).data!.joined.length, 4);
    } finally {
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });

  test('after Hold & accept: the caller joins and my group call comes off hold', async () => {
    const [a, b, d] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, d)]);
    try {
      const roomId = await room(sa, [[sb, b]]);
      const callId = await ring(sa, sd, a, d);
      assert.ok((await emitAck(sa, 'gcall:hold', { roomId, held: true })).ok);
      assert.ok((await emitAck(sa, 'call:accept', { callId })).ok);

      const resumed = waitFor(sb, 'gcall:hold', (p) => p.userId === a.id && !p.held);
      const moved = waitFor(sd, 'call:to-group', (p) => p.callId === callId);
      assert.ok((await emitAck(sa, 'call:merge', { callId })).ok);
      await resumed;
      assert.deepEqual([...(await moved).room.peers].sort(), [a.id, b.id].sort());
      const st = await emitAck<{ joined: string[]; onHold: string[] }>(sb, 'gcall:rejoin', { roomId });
      assert.equal(st.data!.joined.length, 3);
      assert.deepEqual(st.data!.onHold, []);
    } finally {
      for (const x of [sa, sb, sd]) x.close();
    }
  });

  test('refused: full room, a block in the room, no group call, not my call — the call keeps ringing', async () => {
    const [a, b, c, e, d, x] = await Promise.all([signup(s), signup(s), signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, se, sd, sx] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, e), connect(s, d), connect(s, x)]);
    try {
      // 4 people already: no room for d
      const full = await room(sa, [[sb, b], [sc, c], [se, e]]);
      let callId = await ring(sa, sd, a, d);
      assert.equal((await emitAck(sa, 'call:merge', { callId })).error?.code, 'too_many_participants');
      assert.equal((await current(a)).incoming?.callId ?? (await current(a)).direct?.callId, callId, 'still ringing');
      // someone else can't merge a's call
      assert.equal((await emitAck(sx, 'call:merge', { callId })).error?.code, 'not_in_call');
      assert.ok((await emitAck(sd, 'call:end', { callId })).ok);

      // e leaves; b has blocked d: d can't join a room b is in
      assert.ok((await emitAck(se, 'gcall:leave', { roomId: full })).ok);
      assert.equal((await s.api.put(`/api/v1/users/${d.id}/block`).set(auth(b))).status < 300, true);
      callId = await ring(sa, sd, a, d);
      assert.equal((await emitAck(sa, 'call:merge', { callId })).error?.code, 'user_unavailable');
      assert.ok((await emitAck(sd, 'call:end', { callId })).ok);

      // not in a group call at all: nothing to merge into
      const inv = await emitAck<{ callId: string }>(sx, 'call:invite', { toUserId: e.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv.error));
      assert.equal((await emitAck(se, 'call:merge', { callId: inv.data!.callId })).error?.code, 'no_group_call');
    } finally {
      for (const y of [sa, sb, sc, se, sd, sx]) y.close();
    }
  });
});
