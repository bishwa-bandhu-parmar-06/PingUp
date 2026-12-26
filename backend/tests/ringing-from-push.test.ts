/** "Ringing" from a phone that rang from the push (PingUp closed or locked): the caller stops seeing "Calling…". */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { connect, emitAck, pair, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => {
  s = await startTestServer();
});
after(async () => s.close());

const callPush = (userId: string, callId: string) =>
  s.push.sent.find((x) => x.userId === userId && x.payload.data?.type === 'call' && x.payload.data?.callId === callId);

describe('ringing-from-push', () => {
  test('valid token → caller gets call:ringing; repeats are fine; bad tokens are refused', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv));
      const callId = inv.data!.callId;
      await sleep(80);
      const dt = callPush(b.id, callId)?.payload.data?.dt;
      assert.ok(dt, 'call push with its token');

      const rang = waitFor(sa, 'call:ringing', (x: { callId: string }) => x.callId === callId);
      const ok = await s.api.post(`/api/v1/calls/${callId}/ringing-from-push`).send({ token: dt });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.ringing, true);
      await rang;

      const again = await s.api.post(`/api/v1/calls/${callId}/ringing-from-push`).send({ token: dt });
      assert.equal(again.status, 200);
      assert.equal(again.body.ringing, true);

      assert.equal((await s.api.post(`/api/v1/calls/${callId}/ringing-from-push`).send({ token: 'nope.nope' })).status, 403);
      assert.equal((await s.api.post(`/api/v1/calls/${callId}/ringing-from-push`).send({})).status, 403);
      // another call's token can't reach this one
      assert.equal((await s.api.post(`/api/v1/calls/00000000-0000-4000-8000-000000000000/ringing-from-push`).send({ token: dt })).status, 403);
      // the call still rings normally afterwards
      const declined = await s.api.post(`/api/v1/calls/${callId}/decline-from-push`).send({ token: dt });
      assert.equal(declined.body.declined, true);
    } finally {
      sa.disconnect();
    }
  });

  test('a call that is already over → harmless, nothing sent to the caller', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    try {
      s.push.sent.length = 0;
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'video' });
      const callId = inv.data!.callId;
      await sleep(80);
      const dt = callPush(b.id, callId)!.payload.data!.dt;
      await emitAck(sa, 'call:end', { callId });
      let heard = false;
      sa.on('call:ringing', () => { heard = true; });
      const late = await s.api.post(`/api/v1/calls/${callId}/ringing-from-push`).send({ token: dt });
      assert.equal(late.status, 200);
      assert.equal(late.body.ringing, false);
      await sleep(80);
      assert.equal(heard, false);
    } finally {
      sa.disconnect();
    }
  });
});
