/// <reference types="node" />
/**
 * Auth & session upgrade (Dec 2026): login by any identifier, email-OTP limits, Google anti-takeover,
 * single-device sessions (force_logout + old refresh token refused), email verification after signup,
 * and Settings › Account › Sign-in methods.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { otps, users } from '../src/db/schema.js';
import type { GoogleIdentity, GoogleVerifier } from '../src/services/google.service.js';
import { AppError } from '../src/utils/errors.js';
import { PASSWORD, auth, connect, signup, startTestServer, waitFor, type TestServer } from './helpers.js';

const stub: GoogleVerifier = {
  async verify(idToken) {
    try {
      return JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString()) as GoogleIdentity;
    } catch {
      throw new AppError(401, 'invalid_google_token', 'Google sign-in failed — please try again');
    }
  },
};
const gToken = (g: Partial<GoogleIdentity>) =>
  `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ emailVerified: true, ...g })).toString('base64url')}.c2lnbmF0dXJl`;

let n = 0;
const uniq = () => `${Date.now().toString(36)}${++n}${Math.random().toString(36).slice(2, 5)}`;
const NEW_PW = 'Moonlight#2027';

let s: TestServer;
before(async () => {
  // a small lockout threshold so the per-identifier OTP lockout is reachable in a test
  s = await startTestServer({ LOGIN_MAX_FAILURES: '8' }, { google: stub });
});
after(async () => {
  await s.close();
});
const post = (path: string, body: unknown, u?: { accessToken: string }) => {
  const r = s.api.post(`/api/v1${path}`);
  return (u ? r.set(auth(u)) : r).send(body as object);
};
const get = (path: string, u: { accessToken: string }) => s.api.get(`/api/v1${path}`).set(auth(u));
const login = (identifier: string, password: string) => post('/auth/login', { identifier, password });
const google = (g: Partial<GoogleIdentity>) => post('/auth/google', { idToken: gToken(g), device: { name: 'Pixel', platform: 'android' } });

/* ------------------------------------------------------------------ */
describe('password login by username, email or mobile', { timeout: 60_000 }, () => {
  test('every identifier form reaches the same account; failures are a generic "Invalid credentials"', async () => {
    const u = await signup(s, { mobile: '+919812345678' });
    const forms = [u.username, `@${u.username.toUpperCase()}`, u.email, ` ${u.email.toUpperCase()} `, '+919812345678', '98123 45678', '+91-98123-45678', '(+91) 98123 45678', '0091 9812345678'];
    for (const id of forms) {
      const r = await login(id, PASSWORD);
      assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.user.id, u.id, id);
    }
    for (const [id, pw] of [[u.username, 'Wrong#Pass1'], [`nobody_${uniq()}`.slice(0, 20), PASSWORD], ['+919800000001', PASSWORD]] as const) {
      const r = await login(id, pw);
      assert.equal(r.status, 401);
      assert.deepEqual(r.body.error, { code: 'invalid_credentials', message: 'Invalid credentials' });
    }
  });
});

/* ------------------------------------------------------------------ */
describe('email OTP login limits', { timeout: 60_000 }, () => {
  test('expired code is refused; a fresh one works', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const code = s.mailer.lastCode(u.email)!;
    await s.ctx.db.update(otps).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(otps.userId, u.id));
    const r = await post('/auth/otp/verify', { identifier: u.email, code });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'invalid_code');
    await post('/auth/otp/request', { identifier: u.email });
    assert.equal((await post('/auth/otp/verify', { identifier: u.email, code: s.mailer.lastCode(u.email) })).status, 200);
  });

  test('wrong codes count down to zero, then even the right code is refused', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const code = s.mailer.lastCode(u.email)!;
    const wrong = code === '111111' ? '222222' : '111111';
    const lefts: number[] = [];
    for (let i = 0; i < s.ctx.config.otp.maxAttempts; i++) {
      const r = await post('/auth/otp/verify', { identifier: u.email, code: wrong });
      assert.equal(r.status, 401);
      lefts.push(r.body.error.details?.attemptsLeft);
    }
    assert.deepEqual(lefts, [4, 3, 2, 1, 0]);
    const right = await post('/auth/otp/verify', { identifier: u.email, code });
    assert.equal(right.status, 401, 'burned code stays burned');
  });

  test('requesting new codes can’t reset the count: the identifier locks after LOGIN_MAX_FAILURES wrong codes', async () => {
    const u = await signup(s);
    let last: { status: number; body: any } | undefined;
    for (let i = 0; i < 8; i++) {
      if (i % 4 === 0) await post('/auth/otp/request', { identifier: u.email });
      last = await post('/auth/otp/verify', { identifier: u.email, code: '000000' === s.mailer.lastCode(u.email) ? '999999' : '000000' });
    }
    assert.equal(last!.status, 429);
    assert.equal(last!.body.error.code, 'too_many_attempts');
    await post('/auth/otp/request', { identifier: u.email });
    const r = await post('/auth/otp/verify', { identifier: u.email, code: s.mailer.lastCode(u.email) });
    assert.equal(r.status, 429, 'locked even with a right code');
    // an unknown identifier locks the same way (no existence oracle)
    const ghost = `ghost.${uniq()}@example.com`;
    let g: { status: number } | undefined;
    for (let i = 0; i < 8; i++) g = await post('/auth/otp/verify', { identifier: ghost, code: '123456' });
    assert.equal(g!.status, 429);
  });

  test('OTP request answers the same for real and unknown emails', async () => {
    const u = await signup(s);
    const a = await post('/auth/otp/request', { identifier: u.email });
    const b = await post('/auth/otp/request', { identifier: `ghost.${uniq()}@example.com` });
    assert.equal(a.status, 200);
    assert.deepEqual(a.body, b.body);
  });
});

/* ------------------------------------------------------------------ */
describe('Google anti-takeover', { timeout: 30_000 }, () => {
  test('existing account with an unverified email is never auto-linked', async () => {
    const u = await signup(s);
    const r = await google({ sub: `g-${uniq()}`, email: u.email });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'google_link_requires_verification');
    assert.equal(r.body.accessToken, undefined);
    assert.match(r.body.error.details.email, /•/, 'masked email only');
    const [row] = await s.ctx.db.select({ googleId: users.googleId }).from(users).where(eq(users.id, u.id));
    assert.equal(row.googleId, null);
    // the account's own session is untouched
    assert.equal((await get('/users/me', u)).status, 200);
  });

  test('link by code: the app asks for a code with just the Google token, then links', async () => {
    const u = await signup(s);
    const sub = `g-${uniq()}`;
    const idToken = gToken({ sub, email: u.email });
    assert.equal((await google({ sub, email: u.email })).status, 409);
    const sent = await post('/auth/google/link/code', { idToken });
    assert.equal(sent.status, 200);
    const linked = await post('/auth/google/link', { idToken, code: s.mailer.lastCode(u.email) });
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.equal(linked.body.user.id, u.id);
    assert.equal(linked.body.passwordRemoved, true);
  });

  test('verified email on both sides → linked automatically', async () => {
    const u = await signup(s);
    assert.equal((await post('/auth/email/verify', { code: s.mailer.lastCode(u.email) }, u)).status, 200);
    const r = await google({ sub: `g-${uniq()}`, email: u.email });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.id, u.id);
    assert.equal(r.body.user.googleLinked, true);
  });

  test('new Google user: account created without a mobile → needsMobileSetup until completed', async () => {
    const r = await google({ sub: `g-${uniq()}`, email: `new.${uniq()}@gmail.com`, name: 'New Person' });
    assert.equal(r.status, 201);
    assert.equal(r.body.isNewUser, true);
    assert.equal(r.body.needsMobileSetup, true);
    assert.equal(r.body.user.hasPassword, false);
    assert.equal(r.body.user.emailVerified, true);
  });
});

/* ------------------------------------------------------------------ */
describe('single-device sessions', { timeout: 30_000 }, () => {
  test('a new login revokes the old device: force_logout over its socket, its refresh token refused', async () => {
    const u = await signup(s);
    const sock = await connect(s, u);
    const forced = waitFor<{ reason: string; message: string }>(sock, 'force_logout');
    const fresh = await login(u.email, PASSWORD);
    assert.equal(fresh.status, 200);
    const evt = await forced;
    assert.equal(evt.reason, 'signed_in_elsewhere');
    assert.match(evt.message, /signed in on another device/);
    sock.close();
    // old device: access token dead immediately, refresh refused with the reason
    assert.equal((await get('/users/me', u)).status, 401);
    const rf = await post('/auth/refresh', { refreshToken: u.refreshToken });
    assert.equal(rf.status, 401);
    assert.equal(rf.body.error.code, 'signed_in_elsewhere');
    // new device fine; only one active device
    assert.equal((await get('/users/me', fresh.body)).status, 200);
    const devices = await get('/auth/devices', fresh.body);
    assert.equal(devices.body.devices.length, 1);
    assert.equal(devices.body.devices[0].current, true);
    // refreshing the new device doesn't sign anything out
    const r2 = await post('/auth/refresh', { refreshToken: fresh.body.refreshToken });
    assert.equal(r2.status, 200);
    assert.equal((await get('/users/me', r2.body)).status, 200);
  });

  test('an older rotated token of the replaced device also gets signed_in_elsewhere', async () => {
    const u = await signup(s);
    const rotated = await post('/auth/refresh', { refreshToken: u.refreshToken });
    assert.equal(rotated.status, 200);
    await login(u.username, PASSWORD);
    for (const t of [u.refreshToken, rotated.body.refreshToken]) {
      const r = await post('/auth/refresh', { refreshToken: t });
      assert.equal(r.status, 401);
      assert.equal(r.body.error.code, 'signed_in_elsewhere');
    }
  });

  test('OTP and Google sign-ins replace the previous device too', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const otp = await post('/auth/otp/verify', { identifier: u.email, code: s.mailer.lastCode(u.email) });
    assert.equal(otp.status, 200);
    assert.equal((await post('/auth/refresh', { refreshToken: u.refreshToken })).body.error.code, 'signed_in_elsewhere');
    const g = await google({ sub: `g-${uniq()}`, email: u.email }); // the OTP login verified the email → links
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.equal((await post('/auth/refresh', { refreshToken: otp.body.refreshToken })).body.error.code, 'signed_in_elsewhere');
  });

  test('a new identity key after the new device signs in tells contacts (keys:changed)', async () => {
    const a = await signup(s);
    const b = await signup(s);
    await post('/chats/direct', { userId: b.id }, a);
    const key = () => Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256))).toString('base64');
    const bundle = (identityKey: string) => ({ registrationId: 7, identityKey, signedPreKey: { keyId: 1, publicKey: key(), signature: Buffer.alloc(64, 1).toString('base64') }, oneTimePreKeys: [] });
    assert.equal((await post('/keys/bundle', bundle(key()), a)).status, 200);
    const bSock = await connect(s, b);
    const changed = waitFor<{ userId: string }>(bSock, 'keys:changed', (p) => p.userId === a.id);
    const newDevice = (await login(a.email, PASSWORD)).body;
    const up = await post('/keys/bundle', { ...bundle(key()), replace: true }, newDevice);
    assert.equal(up.status, 200);
    assert.equal(up.body.identityChanged, true);
    await changed;
    bSock.close();
  });
});

/* ------------------------------------------------------------------ */
describe('email verification after signup', { timeout: 30_000 }, () => {
  test('signup emails a code; verifying it marks the email verified', async () => {
    const u = await signup(s);
    const me = await get('/users/me', u);
    assert.equal(me.body.emailVerified, false);
    const code = s.mailer.lastCode(u.email);
    assert.ok(code, 'verification code emailed at signup');
    assert.equal((await post('/auth/email/verify', { code: code === '111111' ? '222222' : '111111' }, u)).status, 401);
    const ok = await post('/auth/email/verify', { code }, u);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.emailVerified, true);
    const again = await post('/auth/email/verify/request', {}, u);
    assert.equal(again.body.alreadyVerified, true);
  });
});

/* ------------------------------------------------------------------ */
describe('Settings › Account › Sign-in methods', { timeout: 60_000 }, () => {
  test('methods lists name, username, email (+verified), mobile, password, Google and this device', async () => {
    const u = await signup(s);
    const r = await get('/auth/methods', u);
    assert.equal(r.status, 200);
    assert.equal(r.body.username, u.username);
    assert.equal(r.body.email, u.email);
    assert.equal(r.body.emailVerified, false);
    assert.equal(r.body.mobile, u.mobile);
    assert.equal(r.body.hasPassword, true);
    assert.equal(r.body.googleLinked, false);
    assert.equal(r.body.device.id, u.deviceId);
    assert.equal(r.body.device.platform, 'android');
  });

  test('Google-only user sets a password with an emailed code, then logs in with it', async () => {
    const email = `gonly.${uniq()}@gmail.com`;
    const g = (await google({ sub: `g-${uniq()}`, email })).body;
    assert.equal((await post('/auth/password/set', { newPassword: NEW_PW }, g)).status, 400, 'needs proof');
    await post('/auth/password/code', {}, g);
    const set = await post('/auth/password/set', { newPassword: NEW_PW, code: s.mailer.lastCode(email) }, g);
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.equal(set.body.user.hasPassword, true);
    assert.equal((await get('/users/me', g)).status, 200, 'this device stays signed in');
    assert.equal((await login(email, NEW_PW)).status, 200);
  });

  test('change password needs the current one (wrong → refused, nothing changes)', async () => {
    const u = await signup(s);
    const bad = await post('/auth/password/set', { newPassword: NEW_PW, currentPassword: 'Nope#12345' }, u);
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.code, 'invalid_password');
    assert.equal((await post('/auth/password/set', { newPassword: 'weak', currentPassword: PASSWORD }, u)).status, 400);
    const ok = await post('/auth/password/set', { newPassword: NEW_PW, currentPassword: PASSWORD }, u);
    assert.equal(ok.status, 200);
    assert.equal((await login(u.email, PASSWORD)).status, 401);
    assert.equal((await login(u.email, NEW_PW)).status, 200);
  });

  test('username and mobile changes are normalised and unique', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const taken = await s.api.put('/api/v1/auth/username').set(auth(a)).send({ username: `@${b.username.toUpperCase()}` });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error.code, 'username_taken');
    const name = `fresh_${uniq()}`.slice(0, 20);
    const ok = await s.api.put('/api/v1/auth/username').set(auth(a)).send({ username: `@${name.toUpperCase()}` });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.username, name);

    const dup = await s.api.put('/api/v1/auth/mobile').set(auth(a)).send({ mobile: b.mobile.replace('+91', '0091 ') });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'mobile_taken');
    const m = await s.api.put('/api/v1/auth/mobile').set(auth(a)).send({ mobile: '(+91) 97000-12345' });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    assert.equal(m.body.user.mobile, '+919700012345');
    assert.equal((await s.api.put('/api/v1/auth/mobile').set(auth(a)).send({ mobile: '0000000000' })).status, 400);
  });

  test('link Google from Settings: only the Google account with the same email', async () => {
    const u = await signup(s);
    const other = await post('/auth/methods/google', { idToken: gToken({ sub: `g-${uniq()}`, email: `else.${uniq()}@gmail.com` }) }, u);
    assert.equal(other.status, 409);
    assert.equal(other.body.error.code, 'google_email_mismatch');
    const ok = await post('/auth/methods/google', { idToken: gToken({ sub: `g-${uniq()}`, email: u.email }) }, u);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.googleLinked, true);
    assert.equal(ok.body.user.emailVerified, true);
  });
});
