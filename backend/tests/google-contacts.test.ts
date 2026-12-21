import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { users } from '../src/db/schema.js';
import type { GoogleIdentity, GoogleVerifier } from '../src/services/google.service.js';
import { AppError } from '../src/utils/errors.js';
import { PASSWORD, auth, signup, startTestServer, type TestServer } from './helpers.js';

/**
 * Stub verifier: tokens look like JWTs ("h.<base64url json>.s") whose middle part is the identity.
 * Anything else is rejected the way the real verifier rejects a bad token.
 */
const stub: GoogleVerifier = {
  async verify(idToken) {
    try {
      return JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString()) as GoogleIdentity;
    } catch {
      throw new AppError(401, 'invalid_google_token', 'Google sign-in failed — please try again');
    }
  },
};
const token = (g: Partial<GoogleIdentity>) =>
  `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ emailVerified: true, ...g })).toString('base64url')}.c2lnbmF0dXJl`;
const hash = (e164: string) => createHash('sha256').update(e164).digest('hex');
let n = 0;
const uniq = () => `${Date.now().toString(36)}${++n}`;
const randomMobile = () => `+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

let s: TestServer;
let noGoogle: TestServer;
before(async () => {
  s = await startTestServer({}, { google: stub });
  noGoogle = await startTestServer();
});
after(async () => {
  await s.close();
  await noGoogle.close();
});
const api = () => s.api;
const google = (g: Partial<GoogleIdentity>) => api().post('/api/v1/auth/google').send({ idToken: token(g), device: { name: 'Pixel', platform: 'android' } });

describe('Google sign-in', { timeout: 30_000 }, () => {
  test('new user → account from the Google profile, persistent session, needsMobileSetup', async () => {
    const id = uniq();
    const r = await google({ sub: `g-${id}`, email: `Priya.Sharma+${id}@Gmail.com`, name: 'Priya Sharma', picture: 'https://lh3.googleusercontent.com/a/photo=s96' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.needsMobileSetup, true);
    assert.equal(r.body.isNewUser, true);
    assert.ok(r.body.accessToken && r.body.refreshToken && r.body.deviceId);
    assert.equal(r.body.user.name, 'Priya Sharma');
    assert.equal(r.body.user.email, `priya.sharma+${id}@gmail.com`);
    assert.equal(r.body.user.username, 'priya.sharma', 'username from the email, without the +tag');
    assert.equal(r.body.user.mobile, null);
    assert.equal(r.body.user.hasPassword, false);
    assert.equal(r.body.user.avatarUrl, 'https://lh3.googleusercontent.com/a/photo=s96');
    // the session works and refreshes like any other (persistent login)
    assert.equal((await api().get('/api/v1/users/me').set(auth(r.body))).body.needsMobileSetup, true);
    const rf = await api().post('/api/v1/auth/refresh').send({ refreshToken: r.body.refreshToken });
    assert.equal(rf.status, 200);
    // no password → password login is refused with the usual message
    const pw = await api().post('/api/v1/auth/login').send({ identifier: r.body.user.username, password: 'Anything#12345' });
    assert.equal(pw.status, 401);
    assert.equal(pw.body.error.code, 'invalid_credentials');
  });

  test('returning user (same Google account) → same account, 200, still asks for mobile until set', async () => {
    const id = uniq();
    const first = await google({ sub: `g-${id}`, email: `ret${id}@gmail.com`, name: 'Ret User' });
    const again = await google({ sub: `g-${id}`, email: `ret${id}@gmail.com`, name: 'Changed Name' });
    assert.equal(again.status, 200);
    assert.equal(again.body.isNewUser, false);
    assert.equal(again.body.user.id, first.body.user.id);
    assert.equal(again.body.needsMobileSetup, true);
    assert.notEqual(again.body.refreshToken, first.body.refreshToken, 'a new device session');
    // after completing the profile, sign-in no longer asks
    // single-device: the second sign-in replaced the first device
    assert.equal((await api().get('/api/v1/users/me').set(auth(first.body))).status, 401);
    await api().post('/api/v1/auth/complete-profile').set(auth(again.body)).send({ mobile: randomMobile() });
    const third = await google({ sub: `g-${id}`, email: `ret${id}@gmail.com` });
    assert.equal(third.body.needsMobileSetup, false);
  });

  test('existing password account with the same (verified) email is linked, not duplicated', async () => {
    const u = await signup(s);
    // the owner proves the inbox once (email OTP login) → linking Google keeps their password
    await api().post('/api/v1/auth/otp/request').send({ identifier: u.email });
    assert.equal((await api().post('/api/v1/auth/otp/verify').send({ identifier: u.email, code: s.mailer.lastCode(u.email) })).status, 200);
    const r = await google({ sub: `g-link-${uniq()}`, email: u.email.toUpperCase(), name: 'Whatever' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.id, u.id);
    assert.equal(r.body.needsMobileSetup, false, 'already has a mobile');
    assert.equal(r.body.user.googleLinked, true);
    assert.equal(r.body.passwordRemoved, false);
    // password login still works for that account (and, single-device, replaces the Google session)
    const pw = await api().post('/api/v1/auth/login').send({ identifier: u.username, password: PASSWORD });
    assert.equal(pw.status, 200);
    assert.equal((await api().get('/api/v1/users/me').set(auth(pw.body))).status, 200);
    assert.equal((await api().get('/api/v1/users/me').set(auth(r.body))).status, 401);
    // a different Google account can't take the same email
    const other = await google({ sub: `g-other-${uniq()}`, email: u.email });
    assert.equal(other.status, 409);
    assert.equal(other.body.error.code, 'google_account_mismatch');
  });

  test('rejected: unverified Google email, bad token shape, invalid token; 503 when not configured', async () => {
    const unverified = await google({ sub: `g-${uniq()}`, email: `nv${uniq()}@gmail.com`, emailVerified: false });
    assert.equal(unverified.status, 401);
    assert.equal(unverified.body.error.code, 'google_email_unverified');
    const shape = await api().post('/api/v1/auth/google').send({ idToken: 'not a jwt' });
    assert.equal(shape.status, 400);
    const bad = await api().post('/api/v1/auth/google').send({ idToken: 'aaaaaaaaaa.bm90LWpzb24.cccccccccc' });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.code, 'invalid_google_token');
    const off = await noGoogle.api.post('/api/v1/auth/google').send({ idToken: token({ sub: 'x', email: 'x@gmail.com' }) });
    assert.equal(off.status, 503);
    assert.equal(off.body.error.code, 'google_not_configured');
  });

  test('usernames stay unique when two Google users share an email prefix', async () => {
    const id = uniq();
    const a = await google({ sub: `g-a-${id}`, email: `same${id}@gmail.com` });
    const b = await google({ sub: `g-b-${id}`, email: `same${id}@outlook.com` });
    assert.equal(a.body.user.username, `same${id}`);
    assert.match(b.body.user.username, new RegExp(`^same${id}\\d{3,5}$`));
  });
});

describe('complete-profile', { timeout: 30_000 }, () => {
  test('normalises the mobile to E.164, stores its hash, optional username; duplicates refused', async () => {
    const g = (await google({ sub: `g-${uniq()}`, email: `cp${uniq()}@gmail.com` })).body;
    const local = String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
    const r = await api().post('/api/v1/auth/complete-profile').set(auth(g)).send({ mobile: `098 ${local.slice(0, 3)}-${local.slice(3)}`.replace('098', '98'), username: `@CP_${uniq()}` });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.mobile, `+9198${local}`);
    assert.equal(r.body.needsMobileSetup, false);
    assert.match(r.body.user.username, /^cp_/);
    const [row] = await s.ctx.db.select({ h: users.mobileHash }).from(users).where(eq(users.id, g.user.id));
    assert.equal(row.h, hash(`+9198${local}`));

    // someone else can't take that number (any format) or username
    const other = (await google({ sub: `g-${uniq()}`, email: `cp2${uniq()}@gmail.com` })).body;
    const dupMobile = await api().post('/api/v1/auth/complete-profile').set(auth(other)).send({ mobile: `+91 98${local}` });
    assert.equal(dupMobile.status, 409);
    assert.equal(dupMobile.body.error.code, 'mobile_taken');
    const dupUser = await api().post('/api/v1/auth/complete-profile').set(auth(other)).send({ mobile: randomMobile(), username: r.body.user.username });
    assert.equal(dupUser.status, 409);
    assert.equal(dupUser.body.error.code, 'username_taken');
    // a password-signup user's number is taken too
    const u = await signup(s);
    assert.equal((await api().post('/api/v1/auth/complete-profile').set(auth(other)).send({ mobile: u.mobile })).body.error.code, 'mobile_taken');
    // re-saving my own number is fine
    assert.equal((await api().post('/api/v1/auth/complete-profile').set(auth(g)).send({ mobile: `+9198${local}` })).status, 200);
  });

  test('validation and auth', async () => {
    const g = (await google({ sub: `g-${uniq()}`, email: `v${uniq()}@gmail.com` })).body;
    const bad = await api().post('/api/v1/auth/complete-profile').set(auth(g)).send({ mobile: '12345' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.error.details.fields.mobile);
    assert.equal((await api().post('/api/v1/auth/complete-profile').set(auth(g)).send({ mobile: randomMobile(), username: 'x' })).status, 400);
    assert.equal((await api().post('/api/v1/auth/complete-profile').send({ mobile: randomMobile() })).status, 401);
  });
});

describe('hashed contact sync', { timeout: 30_000 }, () => {
  test('returns only registered users (by sha256 of E.164), never me, never unmatched hashes', async () => {
    const me = await signup(s);
    const friend = await signup(s, { name: 'Friend On PingUp' });
    const unknown = hash('+919000000001');
    const r = await api()
      .post('/api/v1/contacts/sync')
      .set(auth(me))
      .send({ hashes: [hash(friend.mobile), hash(friend.mobile).toUpperCase(), hash(me.mobile), unknown] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.matches.length, 1, 'deduped, me excluded, unknown not returned');
    const m = r.body.matches[0];
    assert.deepEqual(Object.keys(m).sort(), ['about', 'avatarUrl', 'id', 'mobileHash', 'name', 'username']);
    assert.equal(m.id, friend.id);
    assert.equal(m.name, 'Friend On PingUp');
    assert.equal(m.mobileHash, hash(friend.mobile));
    assert.ok(!JSON.stringify(r.body).includes(unknown), 'unmatched hashes are not echoed');
  });

  test('a Google user is discoverable once they add a mobile number', async () => {
    const me = await signup(s);
    const g = (await google({ sub: `g-${uniq()}`, email: `disc${uniq()}@gmail.com`, name: 'Late Mobile' })).body;
    const mobile = randomMobile();
    const before = await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: [hash(mobile)] });
    assert.equal(before.body.matches.length, 0);
    await api().post('/api/v1/auth/complete-profile').set(auth(g)).send({ mobile });
    const after = await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: [hash(mobile)] });
    assert.equal(after.body.matches[0]?.id, g.user.id);
  });

  test('blocks hide matches both ways', async () => {
    const me = await signup(s);
    const blockedByMe = await signup(s);
    const blocksMe = await signup(s);
    await api().put(`/api/v1/users/${blockedByMe.id}/block`).set(auth(me));
    await api().put(`/api/v1/users/${me.id}/block`).set(auth(blocksMe));
    const r = await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: [hash(blockedByMe.mobile), hash(blocksMe.mobile)] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.matches, []);
    // unblocking makes them findable again
    await api().delete(`/api/v1/users/${blockedByMe.id}/block`).set(auth(me));
    const again = await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: [hash(blockedByMe.mobile)] });
    assert.equal(again.body.matches.length, 1);
  });

  test('caps the batch at 500, rejects non-hashes (incl. raw numbers), needs auth', async () => {
    const me = await signup(s);
    const many = Array.from({ length: 501 }, (_, i) => hash(`+9190000${String(i).padStart(5, '0')}`));
    const tooMany = await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: many });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.body.error.code, 'validation_failed');
    assert.equal((await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: many.slice(0, 500) })).status, 200);
    assert.equal((await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: ['+919876543210'] })).status, 400);
    assert.equal((await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: [] })).status, 400);
    assert.equal((await api().post('/api/v1/contacts/sync').send({ hashes: [hash('+919876543210')] })).status, 401);
  });

  test('rate limited per user', async () => {
    const tight = await startTestServer({ RATE_LIMIT_MULTIPLIER: '0.1' });
    try {
      const me = await signup(tight);
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await tight.api.post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: [hash('+919876543210')] })).status);
      assert.deepEqual(statuses.slice(0, 2), [200, 200]);
      assert.equal(statuses.at(-1), 429);
    } finally {
      await tight.close();
    }
  });

  test('a number signed up in any format matches the phone\'s E.164 hash (same normalisation as sign-up)', async () => {
    const me = await signup(s);
    const d = String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
    const friend = await signup(s, { mobile: `+91 97${d.slice(0, 3)} ${d.slice(3)}` });
    assert.equal(friend.mobile, `+9197${d}`);
    const r = await api().post('/api/v1/contacts/sync').set(auth(me)).send({ hashes: [hash(`+9197${d}`)] });
    assert.deepEqual(r.body.matches.map((m: { id: string }) => m.id), [friend.id]);
  });
});

describe('user search', { timeout: 30_000 }, () => {
  test('by email: exact address only (any case), never partial', async () => {
    const me = await signup(s);
    const id = uniq();
    const friend = await signup(s, { email: `meera.${id}@example.com` });
    const ids = async (q: string) => ((await api().get('/api/v1/users/search').query({ q }).set(auth(me))).body.users as { id: string }[]).map((u) => u.id);
    assert.deepEqual(await ids(`Meera.${id}@Example.com`), [friend.id]);
    assert.deepEqual(await ids(`meera.${id}@example`), [], 'partial address');
    assert.deepEqual(await ids(`${id}@example.com`.slice(1)), [], 'suffix');
  });

  test('by mobile in any format, and by @username', async () => {
    const me = await signup(s);
    const friend = await signup(s);
    const local = friend.mobile.slice(3);
    const ids = async (q: string) => ((await api().get('/api/v1/users/search').query({ q }).set(auth(me))).body.users as { id: string }[]).map((u) => u.id);
    assert.deepEqual(await ids(`0${local}`), [friend.id]);
    assert.deepEqual(await ids(`+91 ${local.slice(0, 5)} ${local.slice(5)}`), [friend.id]);
    assert.ok((await ids(`@${friend.username}`)).includes(friend.id));
  });
});

describe('migration backfill', { timeout: 30_000 }, () => {
  test('mobile_hash = sha256(mobile) for existing rows', async () => {
    const u = await signup(s);
    await s.ctx.db.update(users).set({ mobileHash: null }).where(eq(users.id, u.id));
    // the same statement the migration runs
    await s.ctx.db.execute(sql`UPDATE "users" SET "mobile_hash" = encode(sha256(convert_to("mobile", 'UTF8')), 'hex') WHERE "mobile" IS NOT NULL AND "mobile_hash" IS NULL`);
    const [row] = await s.ctx.db.select({ h: users.mobileHash }).from(users).where(eq(users.id, u.id));
    assert.equal(row.h, hash(u.mobile));
  });
});
