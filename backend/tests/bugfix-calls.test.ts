/// <reference types="node" />
/** Call fixes from the 2026-12-24 bug hunt: blocks in group calls, one ring at a time, hold state after a
 *  reconnect, add participant with a held call, each person's own camera, link knocking. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { io as ioClient, type Socket } from 'socket.io-client';
import { callParticipants, calls } from '../src/db/schema.js';
import type { GroupCallManager } from '../src/services/groupcall.service.js';
import { auth, connect, emitAck, expectNo, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ CALL_RING_TIMEOUT_SECONDS: '20', CALL_RECONNECT_GRACE_SECONDS: '5' }); });
after(async () => { await s.close(); });
const T = { timeout: 60_000 };
const block = (by: TestUser, who: TestUser) => s.api.put(`/api/v1/users/${who.id}/block`).set(auth(by)).send({});
const current = async (u: TestUser) => (await s.api.get('/api/v1/calls/current').set(auth(u))).body;

async function connected(sa: Socket, sb: Socket, b: TestUser, media: 'voice' | 'video' = 'voice') {
  const inc = waitFor(sb, 'call:incoming');
  const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media });
  assert.ok(inv.ok, JSON.stringify(inv.error));
  await inc;
  assert.ok((await emitAck(sb, 'call:accept', { callId: inv.data!.callId })).ok);
  return inv.data!.callId;
}

describe('call fixes', T, () => {
  test('gcall:start never rings two people who have a block between them', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      assert.ok((await block(c, b)).status < 300);
      const incB = waitFor(sb, 'gcall:incoming');
      const noC = expectNo(sc, 'gcall:incoming');
      const st = await emitAck<{ roomId: string; ringing: string[] }>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'voice' });
      assert.ok(st.ok, JSON.stringify(st.error));
      assert.deepEqual(st.data!.ringing, [b.id]);
      await incB;
      await noC;
    } finally { sa.close(); sb.close(); sc.close(); }
  });

  test('gcall:add silently skips someone blocked by another participant', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      await block(b, c);
      const inc = waitFor(sb, 'gcall:incoming');
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      await inc;
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId: st.data!.roomId })).ok);
      const noC = expectNo(sc, 'gcall:incoming');
      const add = await emitAck<{ rung: string[] }>(sa, 'gcall:add', { roomId: st.data!.roomId, userIds: [c.id] });
      assert.ok(add.ok);
      assert.deepEqual(add.data!.rung, []);
      await noC;
    } finally { sa.close(); sb.close(); sc.close(); }
  });

  test('add participant leaves out one of two invitees who blocked each other', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      await block(d, c);
      const callId = await connected(sa, sb, b);
      const add = await emitAck<{ rung: string[] }>(sa, 'call:add-people', { callId, userIds: [c.id, d.id] });
      assert.ok(add.ok, JSON.stringify(add.error));
      assert.deepEqual(add.data!.rung, [c.id]);
    } finally { for (const x of [sa, sb, sc, sd]) x.close(); }
  });

  test('a link join is refused when someone in the call has a block with the joiner', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      await block(b, c);
      const link = (await s.api.post('/api/v1/calls/links').set(auth(a)).send({ media: 'voice' })).body;
      assert.ok((await emitAck(sa, 'gcall:link-join', { code: link.code })).ok);
      assert.ok((await emitAck(sb, 'gcall:link-join', { code: link.code })).ok);
      const j = await emitAck(sc, 'gcall:link-join', { code: link.code });
      assert.equal(j.error?.code, 'user_unavailable');
    } finally { sa.close(); sb.close(); sc.close(); }
  });

  test('a group ring and a 1-to-1 ring never overlap; the group can still be answered', async () => {
    const [a, b, d, e] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sd, se] = await Promise.all([connect(s, a), connect(s, b), connect(s, d), connect(s, e)]);
    try {
      const gi = waitFor(sb, 'gcall:incoming');
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      await gi;
      const noInc = expectNo(sb, 'call:incoming');
      assert.equal((await emitAck(sd, 'call:invite', { toUserId: b.id, media: 'voice' })).error?.code, 'busy');
      await noInc;
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId: st.data!.roomId })).ok);

      // the other way round: a 1-to-1 ring first makes e busy for a group call
      const inc = waitFor(se, 'call:incoming');
      assert.ok((await emitAck(sd, 'call:invite', { toUserId: e.id, media: 'voice' })).ok);
      await inc;
      assert.equal((await emitAck<{ rung: string[] }>(sa, 'gcall:add', { roomId: st.data!.roomId, userIds: [e.id] })).data?.rung?.length ?? 0, 0);
    } finally { for (const x of [sa, sb, sd, se]) x.close(); }
  });

  /** the person moved by Add participant: /calls/current also carries what call:to-group said (G3: it may be lost) */
  function movedIn(g: { roomId: string; state: string; toGroup?: { callId: string; room: { roomId: string } } }, roomId: string) {
    assert.deepEqual([g.roomId, g.state, g.toGroup?.callId, g.toGroup?.room.roomId], [roomId, 'joined', roomId, roomId]);
  }
  /** a talks to b, c calls a: a holds b and answers c */
  async function heldAndActive(sa: Socket, sb: Socket, sc: Socket, a: TestUser, b: TestUser) {
    const held = await connected(sa, sb, b);
    const inc = waitFor(sa, 'call:incoming', (p) => p.waiting === true);
    const inv = await emitAck<{ callId: string }>(sc, 'call:invite', { toUserId: a.id, media: 'voice' });
    assert.ok(inv.ok, JSON.stringify(inv.error));
    await inc;
    assert.ok((await emitAck(sa, 'call:hold', { callId: held, held: true })).ok);
    assert.ok((await emitAck(sa, 'call:accept', { callId: inv.data!.callId })).ok);
    return { held, active: inv.data!.callId };
  }
  async function addD(sa: Socket, sc: Socket, sd: Socket, active: string, d: TestUser) {
    const moved = waitFor(sc, 'call:to-group');
    const ring = waitFor(sd, 'gcall:incoming');
    const add = await emitAck<{ room: { roomId: string } }>(sa, 'call:add-people', { callId: active, userIds: [d.id] });
    assert.ok(add.ok, JSON.stringify(add.error));
    await Promise.all([moved, ring]);
    return add.data!.room.roomId;
  }
  /** a and c in the room, d ringing; a's call with b still held by a */
  async function expectMoved(a: TestUser, b: TestUser, c: TestUser, d: TestUser, held: string, roomId: string) {
    const [ca, cb, cc, cd] = await Promise.all([current(a), current(b), current(c), current(d)]);
    assert.equal(ca.direct.callId, held);
    assert.equal(ca.direct.heldByMe, true);
    assert.equal(ca.calls, undefined);
    assert.deepEqual(ca.group, { roomId, state: 'joined' });
    assert.equal(cb.direct.callId, held);
    assert.equal(cb.direct.heldByPeer, true);
    assert.equal(cb.group, null);
    assert.equal(cc.direct, null);
    movedIn(cc.group, roomId);
    assert.equal(cd.direct, null);
    assert.deepEqual([cd.group.roomId, cd.group.state, cd.group.incoming?.roomId], [roomId, 'ringing', roomId]); // + the ring payload again
  }

  test('add participant with a call on hold: only the live call moves, the held one stays held; swap both ways', async () => {
    const [a, b, c, d, e] = await Promise.all([signup(s), signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd, se] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d), connect(s, e)]);
    try {
      const { held, active } = await heldAndActive(sa, sb, sc, a, b);
      const noEndB = expectNo(sb, 'call:ended');
      const roomId = await addD(sa, sc, sd, active, d);
      await noEndB;
      await expectMoved(a, b, c, d, held, roomId);
      assert.ok((await emitAck(sd, 'gcall:accept', { roomId })).ok);

      // both places used: a is busy for others; the held call can't become a group call
      assert.equal((await emitAck(se, 'call:invite', { toUserId: a.id, media: 'voice' })).error?.code, 'busy');
      assert.equal((await emitAck(sb, 'call:add-people', { callId: held, userIds: [e.id] })).error?.code, 'on_hold');

      // swap to b: the room goes on hold for a
      const roomHeld = waitFor(sc, 'gcall:hold', (p) => p.userId === a.id && p.held);
      const resumedB = waitFor(sb, 'call:hold', (p) => p.callId === held && !p.held);
      assert.deepEqual((await emitAck(sa, 'call:hold', { callId: held, held: false })).data, { held: false, swapped: null });
      await Promise.all([roomHeld, resumedB]);
      assert.equal((await current(a)).direct.heldByMe, false);

      // and back: the call with b goes on hold again
      const heldB = waitFor(sb, 'call:hold', (p) => p.callId === held && p.held);
      assert.deepEqual((await emitAck(sa, 'gcall:hold', { roomId, held: false })).data, { held: false, swapped: held });
      await heldB;
      assert.equal((await current(a)).direct.heldByMe, true);

      // everyone else leaves: the room ends, the call with b goes on (a's phone swaps back to it)
      const noEnd = expectNo(sb, 'call:ended');
      assert.ok((await emitAck(sc, 'gcall:leave', { roomId })).ok);
      assert.ok((await emitAck(sd, 'gcall:leave', { roomId })).ok);
      await noEnd;
      assert.equal((await current(a)).group, null);
      assert.ok((await emitAck(sa, 'call:hold', { callId: held, held: false })).ok);
      assert.equal((await current(b)).direct.heldByPeer, false);
    } finally { for (const x of [sa, sb, sc, sd, se]) x.close(); }
  });

  test('the room fails to open after the move: the moved call ends for a and c, b stays held and can be resumed', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    const gm = s.ctx.groupCalls as unknown as GroupCallManager;
    try {
      const { held, active } = await heldAndActive(sa, sb, sc, a, b);
      gm.faultForTest = () => { throw new Error('room open failed (test)'); };
      const endA = waitFor(sa, 'call:ended', (p) => p.callId === active);
      const endC = waitFor(sc, 'call:ended', (p) => p.callId === active);
      const noEndB = expectNo(sb, 'call:ended');
      const noMove = expectNo(sc, 'call:to-group');
      // d was already rung when the room failed: the ring stops
      const dStops = waitFor(sd, 'gcall:ended', (p) => p.roomId === active);
      const add = await emitAck(sa, 'call:add-people', { callId: active, userIds: [d.id] });
      assert.equal(add.ok, false);
      gm.faultForTest = undefined;
      await Promise.all([endA, endC, noEndB, noMove, dStops]);

      // the call log row is closed, everyone in it has left
      const [row] = await s.ctx.db.select().from(calls).where(eq(calls.id, active));
      assert.equal(row.state, 'ended');
      assert.ok(row.endedAt);
      const parts = await s.ctx.db.select().from(callParticipants).where(eq(callParticipants.callId, active));
      assert.ok(parts.every((p) => p.leftAt), 'every participant left');

      // no room left; b's call is still live and held by a
      const [ca, cb, cc, cd] = await Promise.all([current(a), current(b), current(c), current(d)]);
      assert.equal(ca.group, null);
      assert.equal(ca.direct.callId, held);
      assert.equal(ca.direct.heldByMe, true);
      assert.equal(cb.group, null);
      assert.equal(cb.direct.callId, held);
      assert.equal(cb.direct.heldByPeer, true);
      assert.equal(cc.group, null);
      assert.equal(cc.direct, null);
      assert.equal(cd.group, null);
      assert.equal(cd.direct, null);

      // a resumes b
      const resumed = waitFor(sb, 'call:hold', (p) => p.callId === held && !p.held);
      assert.ok((await emitAck(sa, 'call:hold', { callId: held, held: false })).ok);
      await resumed;
      assert.equal((await current(a)).direct.heldByMe, false);
      assert.equal((await current(b)).direct.heldByPeer, false);
    } finally {
      gm.faultForTest = undefined;
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });

  test('the held person hangs up after the move: the room is untouched', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const { held, active } = await heldAndActive(sa, sb, sc, a, b);
      const roomId = await addD(sa, sc, sd, active, d);
      const ended = waitFor(sa, 'call:ended', (p) => p.callId === held);
      const noEnd = expectNo(sc, 'gcall:ended');
      assert.ok((await emitAck(sb, 'call:end', { callId: held })).ok);
      await Promise.all([ended, noEnd]);
      const [ca, cb, cc, cd] = await Promise.all([current(a), current(b), current(c), current(d)]);
      assert.equal(ca.direct, null);
      assert.deepEqual(ca.group, { roomId, state: 'joined' });
      assert.equal(cb.direct, null);
      movedIn(cc.group, roomId);
      assert.deepEqual([cd.group.roomId, cd.group.state, cd.group.incoming?.roomId], [roomId, 'ringing', roomId]); // + the ring payload again
    } finally { for (const x of [sa, sb, sc, sd]) x.close(); }
  });

  test('the held person hangs up during the move: the room still opens', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const { held, active } = await heldAndActive(sa, sb, sc, a, b);
      const [add, end] = await Promise.all([
        emitAck<{ room: { roomId: string } }>(sa, 'call:add-people', { callId: active, userIds: [d.id] }),
        emitAck(sb, 'call:end', { callId: held }),
      ]);
      assert.ok(add.ok, JSON.stringify(add.error));
      assert.ok(end.ok);
      const roomId = add.data!.room.roomId;
      const [ca, cb, cc, cd] = await Promise.all([current(a), current(b), current(c), current(d)]);
      assert.equal(ca.direct, null);
      assert.deepEqual(ca.group, { roomId, state: 'joined' });
      assert.equal(cb.direct, null);
      movedIn(cc.group, roomId);
      assert.deepEqual([cd.group.roomId, cd.group.state, cd.group.incoming?.roomId], [roomId, 'ringing', roomId]); // + the ring payload again
    } finally { for (const x of [sa, sb, sc, sd]) x.close(); }
  });

  test('the person added declines: a and c stay in the room, b stays held; c leaving ends it, b is kept', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const { held, active } = await heldAndActive(sa, sb, sc, a, b);
      const roomId = await addD(sa, sc, sd, active, d);
      assert.ok((await emitAck(sd, 'gcall:decline', { roomId })).ok);
      await sleep(100);
      const [ca, cb, cc, cd] = await Promise.all([current(a), current(b), current(c), current(d)]);
      assert.deepEqual(ca.group, { roomId, state: 'joined' });
      assert.equal(ca.direct.heldByMe, true);
      assert.equal(cb.direct.heldByPeer, true);
      movedIn(cc.group, roomId);
      assert.equal(cd.group, null);
      const noEnd = expectNo(sb, 'call:ended');
      const roomEnded = waitFor(sa, 'gcall:ended', (p) => p.roomId === roomId);
      assert.ok((await emitAck(sc, 'gcall:leave', { roomId })).ok);
      await Promise.all([noEnd, roomEnded]);
      const after = await current(a);
      assert.equal(after.group, null);
      assert.equal(after.direct.callId, held);
      assert.equal((await current(b)).direct.callId, held);
    } finally { for (const x of [sa, sb, sc, sd]) x.close(); }
  });

  test('a reconnects right after the move: the room and the held call are both kept', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    let sa2: Socket | undefined;
    try {
      const { held, active } = await heldAndActive(sa, sb, sc, a, b);
      const roomId = await addD(sa, sc, sd, active, d);
      sa.close();
      await sleep(300);
      sa2 = await connect(s, a);
      await sleep(200);
      await expectMoved(a, b, c, d, held, roomId);
    } finally { for (const x of [sa, sb, sc, sd, sa2]) x?.close(); }
  });

  test('c has a call on hold too: both held calls stay held, the room opens', async () => {
    const [a, b, c, d, e] = await Promise.all([signup(s), signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd, se] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d), connect(s, e)]);
    try {
      const { held: heldA, active } = await heldAndActive(sa, sb, sc, a, b);
      // e calls c: c holds a, answers e, then swaps back to a (e is held)
      const inc = waitFor(sc, 'call:incoming', (p) => p.waiting === true);
      const inv = await emitAck<{ callId: string }>(se, 'call:invite', { toUserId: c.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv.error));
      await inc;
      const heldC = inv.data!.callId;
      assert.ok((await emitAck(sc, 'call:hold', { callId: active, held: true })).ok);
      assert.ok((await emitAck(sc, 'call:accept', { callId: heldC })).ok);
      assert.deepEqual((await emitAck(sc, 'call:hold', { callId: active, held: false })).data, { held: false, swapped: heldC });
      const roomId = await addD(sa, sc, sd, active, d);
      const [ca, cc, ce] = await Promise.all([current(a), current(c), current(e)]);
      assert.equal(ca.direct.callId, heldA);
      assert.equal(ca.direct.heldByMe, true);
      assert.deepEqual(ca.group, { roomId, state: 'joined' });
      assert.equal(cc.direct.callId, heldC);
      assert.equal(cc.direct.heldByMe, true);
      movedIn(cc.group, roomId);
      assert.equal(ce.direct.heldByPeer, true);
      // c swaps to e: only c's place in the room goes on hold
      const roomHeld = waitFor(sa, 'gcall:hold', (p) => p.userId === c.id && p.held);
      assert.ok((await emitAck(sc, 'call:hold', { callId: heldC, held: false })).ok);
      assert.deepEqual((await roomHeld).onHold, [c.id]);
    } finally { for (const x of [sa, sb, sc, sd, se]) x.close(); }
  });

  test('a Resume missed while offline is sent again on reconnect, and /calls/current has it', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    let sa2: Socket | undefined;
    try {
      const callId = await connected(sa, sb, b);
      const held = waitFor(sa, 'call:hold', (p) => p.held === true);
      assert.ok((await emitAck(sb, 'call:hold', { callId, held: true })).ok);
      await held;
      assert.ok((await emitAck(sb, 'call:media-state', { callId, video: false, lowData: true })).ok);
      sa.close();
      await sleep(300);
      assert.ok((await emitAck(sb, 'call:hold', { callId, held: false })).ok);
      sa2 = ioClient(s.url, { auth: { token: a.accessToken }, transports: ['websocket'], reconnection: false, forceNew: true, autoConnect: false });
      const resumed = waitFor(sa2, 'call:hold', (p) => p.callId === callId);
      const media = waitFor(sa2, 'call:media-state', (p) => p.callId === callId);
      sa2.connect();
      assert.deepEqual(await resumed, { callId, from: b.id, held: false });
      assert.equal((await media).lowData, true);
      const now = await current(a);
      assert.equal(now.direct.callId, callId);
      assert.equal(now.direct.heldByPeer, false);
      assert.equal(now.direct.heldByMe, false);
      assert.equal(now.direct.peerVideo, false);
      assert.equal(now.direct.sharing, null);
      // a screen shared while a phone was away is in what it asks for when it's back
      assert.ok((await emitAck(sb, 'call:media-state', { callId, video: true, lowData: false })).ok);
      assert.ok((await emitAck(sb, 'call:screen-share-start', { callId })).ok);
      assert.deepEqual([(await current(a)).direct.sharing, (await current(b)).direct.sharing], ['peer', 'me']);
    } finally { sa.close(); sb.close(); sa2?.close(); }
  });

  test('add participant carries each person’s own camera, not the call’s media', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const callId = await connected(sa, sb, b, 'voice');
      // a switches to video; b says "Not now" (sends nothing)
      assert.equal((await emitAck<{ media: string }>(sa, 'call:media-state', { callId, video: true, lowData: false })).data?.media, 'video');
      const moved = waitFor(sb, 'call:to-group');
      const add = await emitAck<{ room: { media: string; video: Record<string, boolean> } }>(sa, 'call:add-people', { callId, userIds: [c.id] });
      assert.ok(add.ok, JSON.stringify(add.error));
      assert.equal(add.data!.room.media, 'video');
      assert.deepEqual(add.data!.room.video, { [a.id]: true, [b.id]: false });
      assert.equal((await moved).room.video[b.id], false);
    } finally { sa.close(); sb.close(); sc.close(); }
  });

  test('someone knocking on a link isn’t counted twice when the app asks again', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const link = (await s.api.post('/api/v1/calls/links').set(auth(a)).send({ media: 'voice', requireApproval: true })).body;
      assert.ok((await emitAck(sa, 'gcall:link-join', { code: link.code })).ok);
      for (const x of [sb, sc, sd]) assert.equal((await emitAck<{ waiting: boolean }>(x, 'gcall:link-join', { code: link.code })).data?.waiting, true);
      // the room is at the limit with d knocking; d asking again is still a knock, not "call full"
      const again = await emitAck<{ waiting: boolean; knocking: string[] }>(sd, 'gcall:link-join', { code: link.code });
      assert.ok(again.ok, JSON.stringify(again.error));
      assert.equal(again.data!.waiting, true);
      assert.equal(again.data!.knocking.filter((id) => id === d.id).length, 1);
    } finally { for (const x of [sa, sb, sc, sd]) x.close(); }
  });
});
