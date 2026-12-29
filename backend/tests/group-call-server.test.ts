/// <reference types="node" />
/** Group call server fixes: reconnect window, away list, media for newcomers, host handover, one close, SDP size,
 *  and call:to-group again with fresh peers. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { GroupCallManager } from '../src/services/groupcall.service.js';
import { connect, emitAck, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
// 2 s grace: also how long a new connection has to rejoin
before(async () => { s = await startTestServer({ CALL_RING_TIMEOUT_SECONDS: '10', CALL_RECONNECT_GRACE_SECONDS: '2' }); });
after(async () => { await s.close(); });
const T = { timeout: 40_000 };

/** a starts a call with the others, and they all answer */
async function room(sa: Socket, others: [Socket, TestUser][], media: 'voice' | 'video' = 'voice') {
  const incs = others.map(([so]) => waitFor(so, 'gcall:incoming'));
  const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: others.map(([, u]) => u.id), media });
  assert.ok(st.ok, JSON.stringify(st.error));
  await Promise.all(incs);
  for (const [so] of others) assert.ok((await emitAck(so, 'gcall:accept', { roomId: st.data!.roomId })).ok);
  return st.data!.roomId;
}

function count(socket: Socket, event: string) {
  const n = { v: 0 };
  socket.on(event, () => { n.v += 1; });
  return n;
}

describe('group call server', T, () => {
  test('four people: a restarted app that never rejoins leaves after the window; one that rejoins stays', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    let sb2: Socket | undefined;
    let sc2: Socket | undefined;
    try {
      const roomId = await room(sa, [[sb, b], [sc, c], [sd, d]]);
      // new connections while the old ones still look alive (the drop went unnoticed)
      sb2 = await connect(s, b);
      sc2 = await connect(s, c);
      const away = await waitFor(sa, 'gcall:state', (p) => p.away?.includes(b.id) && p.away?.includes(c.id));
      assert.equal(away.joined.length, 4, 'still in their places');
      // c's app is still in the call: it rejoins and is back
      const rj = await emitAck<{ peers: string[]; away: string[] }>(sc2, 'gcall:rejoin', { roomId });
      assert.ok(rj.ok);
      assert.deepEqual(rj.data!.peers.sort(), [a.id, b.id, d.id].sort());
      assert.equal(rj.data!.away.includes(c.id), false);
      // b's app restarted with no call: out after the window, and the others drop its tile
      const left = await waitFor(sa, 'gcall:left', (p) => p.userId === b.id, 15_000);
      assert.equal(left.roomId, roomId);
      const cur = (await s.api.get('/api/v1/calls/current').set({ Authorization: `Bearer ${b.accessToken}` })).body;
      assert.equal(cur.group, null, 'b is free for calls again');
      assert.equal(s.ctx.groupCalls!.current(c.id)?.state, 'joined');
      for (const x of [sa, sc2, sd]) await emitAck(x, 'gcall:leave', { roomId });
    } finally { for (const x of [sa, sb, sc, sd, sb2, sc2]) x?.close(); }
  });

  test('back online just before the grace ran out: a late rejoin still keeps the place', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb0, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    let sb: Socket | undefined;
    try {
      const roomId = await room(sa, [[sb0, b], [sc, c]]);
      const awayState = waitFor(sa, 'gcall:state', (p) => p.away?.includes(b.id));
      sb0.close();
      await awayState;
      await sleep(1600);
      sb = await connect(s, b);
      await sleep(1000); // past the 2 s grace from the drop
      const back = waitFor(sa, 'gcall:state', (p) => Array.isArray(p.away) && !p.away.includes(b.id));
      const rj = await emitAck(sb, 'gcall:rejoin', { roomId });
      assert.ok(rj.ok, JSON.stringify(rj.error));
      await back;
      for (const x of [sa, sb, sc]) await emitAck(x, 'gcall:leave', { roomId });
    } finally { for (const x of [sa, sb0, sc, sb]) x?.close(); }
  });

  test('signalling counts as being back, and a newcomer gets everyone’s mute / camera / screen', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    let sb2: Socket | undefined;
    try {
      const incB = waitFor(sb, 'gcall:incoming');
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'video' });
      const roomId = st.data!.roomId;
      await incB;
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId })).ok);
      assert.ok((await emitAck(sa, 'gcall:media', { roomId, muted: true, video: true, screen: true })).ok);
      assert.ok((await emitAck(sb, 'gcall:media', { roomId, muted: false, video: false, lowData: true })).ok);
      const acc = await emitAck<{ peerMedia: Record<string, { muted: boolean; video: boolean; screen: boolean }> }>(sc, 'gcall:accept', { roomId });
      assert.ok(acc.ok);
      assert.deepEqual(acc.data!.peerMedia[a.id], { muted: true, video: true, screen: true, lowData: false });
      assert.deepEqual(acc.data!.peerMedia[b.id], { muted: false, video: false, screen: false, lowData: true });

      sb2 = await connect(s, b);
      await waitFor(sa, 'gcall:state', (p) => p.away?.includes(b.id));
      const back = waitFor(sa, 'gcall:state', (p) => Array.isArray(p.away) && !p.away.includes(b.id));
      assert.ok((await emitAck(sb2, 'gcall:signal', { roomId, to: a.id, kind: 'offer', sdp: { type: 'offer', sdp: 'v=0' } })).ok);
      await back;
      // b leaves: its media goes from the state
      assert.ok((await emitAck(sb2, 'gcall:leave', { roomId })).ok);
      const r = await emitAck<{ peerMedia: Record<string, unknown> }>(sc, 'gcall:rejoin', { roomId });
      assert.equal(r.data!.peerMedia[b.id], undefined);
      for (const x of [sa, sc]) await emitAck(x, 'gcall:leave', { roomId });
    } finally { for (const x of [sa, sb, sc, sb2]) x?.close(); }
  });

  test('the host leaves: someone connected (not away) becomes host', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const roomId = await room(sa, [[sb, b], [sc, c]]);
      const away = waitFor(sc, 'gcall:state', (p) => p.away?.includes(b.id));
      sb.close(); // b answered first, but its connection is gone
      await away;
      const st = waitFor(sc, 'gcall:state', (p) => !p.joined.includes(a.id));
      assert.ok((await emitAck(sa, 'gcall:leave', { roomId })).ok);
      assert.equal((await st).hostId, c.id);
      await emitAck(sc, 'gcall:leave', { roomId });
    } finally { for (const x of [sa, sb, sc]) x.close(); }
  });

  test('two people leaving at once end the call once (one "ended", one missed push)', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const roomId = await room(sa, [[sb, b]]);
      // d rings by push (not connected); c is rung too and hears the end
      assert.ok((await emitAck(sa, 'gcall:add', { roomId, userIds: [d.id, c.id] })).ok);
      const ended = count(sc, 'gcall:ended');
      // started in the same tick, as with a slow database: each leave waits on its write before closing
      const g = s.ctx.groupCalls as unknown as GroupCallManager;
      await Promise.all([g.leave(a.id, roomId), g.leave(b.id, roomId)]);
      await sleep(400);
      assert.equal(ended.v, 1);
      const missed = s.push.sent.filter((p) => p.userId === d.id && p.payload.data?.type === 'missed_call' && p.payload.data?.callId === roomId);
      assert.equal(missed.length, 1);
      assert.equal(s.ctx.groupCalls!.current(a.id), null);
    } finally { for (const x of [sa, sb, sc]) x.close(); }
  });

  test('a big SDP offer (many codecs, gathered candidates) goes through', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    try {
      const roomId = await room(sa, [[sb, b]], 'video');
      const sdp = `v=0\r\n${'a=rtpmap:96 VP8/90000\r\n'.repeat(1000)}`.slice(0, 26_000);
      const got = waitFor(sa, 'gcall:signal', (p) => p.kind === 'offer');
      assert.ok((await emitAck(sb, 'gcall:signal', { roomId, to: a.id, kind: 'offer', sdp: { type: 'offer', sdp } })).ok);
      assert.equal((await got).sdp.sdp.length, sdp.length);
      await emitAck(sa, 'gcall:leave', { roomId });
    } finally { for (const x of [sa, sb]) x.close(); }
  });

  test('call:to-group sent again carries the room now, with everyone else as peers to offer', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    let sb2: Socket | undefined;
    try {
      const inc = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await inc;
      const callId = inv.data!.callId;
      assert.ok((await emitAck(sb, 'call:accept', { callId })).ok);
      const moved = waitFor(sb, 'call:to-group');
      const incC = waitFor(sc, 'gcall:incoming');
      assert.ok((await emitAck(sa, 'call:add-people', { callId, userIds: [c.id] })).ok);
      assert.deepEqual((await moved).room.peers, [], 'first time: the host offers');
      await incC;
      assert.ok((await emitAck(sc, 'gcall:accept', { roomId: callId })).ok);
      sb.close();
      await sleep(100);
      sb2 = ioClient(s.url, { auth: { token: b.accessToken, background: false }, transports: ['websocket'], reconnection: false, forceNew: true });
      const again = await waitFor(sb2, 'call:to-group');
      assert.equal(again.again, true);
      assert.deepEqual(again.room.peers.sort(), [a.id, c.id].sort());
      assert.deepEqual(again.room.joined.sort(), [a.id, b.id, c.id].sort());
      assert.ok((await emitAck(sb2, 'gcall:rejoin', { roomId: callId })).ok);
      for (const x of [sa, sb2, sc]) await emitAck(x, 'gcall:leave', { roomId: callId });
    } finally { for (const x of [sa, sb, sc, sb2]) x?.close(); }
  });
});
