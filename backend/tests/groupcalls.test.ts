/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { io as ioClient } from 'socket.io-client';
import { declineToken } from '../src/services/call.service.js';
import { auth, connect, emitAck, signup, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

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

      // a 1-to-1 call to someone in a group call rings as call waiting
      const waitingInc = waitFor(sa, 'call:incoming', (p) => p.from.id === d.id);
      const waiting = await emitAck<{ callId: string }>(sd, 'call:invite', { toUserId: a.id, media: 'voice' });
      assert.ok(waiting.ok, JSON.stringify(waiting.error));
      assert.equal((await waitingInc).waiting, true);
      assert.equal((await emitAck(sa, 'call:accept', { callId: waiting.data!.callId })).error?.code, 'already_in_call', 'leave the group call first');
      assert.ok((await emitAck(sd, 'call:end', { callId: waiting.data!.callId })).ok);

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
      const shared = waitFor(sb, 'gcall:media');
      await emitAck(sa, 'gcall:media', { roomId, muted: true, video: true, screen: true });
      assert.equal((await shared).screen, true);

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

  test('a ringing group call rings again when the callee’s app (re)connects', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const sa = await connect(s, a);
    let sb = await connect(s, b);
    try {
      const first = waitFor(sb, 'gcall:incoming');
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      assert.ok(st.ok, JSON.stringify(st.error));
      await first;
      // b's app was closed (e.g. opened later from the call notification): the call is delivered again
      sb.close();
      // the app's listeners exist before it connects
      sb = ioClient(s.url, { auth: { token: b.accessToken }, transports: ['websocket'], reconnection: false, forceNew: true, autoConnect: false });
      const ringAgain = waitFor(sb, 'gcall:incoming');
      sb.connect();
      const again = await ringAgain;
      assert.equal(again.roomId, st.data!.roomId);
      assert.equal(again.from.id, a.id);
      assert.ok((await emitAck(sb, 'gcall:accept', { roomId: st.data!.roomId })).ok);
      await emitAck(sa, 'gcall:leave', { roomId: st.data!.roomId });
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('group call push: full ring data + decline token; Decline from the notification; missed push when it stops', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const sa = await connect(s, a);
    const sc = await connect(s, c);
    try {
      // b's app is closed (no socket) → a push; c's app is open → the token rides on gcall:incoming
      const incC = waitFor(sc, 'gcall:incoming');
      const st = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id, c.id], media: 'video' });
      assert.ok(st.ok, JSON.stringify(st.error));
      const roomId = st.data!.roomId;
      const dtC = (await incC).dt as string;
      assert.ok(dtC);
      await sleep(50);
      const push = s.push.sent.find((x) => x.userId === b.id && x.payload.data?.type === 'group_call');
      assert.ok(push, 'group call push');
      const d = push!.payload.data!;
      assert.equal(d.roomId, roomId);
      assert.equal(d.media, 'video');
      assert.equal(d.callerId, a.id);
      assert.equal(d.chatId, '');
      assert.ok(d.dt);
      assert.ok(push!.payload.ttlSeconds && push!.payload.ttlSeconds <= 120);
      assert.equal(s.push.sent.some((x) => x.userId === c.id), false); // online: no push

      // a forged token, someone else's token, or a 1-to-1 call token for the same id can't decline it
      assert.equal((await api().post(`/api/v1/group-calls/${roomId}/decline-from-push`).send({ token: 'nope.nope' })).status, 403);
      const oneToOne = declineToken(s.ctx.config.jwt.accessSecret, roomId, b.id);
      assert.equal((await api().post(`/api/v1/group-calls/${roomId}/decline-from-push`).send({ token: oneToOne })).status, 403);
      assert.equal((await api().post(`/api/v1/calls/${roomId}/decline-from-push`).send({ token: d.dt })).status, 403);

      const declinedB = waitFor(sa, 'gcall:declined', (p) => p.userId === b.id);
      const ok = await api().post(`/api/v1/group-calls/${roomId}/decline-from-push`).send({ token: d.dt });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.declined, true);
      await declinedB;
      assert.equal((await api().post(`/api/v1/group-calls/${roomId}/decline-from-push`).send({ token: d.dt })).body.declined, false);

      // c declines from the notification while the app runs in the background: its own app hears it ended
      const endedC = waitFor(sc, 'gcall:ended', (p) => p.roomId === roomId && p.reason === 'declined');
      const endedA = waitFor(sa, 'gcall:ended', (p) => p.roomId === roomId);
      assert.equal((await api().post(`/api/v1/group-calls/${roomId}/decline-from-push`).send({ token: dtC })).body.declined, true);
      await endedC;
      await endedA; // nobody left to ring → the call is over
      await sleep(50);
      // b declined: no "missed" push for it
      assert.equal(s.push.sent.some((x) => x.userId === b.id && x.payload.data?.type === 'missed_call'), false);

      // the caller hangs up while b's phone rings from a push → a missed-call push clears b's ringing
      const st2 = await emitAck<{ roomId: string }>(sa, 'gcall:start', { userIds: [b.id], media: 'voice' });
      assert.ok(st2.ok, JSON.stringify(st2.error));
      await sleep(50);
      await emitAck(sa, 'gcall:leave', { roomId: st2.data!.roomId });
      await sleep(80);
      const missed = s.push.sent.find((x) => x.userId === b.id && x.payload.data?.type === 'missed_call' && x.payload.data?.callId === st2.data!.roomId);
      assert.ok(missed, 'missed group call push');
      assert.equal(missed!.payload.data!.group, '1');
    } finally {
      sa.close();
      sc.close();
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
