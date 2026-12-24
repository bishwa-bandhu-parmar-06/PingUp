/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Socket } from 'socket.io-client';
import { auth, connect, emitAck, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const api = () => s.api;
const T = { timeout: 120_000 };

/** a calls b and b answers → the live call id */
async function connected(sa: Socket, sb: Socket, b: TestUser, media: 'voice' | 'video' = 'voice') {
  const inc = waitFor(sb, 'call:incoming');
  const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media });
  assert.ok(inv.ok, JSON.stringify(inv.error));
  await inc;
  const accepted = waitFor(sa, 'call:accepted');
  assert.ok((await emitAck(sb, 'call:accept', { callId: inv.data!.callId })).ok);
  await accepted;
  return inv.data!.callId;
}

describe('1-to-1 calls: switch to video, add participant', T, () => {
  test('call:incoming carries a decline token: Decline on the backgrounded app’s notification declines the call', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    try {
      const inc = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      const callId = inv.data!.callId;
      const dt = (await inc).dt as string;
      assert.ok(dt, 'call:incoming has dt');
      // a token for this call only
      const other = await api().post(`/api/v1/calls/${callId}/decline-from-push`).send({ token: `${dt}x` });
      assert.notEqual(other.body.declined, true);
      const declined = waitFor(sa, 'call:declined');
      const r = await api().post(`/api/v1/calls/${callId}/decline-from-push`).send({ token: dt });
      assert.equal(r.status, 200);
      assert.equal(r.body.declined, true);
      assert.equal((await declined).callId, callId);
      const log = (await api().get('/api/v1/calls').set(auth(a))).body.calls;
      assert.equal(log.find((x: { id: string }) => x.id === callId).state, 'declined');
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('voice → video: only once connected, the other side is told, renegotiation relays both ways, the log shows video', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    try {
      const inc = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await inc;
      // still ringing → no switch
      const early = await emitAck(sa, 'call:media-state', { callId: inv.data!.callId, video: true, lowData: false });
      assert.equal(early.error?.code, 'call_not_connected');
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });

      const callId = await connected(sa, sb, b);
      const told = waitFor(sb, 'call:media-state');
      const up = await emitAck<{ media: string }>(sa, 'call:media-state', { callId, video: true, lowData: false });
      assert.ok(up.ok, JSON.stringify(up.error));
      assert.equal(up.data?.media, 'video');
      const t = await told;
      assert.equal(t.callId, callId);
      assert.equal(t.from, a.id);
      assert.equal(t.media, 'video');
      // the callee turning its camera on renegotiates through the same relay
      const offer = waitFor(sa, 'call:offer');
      assert.ok((await emitAck(sb, 'call:offer', { callId, sdp: { type: 'offer', sdp: 'v=0 video' } })).ok);
      assert.equal((await offer).from, b.id);
      const answer = waitFor(sb, 'call:answer');
      assert.ok((await emitAck(sa, 'call:answer', { callId, sdp: { type: 'answer', sdp: 'v=0 video' } })).ok);
      assert.equal((await answer).from, a.id);
      // someone else can't touch it
      const c = await signup(s);
      const sc = await connect(s, c);
      assert.equal((await emitAck(sc, 'call:media-state', { callId, video: true, lowData: false })).error?.code, 'not_in_call');
      sc.close();

      await emitAck(sa, 'call:end', { callId });
      const log = (await api().get('/api/v1/calls').set(auth(b))).body.calls;
      assert.equal(log.find((x: { id: string }) => x.id === callId).media, 'video');
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('add participant: the call becomes a group call — both move in without ringing, the added person is rung', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const callId = await connected(sa, sb, b, 'video');
      const moved = waitFor(sb, 'call:to-group');
      const ringC = waitFor(sc, 'gcall:incoming');
      const add = await emitAck<{ room: { roomId: string; joined: string[]; ringing: string[]; media: string; chatId: null; peers: string[] }; rung: string[]; people: { id: string }[] }>(sa, 'call:add-people', { callId, userIds: [c.id] });
      assert.ok(add.ok, JSON.stringify(add.error));
      const room = add.data!.room;
      assert.equal(room.roomId, callId); // same call
      assert.equal(room.media, 'video');
      assert.equal(room.chatId, null);
      assert.deepEqual(room.joined.sort(), [a.id, b.id].sort());
      assert.deepEqual(room.ringing, [c.id]);
      assert.deepEqual(room.peers, [b.id]); // I offer to b
      assert.deepEqual(add.data!.rung, [c.id]);
      assert.deepEqual(add.data!.people.map((p) => p.id).sort(), [b.id, c.id].sort());

      const m = await moved;
      assert.equal(m.callId, callId);
      assert.equal(m.from, a.id);
      assert.equal(m.room.roomId, callId);
      assert.deepEqual(m.room.peers, []); // b waits for a's offer
      assert.deepEqual(m.people.map((p: { id: string }) => p.id).sort(), [a.id, c.id].sort());
      const inc = await ringC;
      assert.equal(inc.roomId, callId);
      assert.equal(inc.from.id, a.id);

      // the 1-to-1 call is gone; the room relays between a and b straight away
      assert.equal((await emitAck(sa, 'call:end', { callId })).error?.code, 'call_not_found');
      const offer = waitFor(sb, 'gcall:signal', (p) => p.kind === 'offer');
      assert.ok((await emitAck(sa, 'gcall:signal', { roomId: callId, to: b.id, kind: 'offer', sdp: { type: 'offer', sdp: 'v=0' } })).ok);
      assert.equal((await offer).from, a.id);
      // a and b are in a group call: a 1-to-1 call rings as call waiting, a second one is busy
      const d = await signup(s);
      const sd = await connect(s, d);
      const w = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(w.ok, JSON.stringify(w.error));
      const e2 = await signup(s);
      const se2 = await connect(s, e2);
      assert.equal((await emitAck(se2, 'call:invite', { toUserId: b.id, media: 'voice' })).error?.code, 'busy');
      await emitAck(sd, 'call:end', { callId: w.data!.callId });
      sd.close();
      se2.close();

      const acc = await emitAck<{ peers: string[] }>(sc, 'gcall:accept', { roomId: callId });
      assert.ok(acc.ok, JSON.stringify(acc.error));
      assert.deepEqual(acc.data!.peers.sort(), [a.id, b.id].sort());

      const ended = waitFor(sc, 'gcall:ended');
      await emitAck(sa, 'gcall:leave', { roomId: callId });
      await emitAck(sb, 'gcall:leave', { roomId: callId });
      await ended;
      const log = (await api().get('/api/v1/calls').set(auth(b))).body.calls;
      const g = log.find((x: { id: string }) => x.id === callId);
      assert.equal(g.isGroup, true);
      assert.equal(g.state, 'ended');
      assert.deepEqual(g.participants.map((p: { id: string }) => p.id).sort(), [a.id, c.id].sort());
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });

  test('add participant: 4-person limit, blocks either way, nobody new, busy, only while connected', async () => {
    const [a, b, c, d, e, f] = await Promise.all([signup(s), signup(s), signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sf] = await Promise.all([connect(s, a), connect(s, b), connect(s, f)]);
    try {
      // ringing: can't add yet
      const inc = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await inc;
      assert.equal((await emitAck(sa, 'call:add-people', { callId: inv.data!.callId, userIds: [c.id] })).error?.code, 'call_not_connected');
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });

      const callId = await connected(sa, sb, b);
      assert.equal((await emitAck(sa, 'call:add-people', { callId, userIds: [c.id, d.id, e.id] })).error?.code, 'too_many_participants');
      assert.equal((await emitAck(sa, 'call:add-people', { callId, userIds: [a.id, b.id] })).error?.code, 'no_participants');
      // the other person in the call blocked e → e can't be added (without saying who blocked whom)
      await api().put(`/api/v1/users/${e.id}/block`).set(auth(b));
      assert.equal((await emitAck(sa, 'call:add-people', { callId, userIds: [e.id] })).error?.code, 'user_unavailable');
      // f is on another call
      const sg = await connect(s, d);
      const incF = waitFor(sf, 'call:incoming');
      await emitAck(sg, 'call:invite', { toUserId: f.id, media: 'voice' });
      await incF;
      assert.equal((await emitAck(sa, 'call:add-people', { callId, userIds: [f.id] })).error?.code, 'busy');
      sg.close();
      // nothing changed: still the 1-to-1 call
      assert.ok((await emitAck(sa, 'call:end', { callId })).ok);
      assert.equal((await emitAck(sb, 'call:add-people', { callId, userIds: [c.id] })).error?.code, 'call_not_found');
    } finally {
      for (const x of [sa, sb, sf]) x.close();
    }
  });
});
