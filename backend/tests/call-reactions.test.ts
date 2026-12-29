/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { BurstLimit } from '../src/utils/burstLimit.js';
import { connect, emitAck, expectNo, signup, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const T = { timeout: 60_000 };

describe('in-call reactions and raised hands', T, () => {
  test('BurstLimit: 5 per window, frees up after it', () => {
    const l = new BurstLimit(5, 3_000);
    for (let i = 0; i < 5; i++) assert.equal(l.take('u', 1000 + i), true);
    assert.equal(l.take('u', 1010), false);
    assert.equal(l.take('other', 1010), true);
    assert.equal(l.take('u', 4001), true);
  });

  test('group call: hands in order, reactions to the others, validated and rate-limited', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const st = await emitAck<{ roomId: string; hands: string[] }>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'voice' });
      assert.ok(st.ok, JSON.stringify(st.error));
      const roomId = st.data!.roomId;
      assert.deepEqual(st.data!.hands, []);
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId })).ok);
      assert.ok((await emitAck(sc, 'gcall:accept', { roomId })).ok);

      // outsiders can't react or raise a hand
      assert.equal((await emitAck(sd, 'gcall:react', { roomId, emoji: '👍' })).error?.code, 'not_in_call');
      assert.equal((await emitAck(sd, 'gcall:hand', { roomId, raised: true })).error?.code, 'not_in_call');
      // only the fixed emoji set
      assert.equal((await emitAck(sb, 'gcall:react', { roomId, emoji: 'hello' })).ok, false);

      const handA = waitFor(sa, 'gcall:hand', (p) => p.userId === c.id);
      assert.deepEqual((await emitAck<{ hands: string[] }>(sc, 'gcall:hand', { roomId, raised: true })).data!.hands, [c.id]);
      assert.deepEqual((await handA).hands, [c.id]);
      const handB = waitFor(sb, 'gcall:hand', (p) => p.userId === a.id);
      await emitAck(sa, 'gcall:hand', { roomId, raised: true });
      assert.deepEqual((await handB).hands, [c.id, a.id]);
      // raising again is a no-op; lowering keeps the others in order
      assert.deepEqual((await emitAck<{ hands: string[] }>(sa, 'gcall:hand', { roomId, raised: true })).data!.hands, [c.id, a.id]);

      const reactB = waitFor(sb, 'gcall:react');
      const reactC = waitFor(sc, 'gcall:react');
      const noEcho = expectNo(sa, 'gcall:react');
      assert.ok((await emitAck(sa, 'gcall:react', { roomId, emoji: '🎉' })).ok);
      assert.deepEqual([(await reactB).emoji, (await reactB).userId], ['🎉', a.id]);
      assert.equal((await reactC).emoji, '🎉');
      await noEcho;

      // a already used 2 of 5 (one hand raise + one reaction): 3 more pass, then refused
      for (let i = 0; i < 3; i++) assert.ok((await emitAck(sa, 'gcall:react', { roomId, emoji: '👍' })).ok);
      assert.equal((await emitAck(sa, 'gcall:react', { roomId, emoji: '👍' })).error?.code, 'rate_limited');

      // leaving lowers the hand
      const after = waitFor(sb, 'gcall:state', (p) => !p.joined.includes(c.id));
      await emitAck(sc, 'gcall:leave', { roomId });
      assert.deepEqual((await after).hands, [a.id]);
    } finally {
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });

  test('group call: anyone in it can ask another person to mute; outsiders and self are refused', async () => {
    const [a, b, c, d] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'voice' });
      const roomId = st.data!.roomId;
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId })).ok);
      const muted = waitFor(sb, 'gcall:muted-by');
      const notC = expectNo(sc, 'gcall:muted-by');
      assert.ok((await emitAck(sa, 'gcall:mute-peer', { roomId, userId: b.id })).ok);
      assert.deepEqual(await muted, { roomId, by: a.id });
      await notC;
      // c is still ringing, d was never in it, and nobody mutes themselves this way
      assert.equal((await emitAck(sa, 'gcall:mute-peer', { roomId, userId: c.id })).error?.code, 'not_in_call');
      assert.equal((await emitAck(sd, 'gcall:mute-peer', { roomId, userId: b.id })).error?.code, 'not_in_call');
      assert.equal((await emitAck(sa, 'gcall:mute-peer', { roomId, userId: a.id })).error?.code, 'not_in_call');
    } finally {
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });

  test('1-to-1 call: reactions reach the other person only once connected', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    try {
      const inc = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      await inc;
      const callId = inv.data!.callId;
      assert.equal((await emitAck(sa, 'call:react', { callId, emoji: '👍' })).error?.code, 'call_not_connected');
      const accepted = waitFor(sa, 'call:accepted');
      await emitAck(sb, 'call:accept', { callId });
      await accepted;
      const got = waitFor(sa, 'call:react');
      assert.ok((await emitAck(sb, 'call:react', { callId, emoji: '❤️' })).ok);
      const p = await got;
      assert.deepEqual([p.emoji, p.from, p.callId], ['❤️', b.id, callId]);
      assert.equal((await emitAck(sb, 'call:react', { callId, emoji: '💩' })).ok, false);
      await emitAck(sa, 'call:end', { callId });
    } finally {
      sa.close();
      sb.close();
    }
  });
});
