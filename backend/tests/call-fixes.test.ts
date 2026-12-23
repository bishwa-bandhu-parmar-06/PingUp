/// <reference types="node" />
/** Call fixes: network drops in group calls, everyone busy, host change, late push rings, own call log. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { auth, connect, emitAck, signup, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ CALL_RECONNECT_GRACE_SECONDS: '2', CALL_RING_TIMEOUT_SECONDS: '20' }); });
after(async () => { await s.close(); });
const T = { timeout: 120_000 };
type Room = { roomId: string; hostId: string; joined: string[]; peers: string[]; knocking: string[] };

describe('call fixes', T, () => {
  test('group call: a dropped connection keeps its place, the phone rejoins, and without that it leaves', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    let again: Awaited<ReturnType<typeof connect>> | undefined;
    let third: typeof again;
    try {
      const left: string[] = [];
      sa.on('gcall:left', (p: { userId: string }) => left.push(p.userId));
      const st = await emitAck<Room>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'voice' });
      const roomId = st.data!.roomId;
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId })).ok);
      assert.ok((await emitAck(sc, 'gcall:accept', { roomId })).ok);

      sb.close();
      await sleep(400);
      again = await connect(s, b);
      const back = await emitAck<Room>(again, 'gcall:rejoin', { roomId });
      assert.ok(back.ok, JSON.stringify(back.error));
      assert.deepEqual(back.data!.peers.sort(), [a.id, c.id].sort());
      await sleep(2500);
      assert.deepEqual(left, [], 'nobody was told b left');

      // reconnecting without rejoining (the app was restarted) gives the place up
      const gone = waitFor(sa, 'gcall:left', (p) => p.userId === b.id);
      again.close();
      await sleep(300);
      third = await connect(s, b);
      await gone;
      assert.equal((await emitAck(third, 'gcall:rejoin', { roomId })).error?.code, 'not_in_call');
      assert.equal((await emitAck(third, 'gcall:rejoin', { roomId: '00000000-0000-4000-8000-000000000000' })).error?.code, 'call_not_found');
    } finally {
      for (const x of [sa, sb, sc, again, third]) x?.close();
    }
  });

  test('group call: everyone busy is refused and does not leave the caller stuck', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      assert.ok((await emitAck(sb, 'call:invite', { toUserId: c.id, media: 'voice' })).ok);
      const r = await emitAck(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      assert.equal(r.error?.code, 'busy');
      const [d] = await Promise.all([signup(s)]);
      assert.ok((await emitAck(sa, 'call:invite', { toUserId: d.id, media: 'voice' })).ok, 'a is free to call again');
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });

  test('group call: when the host leaves, the others hear who the new host is', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const st = await emitAck<Room>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'voice' });
      const roomId = st.data!.roomId;
      await emitAck(sb, 'gcall:accept', { roomId });
      await emitAck(sc, 'gcall:accept', { roomId });
      const told = waitFor(sc, 'gcall:state', (p) => !p.joined.includes(a.id));
      await emitAck(sa, 'gcall:leave', { roomId });
      assert.equal((await told).hostId, b.id);
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });

  test('a phone whose connection drops while ringing is rung by push (1-to-1 and group)', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const inc = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await inc;
      const pushed = (id: string, type: string) => s.push.sent.find((x) => x.userId === id && x.payload.data?.type === type);
      assert.equal(pushed(b.id, 'call'), undefined);
      sb.close();
      await sleep(500);
      const p = pushed(b.id, 'call');
      assert.equal(p?.payload.data?.callId, inv.data!.callId);
      assert.ok(p!.payload.ttlSeconds! > 0 && p!.payload.ttlSeconds! <= 20);
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });

      const st = await emitAck<Room>(sa, 'gcall:start', { userIds: [c.id], media: 'video' });
      sc.close();
      await sleep(500);
      assert.equal(pushed(c.id, 'group_call')?.payload.data?.roomId, st.data!.roomId);
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });

  test('two people calling the same person at once: only one call rings', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      let rings = 0;
      sc.on('call:incoming', () => { rings += 1; });
      const r = await Promise.all([sa, sb].map((x) => emitAck(x, 'call:invite', { toUserId: c.id, media: 'voice' })));
      assert.deepEqual(r.map((x) => x.ok).sort(), [false, true]);
      assert.equal(r.find((x) => !x.ok)!.error?.code, 'busy');
      await sleep(200);
      assert.equal(rings, 1);
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });

  test('deleting or clearing my call log leaves the other person\u2019s log whole', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    const log = async (u: typeof a) => (await s.api.get('/api/v1/calls').set(auth(u))).body.calls as { id: string; peer: { id: string } | null }[];
    try {
      const ids: string[] = [];
      for (let i = 0; i < 2; i++) {
        const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
        ids.push(inv.data!.callId);
        await emitAck(sa, 'call:end', { callId: inv.data!.callId });
      }
      assert.ok((await emitAck(sa, 'call:log-delete', { callIds: [ids[0]] })).ok);
      assert.deepEqual((await log(a)).map((x) => x.id), [ids[1]]);
      assert.equal((await s.api.delete('/api/v1/calls').set(auth(a))).status, 204);
      assert.deepEqual(await log(a), []);
      const theirs = await log(b);
      assert.equal(theirs.length, 2);
      assert.ok(theirs.every((x) => x.peer?.id === a.id), 'the caller is still named');
    } finally {
      sa.close();
      sb.close();
    }
  });
});
