/// <reference types="node" />
/** Taking an account back, the Play review account, code limits and answers, join requests, and full calls. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { seedReviewer } from '../src/db/seedReviewer.js';
import { chats, groupJoinRequests, passkeys, twoStepPins, users } from '../src/db/schema.js';
import { auth, connect, emitAck, PASSWORD, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

const T = { timeout: 60_000 };
const PIN = '482913';
const REVIEW = { email: 'review.small@example.test', password: 'Fixture#Review1' };
let s: TestServer;
before(async () => { s = await startTestServer({ REVIEW_TEST_EMAIL: REVIEW.email, REVIEW_TEST_OTP: '135790' }); });
after(() => s.close());

const call = (srv: TestServer, method: 'post' | 'put', path: string, body: object, u?: { accessToken: string }) => {
  const r = srv.api[method](`/api/v1${path}`);
  return (u ? r.set(auth(u)) : r).send(body);
};
const post = (path: string, body: object, u?: { accessToken: string }) => call(s, 'post', path, body, u);
const verify = (srv: TestServer, u: TestUser) => srv.ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, u.id));
const code = async (u: TestUser) => { await new Promise((r) => setTimeout(r, 50)); return s.mailer.lastCode(u.email)!; };

describe('accounts', T, () => {
  test('the first code login with an email nobody proved also removes the passkeys added before', async () => {
    const keysOf = async (u: TestUser) => (await s.ctx.db.select().from(passkeys).where(eq(passkeys.userId, u.id))).length;
    const [mine, proven] = await Promise.all([signup(s), signup(s)]);
    await verify(s, proven);
    for (const u of [mine, proven]) {
      await s.ctx.db.insert(passkeys).values({ userId: u.id, credentialId: `k-${u.id}`, publicKey: 'AAAA', name: 'k' });
      await post('/auth/otp/request', { identifier: u.email });
      assert.equal((await post('/auth/otp/verify', { identifier: u.email, code: await code(u) })).status, 200);
    }
    assert.equal(await keysOf(mine), 0);
    assert.equal(await keysOf(proven), 1, 'a proven owner keeps theirs');
  });

  test('a Play reviewer can’t lock out the next one, and seeding again removes an old PIN', async () => {
    const { id } = await seedReviewer(s.ctx.db, REVIEW);
    const me = (await post('/auth/login', { identifier: REVIEW.email, password: REVIEW.password })).body as { accessToken: string };
    const answers = await Promise.all([
      post('/auth/two-step', { pin: PIN, currentPassword: REVIEW.password }, me),
      post('/auth/email/change/request', { email: 'other@example.test', currentPassword: REVIEW.password }, me),
      post('/auth/password/set', { newPassword: 'Another#Pass1', currentPassword: REVIEW.password }, me),
    ]);
    assert.deepEqual(answers.map((r) => [r.status, r.body.error?.code]), Array(3).fill([403, 'review_account']));
    await s.ctx.db.insert(twoStepPins).values({ userId: id, pinHash: 'x' });
    await seedReviewer(s.ctx.db, REVIEW);
    assert.equal((await post('/auth/login', { identifier: REVIEW.email, password: REVIEW.password })).status, 200);
  });

  test('a wrong PIN doesn’t use up the emailed code when adding a recovery email', async () => {
    const u = await signup(s);
    await verify(s, u);
    assert.equal((await post('/auth/two-step', { pin: PIN, currentPassword: PASSWORD }, u)).status, 200);
    await post('/auth/reauth/code', {}, u);
    const body = { email: 'recovery@example.test', code: await code(u) };
    assert.equal((await call(s, 'put', '/auth/two-step/email', { ...body, pin: '135792' }, u)).body.error?.code, 'invalid_pin');
    assert.equal((await call(s, 'put', '/auth/two-step/email', { ...body, pin: PIN }, u)).status, 200);
  });

  test('a wrong code gets the same answer whether or not the account exists', async () => {
    const [asked, quiet] = await Promise.all([signup(s), signup(s)]);
    await post('/auth/otp/request', { identifier: asked.email });
    const wrong = (await code(asked)) === '111111' ? '222222' : '111111';
    const tries = async (identifier: string) => {
      const out: unknown[] = [];
      for (let i = 0; i < 6; i++) {
        const r = await post('/auth/otp/verify', { identifier, code: wrong });
        out.push([r.status, r.body.error.code, r.body.error.message, r.body.error.details?.attemptsLeft]);
      }
      return out;
    };
    const real = await tries(asked.email);
    assert.deepEqual(real[0], [401, 'invalid_code', 'That code is wrong or has expired', 4]);
    assert.deepEqual(await tries(`ghost.${Date.now()}@example.com`), real, 'no such account');
    assert.deepEqual(await tries(quiet.email), real, 'an account with no code waiting');
  });
});

describe('limits people on one address share', T, () => {
  let tight: TestServer;
  before(async () => { tight = await startTestServer({ RATE_LIMIT_MULTIPLIER: '1' }); });
  after(() => tight.close());

  test('one account using up Forgot PIN leaves the others theirs', async () => {
    const [a, b] = [await signup(tight), await signup(tight)];
    const challenge = async (u: TestUser) => {
      await verify(tight, u);
      assert.equal((await call(tight, 'post', '/auth/two-step', { pin: PIN, currentPassword: PASSWORD }, u)).status, 200);
      return (await call(tight, 'post', '/auth/login', { identifier: u.email, password: PASSWORD })).body.error.details.challengeToken as string;
    };
    const forgot = async (challengeToken: string) => (await call(tight, 'post', '/auth/two-step/forgot', { challengeToken })).status;
    const [ca, cb] = [await challenge(a), await challenge(b)];
    const mine: number[] = [];
    for (let i = 0; i < 6; i++) mine.push(await forgot(ca));
    assert.deepEqual(mine, [200, 200, 200, 200, 200, 429]);
    assert.equal(await forgot(cb), 200);
  });

  test('logging out still works after many sign-in refreshes from the same address', async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await call(tight, 'post', '/auth/refresh', { refreshToken: 'x'.repeat(64) })).status;
    assert.equal(last, 429);
    assert.equal((await call(tight, 'post', '/auth/logout', { refreshToken: 'x'.repeat(64) })).status, 204);
  });
});

test('joining by link clears the request made while approval was on', T, async () => {
  const [owner, m, joiner] = await Promise.all([signup(s), signup(s), signup(s)]);
  const made = await post('/groups', { title: 'Team', memberIds: [m.id] }, owner);
  const gid = (made.body.chat ?? made.body).id as string;
  const inviteCode = `small${Date.now()}`;
  await s.ctx.db.update(chats).set({ inviteCode, approvalRequired: true }).where(eq(chats.id, gid));
  const { joinByInvite } = await import('../src/services/group.service.js');
  const waiting = async () => (await s.ctx.db.select().from(groupJoinRequests).where(and(eq(groupJoinRequests.chatId, gid), eq(groupJoinRequests.userId, joiner.id)))).length;
  assert.equal((await joinByInvite(s.ctx, joiner.id, inviteCode)).pending, true);
  assert.equal(await waiting(), 1);
  await s.ctx.db.update(chats).set({ approvalRequired: false }).where(eq(chats.id, gid));
  assert.equal((await joinByInvite(s.ctx, joiner.id, inviteCode)).alreadyMember, false);
  assert.equal(await waiting(), 0);
});

describe('group calls', T, () => {
  test('two people adding someone at the same moment never make it five', async () => {
    const people = await Promise.all(Array.from({ length: 5 }, () => signup(s)));
    const socks = await Promise.all(people.map((u) => connect(s, u)));
    const [a, b, c, d, e] = people;
    try {
      const rings = [1, 2].map((i) => waitFor(socks[i], 'gcall:incoming'));
      const { roomId } = (await emitAck<{ roomId: string }>(socks[0], 'gcall:start', { userIds: [b.id, c.id], media: 'voice' })).data!;
      await Promise.all(rings);
      for (const i of [1, 2]) assert.ok((await emitAck(socks[i], 'gcall:accept', { roomId })).ok);
      const added = await Promise.all([[0, d], [1, e]].map(([i, u]) => emitAck<{ rung: string[] }>(socks[i as number], 'gcall:add', { roomId, userIds: [(u as TestUser).id] })));
      assert.equal(added.flatMap((r) => r.data?.rung ?? []).length, 1);
      assert.equal(added.find((r) => !r.ok)?.error?.code, 'too_many_participants');
      const room = (s.ctx.groupCalls as unknown as { rooms: Map<string, { joined: Set<string>; ringing: Map<string, unknown> }> }).rooms.get(roomId)!;
      assert.equal(room.joined.size + room.ringing.size, 4);
      assert.ok(room.joined.has(a.id));
    } finally { for (const x of socks) x.close(); }
  });

  test('people ring in the order they were picked', async () => {
    const people = await Promise.all(Array.from({ length: 4 }, () => signup(s)));
    const socks = await Promise.all(people.map((u) => connect(s, u)));
    // the opposite of the order the database gives
    const picked = people.slice(1).map((u) => u.id).sort().reverse();
    try {
      const r = await emitAck<{ ringing: string[] }>(socks[0], 'gcall:start', { userIds: picked, media: 'voice' });
      assert.deepEqual(r.data!.ringing, picked);
    } finally { for (const x of socks) x.close(); }
  });
});
