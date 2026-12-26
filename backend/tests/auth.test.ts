/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { sql } from 'drizzle-orm';
import { CONSENT, PASSWORD, auth, connect, signup, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });

const codeFor = (email: string) => {
  const c = s.mailer.lastCode(email);
  assert.ok(c, `no OTP email for ${email}`);
  return c!;
};

describe('signup', { timeout: 20_000 }, () => {
  test('creates the account with a normalised mobile and returns a session', async () => {
    const res = await s.api.post('/api/v1/auth/signup').send({
      name: '  Aarav  Shah ', username: 'Aarav.Shah', email: 'Aarav@Example.com', mobile: '98765 43210', password: PASSWORD, consent: CONSENT,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.user.name, 'Aarav Shah');
    assert.equal(res.body.user.username, 'aarav.shah');
    assert.equal(res.body.user.email, 'aarav@example.com');
    assert.equal(res.body.user.mobile, '+919876543210'); // E.164 using DEFAULT_COUNTRY=IN
    assert.ok(res.body.accessToken && res.body.refreshToken && res.body.deviceId);
    assert.equal(res.body.user.passwordHash, undefined);
  });

  test('rejects duplicates field by field', async () => {
    const base = { name: 'Dup', username: 'dup_user', email: 'dup@example.com', mobile: '+919811111111', password: PASSWORD, consent: CONSENT };
    assert.equal((await s.api.post('/api/v1/auth/signup').send(base)).status, 201);
    const u = await s.api.post('/api/v1/auth/signup').send({ ...base, email: 'x1@example.com', mobile: '+919811111112' });
    assert.equal(u.status, 409);
    assert.equal(u.body.error.code, 'username_taken');
    const e = await s.api.post('/api/v1/auth/signup').send({ ...base, username: 'dup_2', email: 'DUP@example.com', mobile: '+919811111113' });
    assert.equal(e.body.error.code, 'email_taken');
    const m = await s.api.post('/api/v1/auth/signup').send({ ...base, username: 'dup_3', email: 'x3@example.com', mobile: '9811111111' });
    assert.equal(m.body.error.code, 'mobile_taken');
  });

  test('validates input (weak password, bad email, bad mobile)', async () => {
    const res = await s.api.post('/api/v1/auth/signup').send({ name: 'X', username: 'ok_name', email: 'nope', mobile: '12', password: 'password' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_failed');
    assert.ok(res.body.error.details.fields.email);
    assert.ok(res.body.error.details.fields.password);
  });

  test('availability check', async () => {
    const u = await signup(s);
    const res = await s.api.get('/api/v1/auth/availability').query({ username: u.username, email: 'free@example.com' });
    assert.equal(res.body.username, false);
    assert.equal(res.body.email, true);
  });
});

describe('login', { timeout: 20_000 }, () => {
  test('with username, email or mobile + password', async () => {
    const u = await signup(s);
    for (const identifier of [u.username, u.email.toUpperCase(), u.mobile, u.mobile.replace('+91', '')]) {
      const res = await s.api.post('/api/v1/auth/login').send({ identifier, password: u.password });
      assert.equal(res.status, 200, `${identifier}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.user.id, u.id);
    }
  });

  test('wrong password and unknown user give the same error', async () => {
    const u = await signup(s);
    const a = await s.api.post('/api/v1/auth/login').send({ identifier: u.username, password: 'Wrong#Pass99' });
    const b = await s.api.post('/api/v1/auth/login').send({ identifier: 'nobody_here', password: 'Wrong#Pass99' });
    assert.equal(a.status, 401);
    assert.deepEqual(a.body, b.body);
  });

  test('email OTP login (by mobile identifier) — code goes to the registered email', async () => {
    const u = await signup(s);
    const r = await s.api.post('/api/v1/auth/otp/request').send({ identifier: u.mobile });
    assert.equal(r.status, 200);
    const code = codeFor(u.email);
    const bad = await s.api.post('/api/v1/auth/otp/verify').send({ identifier: u.mobile, code: code === '000000' ? '111111' : '000000' });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.code, 'invalid_code');
    const ok = await s.api.post('/api/v1/auth/otp/verify').send({ identifier: u.mobile, code });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.user.id, u.id);
    // single use
    const again = await s.api.post('/api/v1/auth/otp/verify').send({ identifier: u.mobile, code });
    assert.equal(again.status, 401);
  });

  test('OTP request does not reveal whether an account exists', async () => {
    const before = s.mailer.outbox.length;
    const r = await s.api.post('/api/v1/auth/otp/request').send({ identifier: 'ghost@example.com' });
    assert.equal(r.status, 200);
    assert.equal(s.mailer.outbox.length, before);
  });

  test('OTP locks after too many wrong attempts', async () => {
    const u = await signup(s);
    await s.api.post('/api/v1/auth/otp/request').send({ identifier: u.email });
    const code = codeFor(u.email);
    const wrong = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) await s.api.post('/api/v1/auth/otp/verify').send({ identifier: u.email, code: wrong });
    const res = await s.api.post('/api/v1/auth/otp/verify').send({ identifier: u.email, code });
    assert.equal(res.status, 401, 'correct code must not work after the attempt limit');
  });
});

describe('forgot password', { timeout: 20_000 }, () => {
  test('email OTP → reset token → new password; old sessions are revoked', async () => {
    const u = await signup(s);
    const sock = await connect(s, u);
    const revoked = waitFor(sock, 'session:revoked');
    await s.api.post('/api/v1/auth/password/forgot').send({ identifier: u.username });
    const code = codeFor(u.email);
    const v = await s.api.post('/api/v1/auth/password/verify').send({ identifier: u.username, code });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const r = await s.api.post('/api/v1/auth/password/reset').send({ resetToken: v.body.resetToken, newPassword: 'Moonlight#2027' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.accessToken);
    await revoked;
    sock.close();

    assert.equal((await s.api.get('/api/v1/users/me').set(auth(u))).status, 401);
    assert.equal((await s.api.post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken })).status, 401);
    assert.equal((await s.api.post('/api/v1/auth/login').send({ identifier: u.email, password: u.password })).status, 401);
    assert.equal((await s.api.post('/api/v1/auth/login').send({ identifier: u.email, password: 'Moonlight#2027' })).status, 200);
    // the reset token is single-use
    const again = await s.api.post('/api/v1/auth/password/reset').send({ resetToken: v.body.resetToken, newPassword: 'Another#2028x' });
    assert.equal(again.status, 401);
  });
});

describe('persistent sessions', { timeout: 45_000 }, () => {
  test('refresh rotates the token, keeps the device, and the old token gets a grace window', async () => {
    const u = await signup(s);
    const r1 = await s.api.post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.notEqual(r1.body.refreshToken, u.refreshToken);
    assert.equal(r1.body.deviceId, u.deviceId);
    assert.equal(r1.body.user.id, u.id);
    // a parallel request that raced with the rotation still succeeds (no surprise logout)
    const raced = await s.api.post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken });
    assert.equal(raced.status, 200);
    assert.equal((await s.api.get('/api/v1/users/me').set(auth(r1.body))).status, 200);
  });

  test('refresh token reuse after the grace window revokes the device (theft detection)', async () => {
    const u = await signup(s);
    const r1 = await s.api.post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken });
    // age the rotated token beyond the grace window
    await s.ctx.db.execute(sql`update sessions set rotated_at = now() - interval '5 minutes' where family_id = ${u.deviceId} and rotated_at is not null`);
    const reuse = await s.api.post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken });
    assert.equal(reuse.status, 401);
    const legit = await s.api.post('/api/v1/auth/refresh').send({ refreshToken: r1.body.refreshToken });
    assert.equal(legit.status, 401, 'whole family is revoked');
  });

  test('logout revokes this device; access token and refresh token stop working immediately', async () => {
    const u = await signup(s);
    const sock = await connect(s, u);
    const revoked = waitFor(sock, 'session:revoked');
    assert.equal((await s.api.post('/api/v1/auth/logout').send({ refreshToken: u.refreshToken })).status, 204);
    await revoked;
    sock.close();
    assert.equal((await s.api.get('/api/v1/users/me').set(auth(u))).status, 401);
    assert.equal((await s.api.post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken })).status, 401);
    // logging in again is a fresh, single device
    const again = (await s.api.post('/api/v1/auth/login').send({ identifier: u.username, password: u.password })).body;
    const devices = await s.api.get('/api/v1/auth/devices').set(auth(again));
    assert.equal(devices.body.devices.length, 1);
  });

  test('sessions never expire on their own: expired access token → refresh works', async () => {
    const short = await startTestServer({ ACCESS_TOKEN_TTL_SECONDS: '60' });
    try {
      const u = await signup(short);
      const jwt = await import('jsonwebtoken');
      const expired = jwt.default.sign({ did: u.deviceId, tv: 0 }, short.ctx.config.jwt.accessSecret, { subject: u.id, expiresIn: -10, issuer: 'pingup', audience: 'pingup-app' });
      const res = await short.api.get('/api/v1/users/me').set({ Authorization: `Bearer ${expired}` });
      assert.equal(res.status, 401);
      assert.ok(['token_expired', 'invalid_token'].includes(res.body.error.code));
      const r = await short.api.post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken });
      assert.equal(r.status, 200);
    } finally {
      await short.close();
    }
  });

  test('socket rejects missing / bad tokens', async () => {
    await assert.rejects(connect(s, { accessToken: 'garbage' }));
    await sleep(10);
  });
});

describe('change email', { timeout: 20_000 }, () => {
  test('a code goes to the new address; only that code + address changes it; old inbox is told', async () => {
    const u = await signup(s);
    const other = await signup(s);
    const next = `new.${u.username}@example.com`;
    // taken / unchanged addresses are refused up front
    const taken = await s.api.post('/api/v1/auth/email/change/request').set(auth(u)).send({ email: other.email });
    assert.equal(taken.body.error.code, 'email_taken');
    const same = await s.api.post('/api/v1/auth/email/change/request').set(auth(u)).send({ email: u.email.toUpperCase() });
    assert.equal(same.body.error.code, 'same_email');

    // being signed in isn't enough: no proof, or a wrong password, sends nothing to the new address
    const change = (proof: object) => s.api.post('/api/v1/auth/email/change/request').set(auth(u)).send({ email: next, ...proof });
    const none = await change({});
    assert.equal(none.status, 403);
    assert.equal(none.body.error.code, 'proof_required');
    assert.equal((await change({ currentPassword: 'Wrong-pass-123' })).body.error.code, 'invalid_password');
    assert.equal((await change({ currentPassword: PASSWORD, currentCode: '123456' })).status, 400);
    assert.equal(s.mailer.lastCode(next), undefined);

    const req = await change({ currentPassword: PASSWORD });
    assert.equal(req.status, 200, JSON.stringify(req.body));
    assert.equal(req.body.sent, true);
    const code = codeFor(next); // emailed to the NEW address
    // the code is bound to that address: it can't switch to another one
    const elsewhere = await s.api.post('/api/v1/auth/email/change').set(auth(u)).send({ email: `x.${next}`, code });
    assert.equal(elsewhere.status, 401);
    const before = s.mailer.outbox.length;
    const ok = await s.api.post('/api/v1/auth/email/change').set(auth(u)).send({ email: next, code });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.user.email, next);
    assert.equal(ok.body.user.emailVerified, true);
    for (let i = 0; i < 40 && s.mailer.outbox.length <= before; i++) await sleep(25);
    assert.ok(s.mailer.outbox.slice(before).some((m) => m.to === u.email && /email was changed/i.test(m.subject)), 'old address notified');
    // single use
    const again = await s.api.post('/api/v1/auth/email/change').set(auth(u)).send({ email: next, code });
    assert.ok(again.status === 400 || again.status === 401);
    // can log in with the new address
    const login = await s.api.post('/api/v1/auth/login').send({ identifier: next, password: PASSWORD });
    assert.equal(login.status, 200, JSON.stringify(login.body));
  });
});

describe('change email without the password', { timeout: 20_000 }, () => {
  test('a code to the current address proves it, once', async () => {
    const u = await signup(s);
    const next = `code.${u.username}@example.com`;
    const change = (currentCode: string) => s.api.post('/api/v1/auth/email/change/request').set(auth(u)).send({ email: next, currentCode });
    assert.equal((await s.api.post('/api/v1/auth/email/change/code').set(auth(u)).send({})).body.sent, true);
    const proof = codeFor(u.email);
    assert.equal((await change(proof === '000000' ? '111111' : '000000')).status, 401);
    assert.equal((await change(proof)).status, 200);
    assert.equal((await change(proof)).status, 401, 'single use');
    const ok = await s.api.post('/api/v1/auth/email/change').set(auth(u)).send({ email: next, code: codeFor(next) });
    assert.equal(ok.body.user.email, next, JSON.stringify(ok.body));
  });
});

describe('usernames are one per person', { timeout: 20_000 }, () => {
  test('case / @ / spaces never make a second account with the same username', async () => {
    const a = await signup(s);
    const b = await signup(s);
    for (const variant of [a.username.toUpperCase(), `@${a.username}`, `  ${a.username} `]) {
      const su = await s.api.post('/api/v1/auth/signup').send({
        name: 'Copy', username: variant, email: `copy.${Math.random().toString(36).slice(2, 8)}@example.com`, mobile: `+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, password: PASSWORD, consent: CONSENT,
      });
      assert.equal(su.body.error?.code, 'username_taken', `signup with "${variant}"`);
      const ch = await s.api.put('/api/v1/auth/username').set(auth(b)).send({ username: variant });
      assert.equal(ch.body.error?.code, 'username_taken', `change to "${variant}"`);
    }
    const avail = await s.api.get('/api/v1/auth/availability').query({ username: a.username.toUpperCase() });
    assert.equal(avail.body.username, false);
  });

  test('reserved names (and anything with “pingup”) can’t be taken', async () => {
    const u = await signup(s);
    for (const name of ['admin', 'Support', 'ping.up', 'pingup_official', 'real.pingup', 'vaanio', 'vaanio_official', 'real.va_anio']) {
      const r = await s.api.put('/api/v1/auth/username').set(auth(u)).send({ username: name });
      assert.equal(r.status, 400, `${name}: ${JSON.stringify(r.body)}`);
      const a = await s.api.get('/api/v1/auth/availability').query({ username: name });
      assert.notEqual(a.body.username, true, name);
    }
  });

  test('the database itself refuses a mixed-case or duplicate username', async () => {
    const u = await signup(s);
    await assert.rejects(s.ctx.db.execute(sql`update users set username = ${u.username.toUpperCase()} where id = ${u.id}`));
    const other = await signup(s);
    await assert.rejects(s.ctx.db.execute(sql`update users set username = ${u.username} where id = ${other.id}`));
  });
});

describe('mobile numbers are Indian (+91) only for now', { timeout: 20_000 }, () => {
  test('signup and change refuse other countries and landlines', async () => {
    const u = await signup(s);
    for (const mobile of ['+15555550100', '+447911123456', '+91 22 2345 6789', '55555 12345']) {
      const r = await s.api.put('/api/v1/auth/mobile').set(auth(u)).send({ mobile });
      assert.equal(r.status, 400, `${mobile}: ${JSON.stringify(r.body)}`);
    }
    const ok = await s.api.put('/api/v1/auth/mobile').set(auth(u)).send({ mobile: '98123 45678' });
    assert.ok(ok.status === 200 || ok.body.error?.code === 'mobile_taken', JSON.stringify(ok.body));
  });
});
