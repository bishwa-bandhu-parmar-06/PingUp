/** Google Play review account: idempotent seed + a fixed login code that works for that one email only. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { loadConfig } from '../src/config/env.js';
import { users } from '../src/db/schema.js';
import { seedReviewer } from '../src/db/seedReviewer.js';
import { auth, signup, startTestServer, type TestServer } from './helpers.js';

// deliberately not the real review credentials (this repository is public)
const EMAIL = 'review.fixture@example.test';
const CODE = '135790';
const PW = 'Fixture#Review1';

describe('review account', () => {
  let s: TestServer;
  before(async () => {
    s = await startTestServer({ REVIEW_TEST_EMAIL: EMAIL.toUpperCase(), REVIEW_TEST_OTP: CODE, OTP_RESEND_COOLDOWN_SECONDS: '60' });
    await seedReviewer(s.ctx.db, { email: EMAIL, password: PW });
  });
  after(() => s.close());
  const post = (path: string, body: object, token?: { accessToken: string }) => {
    const r = s.api.post(`/api/v1${path}`);
    return (token ? r.set(auth(token)) : r).send(body);
  };
  const row = async () => (await s.ctx.db.select().from(users).where(eq(users.email, EMAIL)))[0];
  const mailed = (to: string) => s.mailer.outbox.filter((m) => m.to === to).length;

  test('seeding again keeps one account, and restores a changed password', async () => {
    const first = await row();
    assert.ok(first.emailVerifiedAt && first.termsVersion && first.ageConfirmedAt);
    assert.deepEqual(await seedReviewer(s.ctx.db, { email: EMAIL, password: PW }), { id: first.id, created: false });
    assert.equal((await row()).passwordHash, first.passwordHash);
    await s.ctx.db.update(users).set({ passwordHash: null }).where(eq(users.id, first.id));
    await seedReviewer(s.ctx.db, { email: EMAIL, password: PW });
    assert.equal((await post('/auth/login', { identifier: EMAIL, password: PW })).status, 200);
  });

  test('never takes over another account that has the same username', async () => {
    await assert.rejects(seedReviewer(s.ctx.db, { email: 'someone.else@example.test', password: PW }), /another account/);
  });

  test('the fixed code logs in, repeatedly, without any email', async () => {
    for (let i = 0; i < 2; i++) {
      assert.equal((await post('/auth/otp/request', { identifier: ` ${EMAIL.toUpperCase()} ` })).status, 200);
      assert.equal((await post('/auth/otp/verify', { identifier: EMAIL, code: '000000' })).status, 401);
      const ok = await post('/auth/otp/verify', { identifier: EMAIL, code: CODE });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.user.email, EMAIL);
    }
    assert.equal(mailed(EMAIL), 0);
  });

  test('the fixed code fails for every other account, which still gets a real one', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    await new Promise((r) => setTimeout(r, 50));
    const real = s.mailer.lastCode(u.email)!;
    assert.notEqual(real, CODE);
    assert.equal((await post('/auth/otp/verify', { identifier: u.email, code: CODE })).status, 401);
    assert.equal((await post('/auth/otp/verify', { identifier: u.email, code: real })).status, 200);
  });

  test('the fixed code is refused for a username login and for every other purpose', async () => {
    await post('/auth/otp/request', { identifier: 'playreviewer' });
    assert.equal((await post('/auth/otp/verify', { identifier: 'playreviewer', code: CODE })).status, 401);

    const me = (await post('/auth/login', { identifier: EMAIL, password: PW })).body;
    const { requestOtp, consumeOtp, requestEmailChange, confirmEmailChange, requestPasswordCode, setPassword } = await import('../src/services/auth.service.js');
    for (const purpose of ['reset', 'delete'] as const) {
      await requestOtp(s.ctx, EMAIL, purpose);
      await assert.rejects(consumeOtp(s.ctx, EMAIL, purpose, CODE), { code: 'invalid_code' });
    }
    await requestPasswordCode(s.ctx, me.user.id);
    await assert.rejects(setPassword(s.ctx, me.user.id, me.deviceId, { newPassword: 'Another#Pass1', code: CODE }), { code: 'review_account' });
    await assert.rejects(requestEmailChange(s.ctx, me.user.id, 'victim@example.test', { currentPassword: PW }), { code: 'review_account' });
    await assert.rejects(confirmEmailChange(s.ctx, me.user.id, 'victim@example.test', CODE), { code: 'review_account' });
    assert.equal(mailed(EMAIL), 0);
  });
});

test('the feature is off unless both variables are set, and a malformed code stops the boot', async () => {
  assert.equal(loadConfig({ NODE_ENV: 'test' }).review, undefined);
  assert.equal(loadConfig({ NODE_ENV: 'test', REVIEW_TEST_EMAIL: EMAIL, REVIEW_TEST_OTP: '' }).review, undefined);
  assert.equal(loadConfig({ NODE_ENV: 'test', REVIEW_TEST_OTP: CODE }).review, undefined);
  assert.throws(() => loadConfig({ NODE_ENV: 'test', REVIEW_TEST_EMAIL: EMAIL, REVIEW_TEST_OTP: '12' }), /REVIEW_TEST_OTP/);

  const off = await startTestServer({ REVIEW_TEST_EMAIL: EMAIL });
  try {
    await seedReviewer(off.ctx.db, { email: EMAIL, password: PW });
    await off.api.post('/api/v1/auth/otp/request').send({ identifier: EMAIL });
    assert.equal((await off.api.post('/api/v1/auth/otp/verify').send({ identifier: EMAIL, code: CODE })).status, 401);
  } finally {
    await off.close();
  }
});
