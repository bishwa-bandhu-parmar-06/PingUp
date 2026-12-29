import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { auth, connect, emitAck, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const T = { timeout: 60_000 };
const group = async (owner: TestUser, others: TestUser[]) =>
  (await s.api.post('/api/v1/groups').set(auth(owner)).send({ title: 'Plans', memberIds: others.map((o) => o.id) })).body.chat.id as string;

describe('joining a group chat\'s running call from the chat', T, () => {
  test('members see it and join while there is room; outsiders and a full call are refused', async () => {
    const [a, b, c, d, e, out] = await Promise.all(Array.from({ length: 6 }, () => signup(s)));
    const chatId = await group(a, [b, c, d, e]);
    const [sa, sb, sc, sd, se, so] = await Promise.all([a, b, c, d, e, out].map((u) => connect(s, u)));
    try {
      // nothing running yet
      assert.equal((await emitAck<{ roomId: string | null }>(sd, 'gcall:chat-call', { chatId })).data!.roomId, null);
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { chatId, userIds: [b.id], media: 'voice' });
      assert.ok(st.ok, JSON.stringify(st.error));
      const roomId = st.data!.roomId;
      const live = waitFor(sd, 'gcall:chat-live', (p) => p.roomId === roomId && p.joined.length === 2);
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId })).ok);
      assert.deepEqual((await live).joined.sort(), [a.id, b.id].sort());

      const now = await emitAck<{ roomId: string; joined: string[]; max: number }>(sd, 'gcall:chat-call', { chatId });
      assert.equal(now.data!.roomId, roomId);
      assert.equal(now.data!.max, 4);
      // outsiders can't see or join it
      assert.equal((await emitAck(so, 'gcall:chat-call', { chatId })).error?.code, 'not_a_participant');
      assert.equal((await emitAck(so, 'gcall:join-chat', { roomId })).error?.code, 'not_a_participant');

      // d joins from the chat: in the call, with offers to send to a and b
      const told = waitFor(sa, 'gcall:joined', (p) => p.userId === d.id);
      const j = await emitAck<{ joined: string[]; peers: string[] }>(sd, 'gcall:join-chat', { roomId });
      assert.ok(j.ok, JSON.stringify(j.error));
      assert.deepEqual(j.data!.peers.sort(), [a.id, b.id].sort());
      await told;
      assert.equal((await emitAck(sd, 'gcall:join-chat', { roomId })).error?.code, 'already_in_call');

      // the fourth fits, the fifth doesn't
      assert.ok((await emitAck(se, 'gcall:join-chat', { roomId })).ok);
      assert.equal((await emitAck(sc, 'gcall:join-chat', { roomId })).error?.code, 'call_full');

      // everyone leaves: the chat's bar goes away
      const gone = waitFor(sc, 'gcall:chat-live', (p) => p.roomId === null && p.endedRoomId === roomId);
      for (const x of [sb, sd, se]) await emitAck(x, 'gcall:leave', { roomId });
      await gone;
      assert.equal((await emitAck<{ roomId: string | null }>(sc, 'gcall:chat-call', { chatId })).data!.roomId, null);
    } finally {
      for (const x of [sa, sb, sc, sd, se, so]) x.close();
    }
  });
});
