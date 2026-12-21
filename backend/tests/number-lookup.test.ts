import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { NUMBER_LOOKUP_LIMIT } from '../src/middleware/rateLimit.js';
import { normalizeMobile } from '../src/utils/identity.js';
import { auth, signup, startTestServer, type TestServer } from './helpers.js';

/** New chat search: "is this one typed number on PingUp?" — POST /users/lookup-number. */
let s: TestServer;
let strict: TestServer;
before(async () => {
  s = await startTestServer();
  strict = await startTestServer({ RATE_LIMIT_MULTIPLIER: '1' });
});
after(async () => {
  await s.close();
  await strict.close();
});

const lookup = (srv: TestServer, u: { accessToken: string }, mobile: string) =>
  srv.api.post('/api/v1/users/lookup-number').set(auth(u)).send({ mobile });

describe('normalizeMobile (shared by sign-up and number lookup)', () => {
  test('every common spelling of an Indian mobile is one E.164 number', () => {
    for (const v of ['9876543210', '09876543210', '+91 98765 43210', '+91-98765-43210', '(+91) 98765 43210', '0091 98765 43210', '919876543210'])
      assert.equal(normalizeMobile(v, 'IN'), '+919876543210', v);
  });
  test('not a phone number → undefined', () => {
    for (const v of ['123', '+91 123', 'rahul', '98765', '+1 555']) assert.equal(normalizeMobile(v, 'IN'), undefined, v);
  });
});

describe('POST /users/lookup-number', { timeout: 30_000 }, () => {
  test('registered number in any spelling → that user (public profile)', async () => {
    const me = await signup(s);
    const priya = await signup(s, { name: 'Priya Sharma' });
    await s.api.patch('/api/v1/users/me').set(auth(priya)).send({ about: 'Hey there!' });
    // About follows Priya's privacy setting like everywhere else (default: contacts only)
    assert.equal((await lookup(s, me, priya.mobile)).body.user.about, null);
    await s.api.patch('/api/v1/users/me/settings').set(auth(priya)).send({ privacy: { about: 'everyone' } });
    const national = priya.mobile.replace('+91', '');
    for (const typed of [national, `0${national}`, `+91 ${national.slice(0, 5)} ${national.slice(5)}`]) {
      const r = await lookup(s, me, typed);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.number, priya.mobile);
      assert.equal(r.body.self, false);
      assert.equal(r.body.user.id, priya.id);
      assert.equal(r.body.user.name, 'Priya Sharma');
      assert.equal(r.body.user.about, 'Hey there!');
    }
  });

  test('unregistered number → user null (shown as Invite); my own → self', async () => {
    const me = await signup(s);
    const none = await lookup(s, me, '+91 70000 00001');
    assert.equal(none.status, 200);
    assert.deepEqual(none.body, { number: '+917000000001', self: false, user: null });
    const mine = await lookup(s, me, me.mobile);
    assert.deepEqual(mine.body, { number: me.mobile, self: true, user: null });
  });

  test('blocked either way looks like "not on PingUp"', async () => {
    const me = await signup(s);
    const other = await signup(s);
    assert.equal((await s.api.put(`/api/v1/users/${me.id}/block`).set(auth(other))).status, 204);
    assert.equal((await lookup(s, me, other.mobile)).body.user, null);
  });

  test('invalid number → 400; signed out → 401', async () => {
    const me = await signup(s);
    const bad = await lookup(s, me, '12345');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'invalid_mobile');
    assert.equal((await s.api.post('/api/v1/users/lookup-number').send({ mobile: '9876543210' })).status, 401);
  });

  test(`rate limit: ${NUMBER_LOOKUP_LIMIT} lookups per 15 min per user, then 429 (another user is unaffected)`, async () => {
    const a = await signup(strict);
    const b = await signup(strict);
    for (let i = 0; i < NUMBER_LOOKUP_LIMIT; i++) {
      const r = await lookup(strict, a, `+91 70000 ${String(10000 + i)}`);
      assert.equal(r.status, 200, `lookup ${i + 1}`);
    }
    const blocked = await lookup(strict, a, '+91 70000 99999');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'rate_limited');
    assert.equal((await lookup(strict, b, '+91 70000 99999')).status, 200, 'limit is per user');
  });
});
