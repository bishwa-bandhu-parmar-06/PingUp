/** Authentication hardening: duplicate accounts, Google linking, lockout, email OTP and password reset. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import jwt from 'jsonwebtoken';
import { otps, users } from '../src/db/schema.js';
import type { GoogleIdentity, GoogleVerifier } from '../src/services/google.service.js';
import { LoginGuard } from '../src/services/loginGuard.js';
import { AppError } from '../src/utils/errors.js';
import { CONSENT, PASSWORD, auth, signup, startTestServer, type TestServer } from './helpers.js';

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
/** a random valid Indian mobile, 10 national digits */
const national = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const ACCESS_SECRET = 'test-access-secret-0123456789abcdef0123456789';
const NEW_PW = 'Moonlight#2027';

let s: TestServer;
before(async () => {
  s = await startTestServer({}, { google: stub });
});
after(async () => {
  await s.close();
});
const api = () => s.api;
const post = (path: string, body: unknown) => api().post(`/api/v1${path}`).send(body as object);
const google = (g: Partial<GoogleIdentity>) => post('/auth/google', { idToken: gToken(g), device: { name: 'Pixel', platform: 'android' } });
const login = (identifier: string, password: string) => post('/auth/login', { identifier, password });
const signupBody = (over: Record<string, string> = {}) => ({
  name: 'Edge Case',
  username: `edge_${uniq()}`.slice(0, 24),
  email: `edge.${uniq()}@example.com`,
  mobile: `+91${national()}`,
  password: PASSWORD,
  consent: CONSENT,
  ...over,
});
/** OTP login: request + verify with the emailed code */
async function otpLogin(server: TestServer, identifier: string, email: string) {
  await server.api.post('/api/v1/auth/otp/request').send({ identifier });
  return server.api.post('/api/v1/auth/otp/verify').send({ identifier, code: server.mailer.lastCode(email) });
}
const wrongCode = (code?: string) => (code === '000000' ? '111111' : '000000');

/* ------------------------------------------------------------------ */
describe('duplicate accounts', { timeout: 30_000 }, () => {
  test('email is unique case-insensitively and after trimming', async () => {
    const local = `dup.${uniq()}`;
    const first = await post('/auth/signup', signupBody({ email: `  ${local.toUpperCase()}@Example.COM ` }));
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.user.email, `${local}@example.com`, 'stored lower-case and trimmed');
    for (const email of [`${local}@example.com`, `${local.toUpperCase()}@EXAMPLE.COM`, ` ${local}@example.com`]) {
      const r = await post('/auth/signup', signupBody({ email }));
      assert.equal(r.status, 409, email);
      assert.equal(r.body.error.code, 'email_taken');
      assert.equal(r.body.error.details.field, 'email');
      assert.ok(!JSON.stringify(r.body).includes(first.body.user.id), 'no account data in the error');
    }
  });

  test('mobile is unique across every way of writing it', async () => {
    const nat = national();
    const first = await post('/auth/signup', signupBody({ mobile: `+91${nat}` }));
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const spaced = `${nat.slice(0, 5)} ${nat.slice(5)}`;
    for (const mobile of [nat, spaced, `+91 ${spaced}`, `+91-${nat.slice(0, 5)}-${nat.slice(5)}`, `0${nat}`, `0091${nat}`, `(+91) ${nat}`]) {
      const r = await post('/auth/signup', signupBody({ mobile }));
      assert.equal(r.status, 409, `${mobile}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error.code, 'mobile_taken', mobile);
    }
    const avail = await api().get('/api/v1/auth/availability').query({ mobile: nat });
    assert.equal(avail.body.mobile, false);
  });

  test('username is unique case-insensitively, with or without @', async () => {
    const name = `dupuser_${uniq()}`.slice(0, 20);
    assert.equal((await post('/auth/signup', signupBody({ username: name }))).status, 201);
    for (const username of [name.toUpperCase(), `@${name}`]) {
      const r = await post('/auth/signup', signupBody({ username }));
      assert.equal(r.status, 409);
      assert.equal(r.body.error.code, 'username_taken');
    }
  });

  test('concurrent signups with the same email or mobile: exactly one wins, the rest get a clean 409', async () => {
    const email = `race.${uniq()}@example.com`;
    const byEmail = await Promise.all(Array.from({ length: 5 }, (_, i) => post('/auth/signup', signupBody({ email: i % 2 ? email.toUpperCase() : email }))));
    assert.deepEqual(byEmail.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
    for (const r of byEmail.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'email_taken');

    const nat = national();
    const byMobile = await Promise.all([nat, `+91${nat}`, `0${nat}`].map((mobile) => post('/auth/signup', signupBody({ mobile }))));
    assert.deepEqual(byMobile.map((r) => r.status).sort(), [201, 409, 409]);
    for (const r of byMobile.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'mobile_taken');
    const rows = await s.ctx.db.select({ id: users.id }).from(users).where(eq(users.mobile, `+91${nat}`));
    assert.equal(rows.length, 1);
  });
});

/* ------------------------------------------------------------------ */
describe('email signup ↔ Google linking', { timeout: 30_000 }, () => {
  test('unproven email+password account: Google is NOT auto-linked; proof by emailed code links it and kills the old password (pre-account takeover)', async () => {
    // someone signs up with an address they may not own…
    const squatter = await signup(s);
    // …then the real owner (Google-verified) taps "Continue with Google": refused until they prove the account
    const sub = `g-owner-${uniq()}`;
    const r = await google({ sub, email: squatter.email.toUpperCase(), name: 'Real Owner' });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error.code, 'google_link_requires_verification');
    assert.equal(r.body.accessToken, undefined, 'no session handed out');
    const [before] = await s.ctx.db.select({ googleId: users.googleId, pw: users.passwordHash }).from(users).where(eq(users.id, squatter.id));
    assert.equal(before.googleId, null, 'nothing linked yet');
    assert.ok(before.pw, 'password untouched until proof');

    // the inbox owner proves it with an emailed login code → linked; the squatter's password and sessions die
    await post('/auth/otp/request', { identifier: squatter.email });
    const linked = await post('/auth/google/link', { idToken: gToken({ sub, email: squatter.email }), code: s.mailer.lastCode(squatter.email) });
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.equal(linked.body.user.id, squatter.id, 'same account, no duplicate');
    assert.equal(linked.body.passwordRemoved, true);
    assert.equal(linked.body.user.hasPassword, false);
    assert.equal(linked.body.user.emailVerified, true);
    const pw = await login(squatter.email, squatter.password);
    assert.equal(pw.status, 401);
    assert.equal(pw.body.error.code, 'invalid_credentials');
    assert.equal((await api().get('/api/v1/users/me').set(auth(squatter))).status, 401);
    assert.equal((await post('/auth/refresh', { refreshToken: squatter.refreshToken })).status, 401);
    // Google keeps working next time (now both sides are verified)
    const again = await google({ sub, email: squatter.email });
    assert.equal(again.status, 200);
    assert.equal(again.body.passwordRemoved, false);
    const rows = await s.ctx.db.select({ id: users.id }).from(users).where(eq(users.email, squatter.email));
    assert.equal(rows.length, 1);
  });

  test('unverified account: linking Google with its password keeps the password; a wrong password or code links nothing', async () => {
    const u = await signup(s);
    const sub = `g-pw-${uniq()}`;
    assert.equal((await google({ sub, email: u.email })).status, 409);
    const bad = await post('/auth/google/link', { idToken: gToken({ sub, email: u.email }), password: 'Wrong#Password1' });
    assert.equal(bad.status, 401);
    assert.deepEqual(bad.body.error, { code: 'invalid_credentials', message: 'Invalid credentials' });
    const badCode = await post('/auth/google/link', { idToken: gToken({ sub, email: u.email }), code: '000000' });
    assert.equal(badCode.status, 401);
    const [row] = await s.ctx.db.select({ googleId: users.googleId }).from(users).where(eq(users.id, u.id));
    assert.equal(row.googleId, null);
    // both proofs at once is a validation error
    assert.equal((await post('/auth/google/link', { idToken: gToken({ sub, email: u.email }), password: PASSWORD, code: '123456' })).status, 400);

    const ok = await post('/auth/google/link', { idToken: gToken({ sub, email: u.email }), password: PASSWORD });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.passwordRemoved, false);
    assert.equal(ok.body.user.googleLinked, true);
    assert.equal(ok.body.user.emailVerified, true);
    assert.equal((await login(u.email, PASSWORD)).status, 200, 'password still works');
    assert.equal((await google({ sub, email: u.email })).status, 200);
  });

  test('Google email_verified=false never links or logs into an existing account', async () => {
    const u = await signup(s);
    const r = await google({ sub: `g-unv-${uniq()}`, email: u.email, emailVerified: false });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'google_email_unverified');
    const [row] = await s.ctx.db.select({ googleId: users.googleId, pw: users.passwordHash }).from(users).where(eq(users.id, u.id));
    assert.equal(row.googleId, null);
    assert.ok(row.pw, 'password untouched');
    assert.equal((await login(u.email, u.password)).status, 200);
  });

  test('Google first, then email signup / password login / forgot password', async () => {
    const email = `gfirst.${uniq()}@gmail.com`;
    const sub = `g-first-${uniq()}`;
    const g = await google({ sub, email, name: 'Google First' });
    assert.equal(g.status, 201);
    assert.equal(g.body.user.hasPassword, false);
    // signing up again with that email (any case) is refused with a helpful, non-leaky message
    const dup = await post('/auth/signup', signupBody({ email: email.toUpperCase() }));
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'email_taken');
    assert.match(dup.body.error.message, /Google|reset/i);
    // no password yet → the same generic error as a wrong password
    const pw = await login(email, 'Anything#2026');
    assert.equal(pw.status, 401);
    assert.equal(pw.body.error.code, 'invalid_credentials');
    // "Forgot password" sets a first password
    await post('/auth/password/forgot', { identifier: email });
    const v = await post('/auth/password/verify', { identifier: email, code: s.mailer.lastCode(email) });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const reset = await post('/auth/password/reset', { resetToken: v.body.resetToken, newPassword: NEW_PW });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.user.hasPassword, true);
    assert.equal(reset.body.user.id, g.body.user.id);
    assert.equal((await login(email, NEW_PW)).status, 200);
    // Google still signs in to the same account after the password was added
    const back = await google({ sub, email });
    assert.equal(back.status, 200);
    assert.equal(back.body.user.id, g.body.user.id);
    assert.equal(back.body.passwordRemoved, false);
    assert.equal((await login(email, NEW_PW)).status, 200, 'and the new password survives it');
  });
});

/* ------------------------------------------------------------------ */
describe('password login', { timeout: 30_000 }, () => {
  test('email (any case / spaces), mobile (any format) and username all log in', async () => {
    const u = await signup(s);
    const nat = u.mobile.slice(3);
    for (const identifier of [u.email, ` ${u.email.toUpperCase()} `, u.mobile, nat, `0${nat}`, `+91 ${nat.slice(0, 5)} ${nat.slice(5)}`, u.username, `@${u.username.toUpperCase()}`]) {
      const r = await login(identifier, PASSWORD);
      assert.equal(r.status, 200, `${identifier}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.user.id, u.id);
    }
  });

  test('wrong password, wrong case, unknown and malformed identifiers all get the same answer', async () => {
    const u = await signup(s);
    const answers = await Promise.all([
      login(u.email, 'Wrong#Password1'),
      login(u.email, PASSWORD.toLowerCase()),
      login(u.email, PASSWORD.toUpperCase()),
      login(u.email, ` ${PASSWORD}`),
      login(`nobody.${uniq()}@example.com`, PASSWORD),
      login(`+91${national()}`, PASSWORD),
      login(`ghost_${uniq()}`.slice(0, 20), PASSWORD),
      login('not-an-email@', PASSWORD),
      login('12345', PASSWORD),
    ]);
    for (const r of answers) {
      assert.equal(r.status, 401, JSON.stringify(r.body));
      assert.deepEqual(r.body.error, { code: 'invalid_credentials', message: 'Invalid credentials' });
    }
  });

  test('empty / whitespace input is a validation error, not a lookup', async () => {
    for (const body of [{ identifier: '', password: PASSWORD }, { identifier: '   ', password: PASSWORD }, { identifier: 'someone', password: '' }, {}]) {
      const r = await post('/auth/login', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error.code, 'validation_failed');
    }
  });

  test('passwords are stored as argon2id hashes, never in clear', async () => {
    const u = await signup(s);
    const [row] = await s.ctx.db.select({ pw: users.passwordHash }).from(users).where(eq(users.id, u.id));
    assert.match(row.pw ?? '', /^\$argon2id\$/);
    assert.ok(!row.pw?.includes(PASSWORD));
  });
});

describe('per-account lockout', { timeout: 60_000 }, () => {
  let t: TestServer;
  before(async () => {
    t = await startTestServer({ LOGIN_MAX_FAILURES: '3', LOGIN_LOCKOUT_MINUTES: '15' });
  });
  after(async () => {
    await t.close();
  });

  test('locks the identifier after N failures — even for the right password — across spellings', async () => {
    const u = await signup(t);
    const bad = () => t.api.post('/api/v1/auth/login').send({ identifier: u.email, password: 'Wrong#Password1' });
    assert.equal((await bad()).status, 401);
    assert.equal((await bad()).status, 401);
    const third = await bad();
    assert.equal(third.status, 429);
    assert.equal(third.body.error.code, 'too_many_attempts');
    assert.ok(third.body.error.details.retryAfterSeconds > 0);
    // the right password doesn't get through while locked, whatever the spelling of the email
    const right = await t.api.post('/api/v1/auth/login').send({ identifier: u.email.toUpperCase(), password: PASSWORD });
    assert.equal(right.status, 429);
    // other ways in keep working: a different identifier of the same account, and email OTP
    assert.equal((await t.api.post('/api/v1/auth/login').send({ identifier: u.username, password: PASSWORD })).status, 200);
    assert.equal((await otpLogin(t, u.email, u.email)).status, 200);
  });

  test('an unknown identifier locks exactly like a real one (no existence oracle)', async () => {
    const ghost = `ghost.${uniq()}@example.com`;
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await t.api.post('/api/v1/auth/login').send({ identifier: ghost, password: 'Wrong#Password1' })).status);
    assert.deepEqual(statuses, [401, 401, 429, 429]);
  });

  test('a successful login resets the counter; a password reset lifts a lock', async () => {
    const u = await signup(t);
    const bad = () => t.api.post('/api/v1/auth/login').send({ identifier: u.email, password: 'Wrong#Password1' });
    await bad();
    await bad();
    assert.equal((await t.api.post('/api/v1/auth/login').send({ identifier: u.email, password: PASSWORD })).status, 200);
    await bad();
    await bad();
    assert.equal((await bad()).status, 429, 'counter restarted after the success, locks on the 3rd new failure');

    await t.api.post('/api/v1/auth/password/forgot').send({ identifier: u.email });
    const v = await t.api.post('/api/v1/auth/password/verify').send({ identifier: u.email, code: t.mailer.lastCode(u.email) });
    assert.equal((await t.api.post('/api/v1/auth/password/reset').send({ resetToken: v.body.resetToken, newPassword: NEW_PW })).status, 200);
    assert.equal((await t.api.post('/api/v1/auth/login').send({ identifier: u.email, password: NEW_PW })).status, 200);
  });

  test('LoginGuard: lock expires after the lockout window', () => {
    let clock = 1_000_000;
    const g = new LoginGuard({ maxFailures: 2, lockoutMs: 60_000, now: () => clock });
    assert.equal(g.fail('k'), 0);
    assert.equal(g.fail('k'), 60);
    assert.equal(g.lockedFor('k'), 60);
    clock += 30_000;
    assert.equal(g.lockedFor('k'), 30);
    clock += 30_001;
    assert.equal(g.lockedFor('k'), 0);
    assert.equal(g.fail('k'), 0, 'fresh window after the lock');
    clock += 61_000;
    assert.equal(g.fail('k'), 0, 'old failures outside the window are forgotten');
    assert.equal(g.lockedFor('other'), 0);
  });

  test('LoginGuard: a lockout survives a restart, stored under a hash (never the identifier)', () => {
    const clock = 2_000_000;
    const saved = new Map<string, { failures: number; firstAt: number; lockedUntil: number }>();
    const g = new LoginGuard({ maxFailures: 2, lockoutMs: 60_000, now: () => clock });
    g.onChange = (hash, e) => (e ? saved.set(hash, e) : saved.delete(hash));
    g.fail('alice@example.com');
    g.fail('alice@example.com');
    assert.equal(saved.size, 1);
    assert.ok(![...saved.keys()].some((k) => k.includes('alice')), 'identifier is hashed');

    const restarted = new LoginGuard({ maxFailures: 2, lockoutMs: 60_000, now: () => clock + 10_000 });
    restarted.hydrate([...saved].map(([hash, entry]) => ({ hash, entry })));
    assert.equal(restarted.lockedFor('alice@example.com'), 50, 'still locked after the restart');

    restarted.onChange = (hash, e) => (e ? saved.set(hash, e) : saved.delete(hash));
    restarted.clear('alice@example.com');
    assert.equal(saved.size, 0, 'a successful login forgets the saved row');
  });
});

/* ------------------------------------------------------------------ */
describe('email OTP', { timeout: 60_000 }, () => {
  test('valid code logs in once; reusing it fails', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const code = s.mailer.lastCode(u.email)!;
    const ok = await post('/auth/otp/verify', { identifier: u.email, code });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.id, u.id);
    const reuse = await post('/auth/otp/verify', { identifier: u.email, code });
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.error.code, 'invalid_code');
  });

  test('wrong code counts down attemptsLeft', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const code = s.mailer.lastCode(u.email);
    const r1 = await post('/auth/otp/verify', { identifier: u.email, code: wrongCode(code) });
    assert.equal(r1.status, 401);
    assert.equal(r1.body.error.details.attemptsLeft, 4);
    const r2 = await post('/auth/otp/verify', { identifier: u.email, code: wrongCode(code) });
    assert.equal(r2.body.error.details.attemptsLeft, 3);
    assert.equal((await post('/auth/otp/verify', { identifier: u.email, code })).status, 200, 'right code still works within the limit');
  });

  test('expired code is refused', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const code = s.mailer.lastCode(u.email);
    await s.ctx.db.update(otps).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(otps.userId, u.id));
    const r = await post('/auth/otp/verify', { identifier: u.email, code });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'invalid_code');
  });

  test('a new code ends all but the one before it (a stranger can ask for codes too)', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const first = s.mailer.lastCode(u.email)!;
    await post('/auth/otp/request', { identifier: u.email });
    await post('/auth/otp/request', { identifier: u.email });
    const last = s.mailer.lastCode(u.email)!;
    if (first !== last) assert.equal((await post('/auth/otp/verify', { identifier: u.email, code: first })).status, 401);
    const live = await s.ctx.db.select({ id: otps.id }).from(otps).where(and(eq(otps.userId, u.id), eq(otps.purpose, 'login')));
    const unconsumed = (await s.ctx.db.select().from(otps).where(and(eq(otps.userId, u.id), eq(otps.purpose, 'login')))).filter((o) => !o.consumedAt);
    assert.equal(live.length, 3);
    assert.equal(unconsumed.length, 2, 'only the newest two are usable');
    assert.equal((await post('/auth/otp/verify', { identifier: u.email, code: last })).status, 200);
  });

  test('a login code can’t be used for a password reset (and vice versa)', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const loginCode = s.mailer.lastCode(u.email);
    assert.equal((await post('/auth/password/verify', { identifier: u.email, code: loginCode })).status, 401);
    await post('/auth/password/forgot', { identifier: u.email });
    const resetCode = s.mailer.lastCode(u.email);
    assert.equal((await post('/auth/otp/verify', { identifier: u.email, code: resetCode })).status, loginCode === resetCode ? 200 : 401);
  });

  test('codes are stored only as HMACs and never appear in responses', async () => {
    const u = await signup(s);
    const r = await post('/auth/otp/request', { identifier: u.email });
    const code = s.mailer.lastCode(u.email)!;
    assert.equal(r.status, 200);
    assert.ok(!JSON.stringify(r.body).includes(code));
    const rows = await s.ctx.db.select().from(otps).where(eq(otps.userId, u.id));
    for (const row of rows) {
      assert.match(row.codeHash, /^[0-9a-f]{64}$/);
      assert.ok(!row.codeHash.includes(code));
    }
  });

  test('unknown account and mail outage give the same response as success', async () => {
    const u = await signup(s);
    const known = await post('/auth/otp/request', { identifier: u.email });
    const unknown = await post('/auth/otp/request', { identifier: `nobody.${uniq()}@example.com` });
    const original = s.mailer.send.bind(s.mailer);
    s.mailer.send = async () => { throw new Error('SMTP down'); };
    let outage;
    try {
      outage = await post('/auth/password/forgot', { identifier: u.username });
    } finally {
      s.mailer.send = original;
    }
    for (const r of [known, unknown, outage]) {
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(Object.keys(r.body).sort(), ['expiresInMinutes', 'message', 'ok', 'resendAfterSeconds']);
      assert.equal(r.body.message, known.body.message);
    }
  });

  test('an email verified in the app: OTP login and a later Google link keep the password', async () => {
    const u = await signup(s);
    assert.equal((await api().post('/api/v1/auth/email/verify').set(auth(u)).send({ code: s.mailer.lastCode(u.email) })).status, 200);
    assert.equal((await otpLogin(s, u.mobile, u.email)).status, 200, 'OTP by mobile goes to the registered email');
    const [row] = await s.ctx.db.select({ v: users.emailVerifiedAt }).from(users).where(eq(users.id, u.id));
    assert.ok(row.v);
    const g = await google({ sub: `g-otp-${uniq()}`, email: u.email });
    assert.equal(g.body.passwordRemoved, false);
    assert.equal((await login(u.email, PASSWORD)).status, 200);
  });
});

describe('OTP resend cooldown', { timeout: 30_000 }, () => {
  test('a second request inside the cooldown sends nothing new; the first code stays valid', async () => {
    const t = await startTestServer({ OTP_RESEND_COOLDOWN_SECONDS: '60' });
    try {
      const u = await signup(t);
      const a = await t.api.post('/api/v1/auth/otp/request').send({ identifier: u.email });
      assert.equal(a.body.resendAfterSeconds, 60);
      const code = t.mailer.lastCode(u.email);
      const sent = t.mailer.outbox.length;
      const b = await t.api.post('/api/v1/auth/otp/request').send({ identifier: u.email });
      assert.equal(b.status, 200, 'same answer (no throttling oracle)');
      assert.equal(t.mailer.outbox.length, sent, 'no second email');
      assert.equal((await t.api.post('/api/v1/auth/otp/verify').send({ identifier: u.email, code })).status, 200);
    } finally {
      await t.close();
    }
  });
});

/* ------------------------------------------------------------------ */
describe('forgot / reset password', { timeout: 60_000 }, () => {
  async function resetToken(u: { email: string }) {
    await post('/auth/password/forgot', { identifier: u.email });
    const v = await post('/auth/password/verify', { identifier: u.email, code: s.mailer.lastCode(u.email) });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    return v.body.resetToken as string;
  }

  test('wrong, expired and reused reset codes are refused', async () => {
    const u = await signup(s);
    await post('/auth/password/forgot', { identifier: u.email });
    const code = s.mailer.lastCode(u.email)!;
    assert.equal((await post('/auth/password/verify', { identifier: u.email, code: wrongCode(code) })).status, 401);
    assert.equal((await post('/auth/password/verify', { identifier: u.email, code })).status, 200);
    assert.equal((await post('/auth/password/verify', { identifier: u.email, code })).status, 401, 'reused');
    await post('/auth/password/forgot', { identifier: u.email });
    const c2 = s.mailer.lastCode(u.email);
    await s.ctx.db.update(otps).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(otps.userId, u.id));
    assert.equal((await post('/auth/password/verify', { identifier: u.email, code: c2 })).status, 401, 'expired');
  });

  test('expired, forged, wrong-audience and reused reset tokens are refused', async () => {
    const u = await signup(s);
    const exp = Math.floor(Date.now() / 1000) - 10;
    const expired = jwt.sign({ purpose: 'pwreset', tv: 0, exp }, ACCESS_SECRET, { subject: u.id, issuer: 'pingup', audience: 'pingup-reset' });
    const forged = jwt.sign({ purpose: 'pwreset', tv: 0 }, 'not-the-server-secret-0123456789abcdef', { subject: u.id, issuer: 'pingup', audience: 'pingup-reset', expiresIn: 600 });
    for (const tok of [expired, forged, u.accessToken]) {
      const r = await post('/auth/password/reset', { resetToken: tok, newPassword: NEW_PW });
      assert.equal(r.status, 401, tok.slice(0, 20));
      assert.equal(r.body.error.code, 'invalid_reset_token');
    }
    const good = await resetToken(u);
    assert.equal((await post('/auth/password/reset', { resetToken: good, newPassword: NEW_PW })).status, 200);
    assert.equal((await post('/auth/password/reset', { resetToken: good, newPassword: 'Another#2028x' })).status, 401, 'single use');
    assert.equal((await login(u.email, 'Another#2028x')).status, 401);
  });

  test('weak new password is refused and changes nothing', async () => {
    const u = await signup(s);
    const tok = await resetToken(u);
    for (const pw of ['short1!', 'lowercase1', '12345678', 'password', '']) {
      const r = await post('/auth/password/reset', { resetToken: tok, newPassword: pw });
      assert.equal(r.status, 400, pw);
      assert.equal(r.body.error.code, 'validation_failed');
    }
    assert.equal((await login(u.email, PASSWORD)).status, 200, 'old password untouched after a rejected reset');
    assert.equal((await post('/auth/password/reset', { resetToken: tok, newPassword: NEW_PW })).status, 200, 'token still usable once');
  });

  test('old password and every old session stop working immediately; the new password works', async () => {
    const u = await signup(s);
    const other = await login(u.email, PASSWORD);
    const tok = await resetToken(u);
    const r = await post('/auth/password/reset', { resetToken: tok, newPassword: NEW_PW });
    assert.equal(r.status, 200);
    assert.equal((await login(u.email, PASSWORD)).status, 401);
    for (const sess of [u, other.body]) {
      assert.equal((await api().get('/api/v1/users/me').set(auth(sess))).status, 401);
      assert.equal((await post('/auth/refresh', { refreshToken: sess.refreshToken })).status, 401);
    }
    assert.equal((await api().get('/api/v1/users/me').set(auth(r.body))).status, 200, 'the resetting device is signed in');
    assert.equal((await login(u.email, NEW_PW)).status, 200);
  });

  test('unknown account: same response, no email', async () => {
    const before = s.mailer.outbox.length;
    const r = await post('/auth/password/forgot', { identifier: `nobody.${uniq()}@example.com` });
    assert.equal(r.status, 200);
    assert.equal(s.mailer.outbox.length, before);
    assert.equal((await post('/auth/password/verify', { identifier: `nobody.${uniq()}@example.com`, code: '123456' })).status, 401);
  });
});

/* ------------------------------------------------------------------ */
describe('every sign-in method leaves a usable, consistent session', { timeout: 60_000 }, () => {
  const b64 = (k: number) => randomBytes(k).toString('base64');
  let keyId = 1;
  const bundle = (identityKey: string) => ({
    registrationId: 4321,
    identityKey,
    signedPreKey: { keyId: 1, publicKey: b64(32), signature: b64(64) },
    oneTimePreKeys: Array.from({ length: 3 }, () => ({ keyId: keyId++, publicKey: b64(32) })),
  });

  test('password (email + mobile), OTP, Google and reset all reach /users/me and the E2EE key endpoints', async () => {
    const u = await signup(s);
    // the owner proves their email in the app first, so code and Google sign-ins keep the password
    assert.equal((await api().post('/api/v1/auth/email/verify').set(auth(u)).send({ code: s.mailer.lastCode(u.email) })).status, 200);
    const otp = await otpLogin(s, u.email, u.email);
    const identityKey = b64(32);
    const up = await api().post('/api/v1/keys/bundle').set(auth(otp.body)).send(bundle(identityKey));
    assert.equal(up.status, 200, JSON.stringify(up.body));

    // single-device: each sign-in replaces the previous device, and every one reaches the same account + keys
    const methods: [string, () => Promise<any>][] = [
      ['emailPassword', async () => (await login(u.email, PASSWORD)).body],
      ['mobilePassword', async () => (await login(u.mobile, PASSWORD)).body],
      ['usernamePassword', async () => (await login(u.username, PASSWORD)).body],
      ['google', async () => (await google({ sub: `g-e2ee-${uniq()}`, email: u.email })).body],
    ];
    let previous: any = otp.body;
    const devices = new Set<string>([otp.body.deviceId]);
    for (const [how, make] of methods) {
      const sess = await make();
      const meRes = await api().get('/api/v1/users/me').set(auth(sess));
      assert.equal(meRes.status, 200, how);
      assert.equal(meRes.body.id, u.id, how);
      const count = await api().get('/api/v1/keys/count').set(auth(sess));
      assert.equal(count.status, 200, how);
      assert.equal(count.body.identityKey, identityKey, `${how}: same account keys`);
      assert.equal((await api().get('/api/v1/users/me').set(auth(previous))).status, 401, `${how}: previous device signed out`);
      devices.add(sess.deviceId);
      previous = sess;
    }
    assert.equal(devices.size, methods.length + 1, 'each sign-in is a new device session');

    await post('/auth/password/forgot', { identifier: u.email });
    const v = await post('/auth/password/verify', { identifier: u.email, code: s.mailer.lastCode(u.email) });
    const reset = (await post('/auth/password/reset', { resetToken: v.body.resetToken, newPassword: NEW_PW })).body;
    const after = await api().get('/api/v1/keys/count').set(auth(reset));
    assert.equal(after.status, 200);
    assert.equal(after.body.identityKey, identityKey, 'reset doesn’t lose the published keys');
  });

  test('logout ends this device; logout-all ends every device', async () => {
    const u = await signup(s);
    const second = (await login(u.email, PASSWORD)).body;
    assert.equal((await post('/auth/logout', { refreshToken: second.refreshToken })).status, 204);
    assert.equal((await api().get('/api/v1/users/me').set(auth(second))).status, 401);
    const third = (await login(u.email, PASSWORD)).body;
    assert.equal((await api().get('/api/v1/users/me').set(auth(third))).status, 200);
    assert.equal((await api().post('/api/v1/auth/logout-all').set(auth(third))).status, 204);
    for (const sess of [u, second, third]) assert.equal((await api().get('/api/v1/users/me').set(auth(sess))).status, 401);
  });
});
