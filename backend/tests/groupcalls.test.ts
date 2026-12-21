/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { auth, connect, emitAck, signup, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ CALL_RING_TIMEOUT_SECONDS: '5' }); });
after(async () => { await s.close(); });
const api = () => s.api;
const T = { timeout: 30_000 };

describe('group calls, call links, scheduled calls', T, () => {
  test('mesh group call: start → ring → accept → pairwise signalling → add → leave → log', async () => {
    const [a, b, c, d, e] = await Promise.all([signup(s), signup(s), signup(s), signup(s), signup(s)]);
    const [sa, sb, sc, sd] = await Promise.all([connect(s, a), connect(s, b), connect(s, c), connect(s, d)]);
    try {
      // more than 4 people → refused
      const big = await emitAck(sa, 'gcall:start', { userIds: [b.id, c.id, d.id, e.id], media: 'voice' });
      assert.equal(big.ok, false);
      assert.equal(big.error?.code, 'too_many_participants');

      const incB = waitFor(sb, 'gcall:incoming');
      const incC = waitFor(sc, 'gcall:incoming');
      const st = await emitAck<{ roomId: string; ringing: string[] }>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'video' });
      assert.ok(st.ok, JSON.stringify(st.error));
      const roomId = st.data!.roomId;
      assert.deepEqual(st.data!.ringing.sort(), [b.id, c.id].sort());
      assert.equal((await incB).from.id, a.id);
      await incC;

      // a 1-to-1 call to someone in a group call is "busy"
      const busy = await emitAck(sd, 'call:invite', { toUserId: a.id, media: 'voice' });
      assert.equal(busy.error?.code, 'busy');

      const joinedA = waitFor(sa, 'gcall:joined', (p) => p.userId === b.id);
      const accB = await emitAck<{ peers: string[] }>(sb, 'gcall:accept', { roomId });
      assert.ok(accB.ok, JSON.stringify(accB.error));
      assert.deepEqual(accB.data!.peers, [a.id]);
      await joinedA;

      // offers go only to the named person in the same room
      const offer = waitFor(sa, 'gcall:signal', (p) => p.kind === 'offer');
      assert.ok((await emitAck(sb, 'gcall:signal', { roomId, to: a.id, kind: 'offer', sdp: { type: 'offer', sdp: 'v=0 x' } })).ok);
      assert.equal((await offer).from, b.id);
      // c is still ringing (not joined) → can't be signalled
      assert.equal((await emitAck(sb, 'gcall:signal', { roomId, to: c.id, kind: 'offer', sdp: { type: 'offer', sdp: 'v=0' } })).ok, false);

      await emitAck(sc, 'gcall:decline', { roomId });
      // add d while in the call
      const incD = waitFor(sd, 'gcall:incoming');
      assert.ok((await emitAck(sb, 'gcall:add', { roomId, userIds: [d.id] })).ok);
      await incD;
      const accD = await emitAck<{ peers: string[] }>(sd, 'gcall:accept', { roomId });
      assert.deepEqual(accD.data!.peers.sort(), [a.id, b.id].sort());

      const media = waitFor(sb, 'gcall:media');
      await emitAck(sa, 'gcall:media', { roomId, muted: true, video: false });
      assert.equal((await media).muted, true);

      await emitAck(sb, 'gcall:leave', { roomId });
      const ended = waitFor(sa, 'gcall:ended');
      await emitAck(sd, 'gcall:leave', { roomId });
      await ended; // only a left → call over

      const log = (await api().get('/api/v1/calls').set(auth(a))).body.calls;
      const g = log.find((x: any) => x.isGroup);
      assert.ok(g);
      assert.equal(g.participants.length, 3); // b, c (declined), d
    } finally {
      for (const x of [sa, sb, sc, sd]) x.close();
    }
  });

  test('call link: create, join, approval knock → admit, revoke', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const [sa, sb, sc] = await Promise.all([connect(s, a), connect(s, b), connect(s, c)]);
    try {
      const link = (await api().post('/api/v1/calls/links').set(auth(a)).send({ media: 'voice', requireApproval: true })).body;
      assert.match(link.code, /^[A-Za-z0-9]{10}$/);

      // approval on: nobody but the host can open it first
      const early = await emitAck(sb, 'gcall:link-join', { code: link.code });
      assert.equal(early.error?.code, 'host_not_here');

      const host = await emitAck<{ roomId: string; waiting: boolean }>(sa, 'gcall:link-join', { code: link.code });
      assert.ok(host.ok, JSON.stringify(host.error));
      assert.equal(host.data!.waiting, false);

      const preview = await emitAck<{ active: boolean; inCall: unknown[] }>(sb, 'gcall:link-preview', { code: link.code });
      assert.equal(preview.data!.active, true);

      const knock = waitFor(sa, 'gcall:knock');
      const wait = await emitAck<{ waiting: boolean; roomId: string }>(sb, 'gcall:link-join', { code: link.code });
      assert.equal(wait.data!.waiting, true);
      assert.equal((await knock).user.id, b.id);
      const admitted = waitFor(sb, 'gcall:admitted');
      assert.ok((await emitAck(sa, 'gcall:admit', { roomId: host.data!.roomId, userId: b.id, allow: true })).ok);
      assert.deepEqual((await admitted).peers, [a.id]);

      // the guest can't admit others
      const knock2 = waitFor(sa, 'gcall:knock');
      await emitAck(sc, 'gcall:link-join', { code: link.code });
      await knock2;
      assert.equal((await emitAck(sb, 'gcall:admit', { roomId: host.data!.roomId, userId: c.id, allow: true })).ok, false);
      const refused = waitFor(sc, 'gcall:ended', (p) => p.reason === 'not_admitted');
      await emitAck(sa, 'gcall:admit', { roomId: host.data!.roomId, userId: c.id, allow: false });
      await refused;

      // only the creator can revoke
      assert.equal((await api().patch(`/api/v1/calls/links/${link.code}`).set(auth(b)).send({ revoke: true })).status, 403);
      assert.equal((await api().patch(`/api/v1/calls/links/${link.code}`).set(auth(a)).send({ revoke: true })).status, 200);
      assert.equal((await emitAck(sc, 'gcall:link-preview', { code: link.code })).ok, false);
    } finally {
      for (const x of [sa, sb, sc]) x.close();
    }
  });

  test('scheduled call events: create, list, RSVP, edit, cancel', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const sb = await connect(s, b);
    try {
      const start = new Date(Date.now() + 3600_000);
      const end = new Date(start.getTime() + 30 * 60_000);
      const body = { title: 'Weekly sync', description: 'Plans', startsAt: start.toISOString(), endsAt: end.toISOString(), media: 'video', requireApproval: true, reminderMinutes: 15, guestIds: [b.id] };

      // end before start → refused
      assert.equal((await api().post('/api/v1/calls/events').set(auth(a)).send({ ...body, endsAt: start.toISOString() })).status, 400);

      const invited = waitFor(sb, 'call-event:changed', (p) => p.kind === 'invited');
      const res = await api().post('/api/v1/calls/events').set(auth(a)).send(body);
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const ev = res.body;
      assert.equal(ev.isHost, true);
      assert.equal(ev.requireApproval, true);
      assert.match(ev.linkCode, /^[A-Za-z0-9]{10}$/);
      await invited;

      const listB = (await api().get('/api/v1/calls/events').set(auth(b))).body.events;
      assert.equal(listB.length, 1);
      assert.equal(listB[0].isHost, false);
      assert.equal(listB[0].going, null);
      // someone not invited can't read it
      assert.equal((await api().get(`/api/v1/calls/events/${ev.id}`).set(auth(c))).status, 404);

      const r = await api().put(`/api/v1/calls/events/${ev.id}/rsvp`).set(auth(b)).send({ going: true });
      assert.equal(r.body.going, true);

      // guests can't edit; the host can
      assert.equal((await api().put(`/api/v1/calls/events/${ev.id}`).set(auth(b)).send(body)).status, 403);
      const edited = (await api().put(`/api/v1/calls/events/${ev.id}`).set(auth(a)).send({ ...body, title: 'Sync', guestIds: [b.id, c.id], media: 'voice' })).body;
      assert.equal(edited.title, 'Sync');
      assert.equal(edited.media, 'voice');
      assert.equal(edited.guests.length, 2);

      assert.equal((await api().delete(`/api/v1/calls/events/${ev.id}`).set(auth(a))).status, 204);
      assert.equal((await api().get('/api/v1/calls/events').set(auth(b))).body.events.length, 0);
    } finally {
      sb.close();
    }
  });
});
