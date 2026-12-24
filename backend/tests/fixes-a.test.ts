/** Accounts side: sessions, codes, lockouts, limits, email change, search, reports, uploads. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { chats, otps, reports, sessions, users } from '../src/db/schema.js';
import { loginWithOtp, loginWithPassword, requestOtp } from '../src/services/auth.service.js';
import type { GoogleIdentity } from '../src/services/google.service.js';
import { emailChangedNotice } from '../src/services/mail.service.js';
import * as media from '../src/services/media.service.js';
import { issueSession, revokeAllForUser, rotateRefresh } from '../src/services/token.service.js';
import { CONSENT, PASSWORD, auth, cid, connect, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

const google = {
  verify: async (idToken: string) => JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString()) as GoogleIdentity,
};
const gToken = (g: Partial<GoogleIdentity>) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ emailVerified: true, ...g })).toString('base64url')}.c2lnbmF0dXJl`;
let n = 0;
const uniq = () => `${Date.now().toString(36)}${++n}`;

let s: TestServer;
const postTo = (t: TestServer, path: string, body: object, u?: { accessToken: string }, ip?: string) => {
  let r = t.api.post(`/api/v1${path}`);
  if (u) r = r.set(auth(u));
  if (ip) r = r.set('X-Forwarded-For', ip);
  return r.send(body);
};
const post = (path: string, body: object, u?: { accessToken: string }) => postTo(s, path, body, u);
const login = (identifier: string, password = PASSWORD) => post('/auth/login', { identifier, password });
const refresh = (refreshToken: string) => post('/auth/refresh', { refreshToken });
const wrongFor = (code: string | undefined) => (code === '111111' ? '222222' : '111111');
const ageRotation = (familyId: string) => s.ctx.db.execute(sql`update sessions set rotated_at = rotated_at - interval '5 minutes', last_used_at = last_used_at - interval '5 minutes' where family_id = ${familyId}`);

before(async () => {
  s = await startTestServer({ LOGIN_MAX_FAILURES: '8' }, { google });
});
after(() => s.close());

describe('refresh', { timeout: 60_000 }, () => {
  test('62: a lost reply never logs the phone out, however late it tries again', async () => {
    const u = await signup(s);
    const lost = await refresh(u.refreshToken);
    assert.equal(lost.status, 200);
    await ageRotation(u.deviceId);
    const again = await refresh(u.refreshToken);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.deviceId, u.deviceId);
    await ageRotation(u.deviceId);
    const third = await refresh(u.refreshToken);
    assert.equal(third.status, 200, 'two lost replies in a row');
    assert.equal((await refresh(third.body.refreshToken)).status, 200);
  });

  test('62: once the replacement was used, the old token is a replay and ends the device', async () => {
    const u = await signup(s);
    const one = await refresh(u.refreshToken);
    const two = await refresh(one.body.refreshToken);
    assert.equal(two.status, 200);
    await ageRotation(u.deviceId);
    const replay = await refresh(u.refreshToken);
    assert.equal(replay.body.error?.code, 'refresh_reused');
    assert.equal((await refresh(two.body.refreshToken)).status, 401, 'the whole device is signed out');
  });

  test('62: only one of the replacements made for one lost reply survives', async () => {
    const u = await signup(s);
    const stolen = await refresh(u.refreshToken);
    await ageRotation(u.deviceId);
    const kept = await refresh(u.refreshToken);
    assert.equal((await refresh(kept.body.refreshToken)).status, 200);
    await ageRotation(u.deviceId);
    assert.equal((await refresh(stolen.body.refreshToken)).status, 401);
  });

  test('logout after a lost reply still ends the session', async () => {
    const u = await signup(s);
    await refresh(u.refreshToken);
    assert.equal((await post('/auth/logout', { refreshToken: u.refreshToken })).status, 204);
    assert.equal((await refresh(u.refreshToken)).status, 401);
  });

  const live = (userId: string) => s.ctx.db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));

  test('23: a sign-out that overlaps a refresh wins', async () => {
    const u = await signup(s);
    const [row] = await s.ctx.db.select().from(users).where(eq(users.id, u.id));
    let signedOut = false;
    // a sign-out squeezed in just before a replacement is stored outside the lock
    const db = new Proxy(s.ctx.db, {
      get: (target, key) =>
        key === 'insert'
          ? (table: typeof sessions) => ({ values: async (v: typeof sessions.$inferInsert) => { signedOut = true; await revokeAllForUser(s.ctx, u.id); await target.insert(table).values(v); } })
          : Reflect.get(target, key, target),
    });
    const first = await issueSession(s.ctx, row);
    await rotateRefresh({ ...s.ctx, db }, first.refreshToken);
    if (!signedOut) await revokeAllForUser(s.ctx, u.id); // it had to wait for the refresh
    assert.equal((await live(u.id)).length, 0, 'no live session is left');
  });

  test('24: logins at the same moment leave one device; a login checked before a reset gets no session', async () => {
    const u = await signup(s);
    const [row] = await s.ctx.db.select().from(users).where(eq(users.id, u.id));
    await Promise.all(Array.from({ length: 5 }, () => issueSession(s.ctx, row)));
    assert.equal((await live(u.id)).length, 1);
    await s.ctx.db.update(users).set({ tokenVersion: row.tokenVersion + 1 }).where(eq(users.id, u.id));
    await assert.rejects(issueSession(s.ctx, row), { code: 'invalid_credentials' });
  });
});

describe('codes', { timeout: 60_000 }, () => {
  test('26: the first proof of the email by a login code removes a password someone else may have chosen', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const r = await post('/auth/otp/verify', { identifier: u.email, code: s.mailer.lastCode(u.email) });
    assert.equal(r.status, 200);
    assert.equal(r.body.passwordRemoved, true);
    await sleep(20);
    const notices = s.mailer.outbox.filter((m) => m.to === u.email && /password was removed/.test(m.subject));
    assert.equal(notices.length, 1);
    assert.match(notices[0].text, /Settings › Account › Sign-in methods/);
    assert.equal(r.body.user.hasPassword, false);
    assert.equal((await login(u.email)).status, 401);
    assert.equal((await s.api.get('/api/v1/users/me').set(auth(u))).status, 401, 'the other phone is signed out');
    assert.equal((await s.api.get('/api/v1/users/me').set(auth(r.body))).status, 200);
  });

  test('26: a failing notice email doesn’t fail the login', async () => {
    const u = await signup(s);
    await requestOtp(s.ctx, u.email, 'login');
    const code = s.mailer.lastCode(u.email)!;
    let asked = 0;
    const mailer = { kind: 'memory', send: async () => { asked++; throw new Error('mail is down'); } } as unknown as typeof s.ctx.mailer;
    const r = await loginWithOtp({ ...s.ctx, mailer }, u.email, code);
    assert.equal(r.passwordRemoved, true);
    await sleep(10);
    assert.equal(asked, 1);
  });

  test('26: a verified email keeps its password', async () => {
    const u = await signup(s);
    await post('/auth/email/verify', { code: s.mailer.lastCode(u.email) }, u);
    await post('/auth/otp/request', { identifier: u.email });
    const r = await post('/auth/otp/verify', { identifier: u.email, code: s.mailer.lastCode(u.email) });
    assert.equal(r.body.passwordRemoved, false);
    assert.equal((await login(u.email)).status, 200);
  });

  test('63: wrong codes sent together count one by one, and never past the limit', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const code = s.mailer.lastCode(u.email)!;
    const tries = await Promise.all(Array.from({ length: 5 }, () => post('/auth/otp/verify', { identifier: u.email, code: wrongFor(code) })));
    assert.deepEqual(tries.map((t) => t.body.error.details?.attemptsLeft).sort(), [0, 1, 2, 3, 4]);
    assert.equal((await post('/auth/otp/verify', { identifier: u.email, code })).status, 401);
    const [row] = await s.ctx.db.select({ attempts: otps.attempts }).from(otps).where(and(eq(otps.userId, u.id), eq(otps.purpose, 'login')));
    assert.equal(row.attempts, s.ctx.config.otp.maxAttempts);
  });

  test('63: a right guess sent together with five wrong ones is one too many', async () => {
    const u = await signup(s);
    await requestOtp(s.ctx, u.email, 'login');
    const code = s.mailer.lastCode(u.email)!;
    const guesses = [...Array<string>(5).fill(wrongFor(code)), code];
    const got = await Promise.all(guesses.map((c) => loginWithOtp(s.ctx, u.email, c).then(() => 'in', (e: { code: string }) => e.code)));
    assert.deepEqual(got, Array(6).fill('invalid_code'));
  });

  const tryCode = (u: TestUser, code: string, ip: string) => loginWithOtp(s.ctx, u.email, code, undefined, ip).then(() => 'in', (e: { code: string }) => e.code);

  test('a stranger’s wrong guesses and new requests don’t end the owner’s code; all addresses together meet a cap', async () => {
    const u = await signup(s);
    await requestOtp(s.ctx, u.email, 'login');
    const code = s.mailer.lastCode(u.email)!;
    for (let i = 0; i < 6; i++) await tryCode(u, wrongFor(code), '203.0.113.1');
    await requestOtp(s.ctx, u.email, 'login');
    const newer = s.mailer.lastCode(u.email)!;
    assert.equal(await tryCode(u, code, '198.51.100.7'), 'in');
    assert.equal(await tryCode(u, newer, '198.51.100.7'), 'invalid_code', 'using one code ends the other');

    const v = await signup(s);
    for (let i = 0; i < 3; i++) {
      await requestOtp(s.ctx, v.email, 'login'); // new codes don't reset the cap
      for (let k = 0; k < 5; k++) await tryCode(v, wrongFor(s.mailer.lastCode(v.email)), `203.0.113.${20 + i}`);
    }
    await requestOtp(s.ctx, v.email, 'login');
    await assert.rejects(loginWithOtp(s.ctx, v.email, s.mailer.lastCode(v.email)!, undefined, '198.51.100.7'), { status: 429, message: /^Too many attempts\. Try again in \d+ minutes?$/ });
    // the owner's own session deletes the account with its own code and count
    const { deleteAccountWithProof, requestDeletionCode } = await import('../src/services/account.service.js');
    await requestDeletionCode(s.ctx, v.id);
    await deleteAccountWithProof(s.ctx, v.id, { code: s.mailer.lastCode(v.email) });
  });

  test('one address naming the account three ways gets one share of guesses; the owner elsewhere still logs in', async () => {
    const u = await signup(s);
    await requestOtp(s.ctx, u.email, 'login');
    const names = [u.email, u.username, u.mobile];
    const wrong = wrongFor(s.mailer.lastCode(u.email));
    for (let round = 0; round < 3; round++) {
      for (const name of names) for (let i = 0; i < 2; i++) await loginWithOtp(s.ctx, name, wrong, undefined, '203.0.113.1').catch(() => undefined);
      await requestOtp(s.ctx, u.email, 'login'); // new codes don't reset the share
    }
    const [{ used }] = await s.ctx.db.select({ used: sql<number>`sum(${otps.attempts})::int` }).from(otps).where(and(eq(otps.userId, u.id), eq(otps.purpose, 'login')));
    assert.equal(used, 5);
    assert.equal(await tryCode(u, s.mailer.lastCode(u.email)!, '203.0.113.1'), 'invalid_code');
    assert.equal(await tryCode(u, s.mailer.lastCode(u.email)!, '198.51.100.7'), 'in');
  });

  test('real and unknown emails get the same answers all the way to the ceiling', async () => {
    const u = await signup(s);
    const answers = async (email: string) => {
      const out: string[] = [];
      for (let ip = 0; ip < 4; ip++) {
        for (let i = 0; i < 6; i++) out.push(await loginWithOtp(s.ctx, email, '000000', undefined, `203.0.113.${50 + ip}`).then(() => 'in', (e: { code: string; message: string }) => `${e.code} ${e.message}`));
      }
      return out;
    };
    const real = await answers(u.email);
    assert.deepEqual(await answers(`ghost.${uniq()}@example.com`), real);
    assert.match(real.at(-1)!, /^too_many_attempts Too many attempts\. Try again/);
  });

  test('only the last two login codes stay valid', async () => {
    const u = await signup(s);
    const codes: string[] = [];
    for (let i = 0; i < 3; i++) {
      await requestOtp(s.ctx, u.email, 'login');
      codes.push(s.mailer.lastCode(u.email)!);
      await sleep(3);
    }
    assert.equal(await tryCode(u, codes[0], '198.51.100.7'), 'invalid_code');
    assert.equal(await tryCode(u, codes[2], '198.51.100.7'), 'in');
  });

  test('63: the right code on the last allowed try works', async () => {
    const u = await signup(s);
    await post('/auth/otp/request', { identifier: u.email });
    const code = s.mailer.lastCode(u.email)!;
    for (let i = 0; i < 4; i++) await post('/auth/otp/verify', { identifier: u.email, code: wrongFor(code) });
    assert.equal((await post('/auth/otp/verify', { identifier: u.email, code })).status, 200);
  });

  test('64: a typo in the new address can be corrected at once; asking twice keeps the proof code', async () => {
    const t = await startTestServer({ OTP_RESEND_COOLDOWN_SECONDS: '60' });
    try {
      const u = await signup(t);
      const right = `right.${uniq()}@example.com`;
      const ask = (email: string, proof: object) => postTo(t, '/auth/email/change/request', { email, ...proof }, u);
      assert.equal((await ask(`typo.${uniq()}@example.com`, { currentPassword: PASSWORD })).body.sent, true);
      assert.equal((await ask(right, { currentPassword: PASSWORD })).body.sent, true);
      const code = t.mailer.lastCode(right);
      assert.ok(code);
      await postTo(t, '/auth/email/change/code', {}, u);
      const proof = async () => (await t.ctx.db.select().from(otps).where(and(eq(otps.userId, u.id), eq(otps.purpose, 'email_proof'))))[0];
      assert.equal((await ask(right, { currentCode: t.mailer.lastCode(u.email) })).body.sent, false);
      assert.equal((await proof()).consumedAt, null, 'nothing was sent, so the proof still works');
      assert.equal((await postTo(t, '/auth/email/change', { email: right, code }, u)).status, 200);
    } finally {
      await t.close();
    }
  });
});

describe('email change', { timeout: 60_000 }, () => {
  test('83: the Google account of the old address stops signing in; a code to the new address works', async () => {
    const sub = `g-${uniq()}`;
    const old = `old.${uniq()}@gmail.com`;
    const g = (await post('/auth/google', { idToken: gToken({ sub, email: old, name: 'Asha' }) })).body;
    const next = `next.${uniq()}@example.com`;
    await requestOtp(s.ctx, old, 'login');
    const oldCode = s.mailer.lastCode(old)!;
    const { requestEmailChange, requestEmailProofCode, confirmEmailChange } = await import('../src/services/auth.service.js');
    await requestEmailProofCode(s.ctx, g.user.id);
    await requestEmailChange(s.ctx, g.user.id, next, { currentCode: s.mailer.lastCode(old) });
    const r = await confirmEmailChange(s.ctx, g.user.id, next, s.mailer.lastCode(next)!);
    assert.equal(r.user.googleLinked, false);
    const back = await post('/auth/google', { idToken: gToken({ sub, email: old, name: 'Asha' }) });
    assert.notEqual(back.body.user?.id, g.user.id, 'the old Google account is a stranger now');
    await assert.rejects(loginWithOtp(s.ctx, next, oldCode), { code: 'invalid_code' }, 'a code from the old inbox is dead');
    await post('/auth/otp/request', { identifier: next });
    const mine = await post('/auth/otp/verify', { identifier: next, code: s.mailer.lastCode(next) });
    assert.equal(mine.body.user?.id, g.user.id);
  });

  test('122: the notice gives advice that works, and a contact only when one is configured', () => {
    const plain = emailChangedNotice('a@example.com', 'Asha', 'n•••@example.com');
    assert.doesNotMatch(plain.text, /reset your password/i);
    assert.match(plain.text, /username or mobile number and your password/);
    assert.doesNotMatch(plain.text, /write to/);
    assert.match(emailChangedNotice('a@example.com', 'Asha', 'n•••@example.com', 'help@example.com').text, /write to help@example\.com/);
  });
});

describe('limits and lockouts', { timeout: 90_000 }, () => {
  test('60: signed-out codes count per account and address, signed-in ones per user; one inbox has a ceiling', async () => {
    const t = await startTestServer({ RATE_LIMIT_MULTIPLIER: '1' });
    try {
      const crowd: TestUser[] = [];
      for (let i = 0; i < 7; i++) crowd.push(await signup(t));
      for (const u of crowd) assert.equal((await postTo(t, '/auth/otp/request', { identifier: u.email })).status, 200, 'one mobile network, many people');
      for (const u of crowd) assert.equal((await postTo(t, '/auth/email/verify/request', {}, u)).status, 200);
      const { email } = crowd[0];
      const more: number[] = [];
      for (let i = 0; i < 5; i++) more.push((await postTo(t, '/auth/otp/request', { identifier: ` ${email.toUpperCase()} ` })).status);
      assert.deepEqual(more, [200, 200, 200, 200, 429]);
      const { createLimiters } = await import('../src/middleware/rateLimit.js');
      const small = createLimiters(t.ctx.config).otpSend[1];
      const from = (ip: string) =>
        new Promise<number>((done) => {
          let status = 200;
          const res = { setHeader() {}, getHeader() {}, append() {}, headersSent: false, status(c: number) { status = c; return res; }, json() { done(status); } };
          void small({ ip, ips: [], headers: {}, body: { identifier: email }, app: { get: () => false } } as never, res as never, () => done(status));
        });
      const stranger: number[] = [];
      for (let i = 0; i < 6; i++) stranger.push(await from('203.0.113.1'));
      assert.deepEqual(stranger, [200, 200, 200, 200, 200, 429]);
      assert.equal(await from('198.51.100.7'), 200, 'the owner, elsewhere, is not affected');
      // the same person by mobile number, username and email: one inbox, one ceiling over all addresses
      const sent = () => t.mailer.outbox.filter((m) => m.to === crowd[1].email).length;
      const before = sent();
      for (let i = 0; i < 25; i++) await requestOtp(t.ctx, [crowd[1].mobile, crowd[1].username, crowd[1].email][i % 3], 'login', `203.0.113.${i}`);
      await sleep(30);
      assert.equal(sent() - before, 19, 'twenty codes in 15 minutes, one was sent above');
      // one address naming the account three ways: one share, and the owner elsewhere still gets a code
      const u = crowd[2];
      const got = () => t.mailer.outbox.filter((m) => m.to === u.email).length;
      const start = got();
      for (let i = 0; i < 15; i++) await requestOtp(t.ctx, [u.mobile, u.username, u.email][i % 3], 'login', '203.0.113.1');
      await sleep(30);
      assert.equal(got() - start, 5);
      await requestOtp(t.ctx, u.email, 'login', '198.51.100.7');
      await sleep(30);
      assert.equal(got() - start, 6);
    } finally {
      await t.close();
    }
  });

  test('114: a stranger’s wrong guesses don’t lock the owner out, and the owner’s code always works', async () => {
    const t = await startTestServer({ LOGIN_MAX_FAILURES: '3' });
    try {
      const u = await signup(t);
      const bad = (ip: string) => loginWithPassword(t.ctx, u.email, 'Wrong#12345', undefined, ip).then(() => 'in', (e: { code: string }) => e.code);
      const good = (ip: string) => loginWithPassword(t.ctx, u.email, PASSWORD, undefined, ip).then(() => 'in', (e: { code: string }) => e.code);
      for (let i = 0; i < 3; i++) await bad('203.0.113.1');
      assert.equal(await good('203.0.113.1'), 'too_many_attempts');
      assert.equal(await good('198.51.100.7'), 'in');
      // guesses spread over many addresses still meet a cap
      for (let i = 0; i < 12; i++) await bad(`203.0.113.${10 + i}`);
      assert.equal(await good('198.51.100.8'), 'too_many_attempts');
      for (let i = 0; i < 3; i++) await loginWithOtp(t.ctx, u.email, '000000', undefined, '203.0.113.1').catch(() => undefined);
      await requestOtp(t.ctx, u.email, 'login');
      const r = await loginWithOtp(t.ctx, u.email, t.mailer.lastCode(u.email)!, undefined, '198.51.100.8');
      assert.equal(r.user.id, u.id);
    } finally {
      await t.close();
    }
  });
});

describe('usernames and search', { timeout: 60_000 }, () => {
  test('79: no new all-digit usernames; an existing one still logs in', async () => {
    const digits = `9${String(Date.now()).slice(-9)}`;
    const body = { name: 'Digits', username: digits, email: `d.${uniq()}@example.com`, mobile: '+919833311122', password: PASSWORD, consent: CONSENT };
    const r = await post('/auth/signup', body);
    assert.equal(r.status, 400);
    const u = await signup(s);
    assert.equal((await s.api.put('/api/v1/auth/username').set(auth(u)).send({ username: '98.765' })).status, 400);
    for (const old of [digits, '12345']) {
      await s.ctx.db.update(users).set({ username: old }).where(eq(users.id, u.id));
      assert.equal((await login(old)).body.user?.id, u.id, old);
    }
  });

  test('112: search never answers whether a phone number has an account', async () => {
    const u = await signup(s);
    const me = await signup(s);
    for (const q of [u.mobile, u.mobile.slice(3)]) {
      assert.deepEqual((await s.api.get('/api/v1/users/search').query({ q }).set(auth(me))).body.users, []);
    }
  });

  test('123: the exact username comes first, however many longer ones match', async () => {
    const base = `zq${uniq().slice(-6)}`;
    const target = await signup(s, { username: base, name: 'Zzz Last' });
    const me = await signup(s);
    const [row] = await s.ctx.db.select().from(users).where(eq(users.id, target.id));
    await s.ctx.db.insert(users).values(
      Array.from({ length: 60 }, (_, i) => ({ ...row, id: undefined, name: `Aaa ${i}`, username: `${base}_${i}`, email: `${base}.${i}@example.com`, mobile: null, mobileHash: null, googleId: null })),
    );
    const r = await s.api.get('/api/v1/users/search').query({ q: `@${base}` }).set(auth(me));
    assert.equal(r.body.users[0]?.id, target.id);
  });
});

describe('blocks and reports', { timeout: 60_000 }, () => {
  test('120: blocking and unblocking tell the other phone to look again', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const sock = await connect(s, b);
    try {
      for (const call of [() => s.api.put(`/api/v1/users/${b.id}/block`), () => s.api.delete(`/api/v1/users/${b.id}/block`)]) {
        const told = waitFor(sock, 'user:updated', (p: { userId: string }) => p.userId === a.id);
        const r = await call().set(auth(a));
        assert.ok(r.status < 300, String(r.status));
        await told;
      }
    } finally {
      sock.close();
    }
  });

  const evidence = (senderId: string, text: string) => ({ messageId: cid(), senderId, sentAt: new Date().toISOString(), kind: 'text', text });

  test('121: someone who deleted their account can still be reported with evidence', async () => {
    const me = await signup(s);
    const gone = await signup(s);
    await s.ctx.db.delete(users).where(eq(users.id, gone.id));
    const base = { targetType: 'user', targetUserId: gone.id, reason: 'harassment' };
    assert.equal((await post('/reports', base, me)).status, 404, 'nothing to look at');
    const r = await post('/reports', { ...base, evidence: [evidence(gone.id, 'a nasty message')] }, me);
    assert.ok(r.status < 300, JSON.stringify(r.body));
    const [row] = await s.ctx.db.select().from(reports).where(eq(reports.reporterId, me.id));
    assert.equal(row.targetUserId, null);
  });

  test('77: ten long Hindi messages fit in one report', async () => {
    const me = await signup(s);
    const bad = await signup(s);
    const r = await post('/reports', { targetType: 'user', targetUserId: bad.id, reason: 'spam', evidence: Array.from({ length: 10 }, () => evidence(bad.id, 'क'.repeat(4096))) }, me);
    assert.ok(r.status < 300, JSON.stringify(r.body));
  });
});

describe('uploads', { timeout: 60_000 }, () => {
  test('34: a replaced or removed profile photo is deleted from storage', async () => {
    const u = await signup(s);
    const upload = async () => {
      const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(60).fill(1)]);
      const t = (await post('/media/upload-url', { purpose: 'avatar', mimeType: 'image/jpeg', size: bytes.length }, u)).body;
      const { pathname, search } = new URL(t.uploadUrl);
      const put = await s.api.put(pathname + search).set(t.headers ?? {}).set('Content-Type', 'image/jpeg').send(bytes);
      assert.ok(put.status < 300, JSON.stringify(put.body));
      return t.publicUrl as string;
    };
    const status = async (url: string) => (await s.api.get(new URL(url).pathname)).status;
    const save = (avatarUrl: string | null) => s.api.patch('/api/v1/users/me').set(auth(u)).send({ avatarUrl });
    const first = await upload();
    const second = await upload();
    assert.equal((await save(first)).status, 200);
    assert.equal((await save(first)).status, 200);
    assert.equal(await status(first), 200, 'saving the same photo keeps it');
    assert.equal((await save(second)).status, 200);
    await sleep(80);
    assert.equal(await status(first), 404);
    assert.equal(await status(second), 200);
    assert.equal((await save(null)).status, 200);
    await sleep(80);
    assert.equal(await status(second), 404);

    // a group shows the same upload: it stays
    const shared = await upload();
    const mate = await signup(s);
    const group = await post('/groups', { title: 'Trip', memberIds: [mate.id] }, u);
    await s.ctx.db.update(chats).set({ avatarUrl: shared }).where(eq(chats.id, group.body.chat.id));
    await save(shared);
    await save(null);
    await sleep(80);
    assert.equal(await status(shared), 200);
  });

  test('119: a file bigger than its type allows is deleted from Cloudinary; a normal one stays', async () => {
    const t = await startTestServer({ STORAGE_PROVIDER: 'cloudinary', CLOUDINARY_CLOUD_NAME: 'demo-test', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 'test-secret' });
    try {
      const u = await signup(t);
      const ticket = (await postTo(t, '/media/upload-url', { purpose: 'avatar', mimeType: 'image/jpeg', size: 1000 }, u)).body;
      const calls: string[] = [];
      const storage = (size: number) => (async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method} ${url}`);
        return init?.method === 'HEAD' ? new Response(null, { headers: { 'content-length': String(size) } }) : Response.json({ result: 'ok' });
      }) as unknown as typeof fetch;
      const file = { key: ticket.key, mimeType: 'image/jpeg', url: ticket.publicUrl, max: 5000 };
      assert.equal(await media.removeIfOversized(t.ctx, file, storage(5000)), false);
      assert.equal(calls.length, 1);
      assert.equal(await media.removeIfOversized(t.ctx, file, storage(5001)), true);
      assert.match(calls.at(-1)!, /^POST .*destroy/);
    } finally {
      await t.close();
    }
  });
});

test('124: a deleted review account comes back when its email is used again', async () => {
  const email = 'review.fixture@example.test';
  const t = await startTestServer({ REVIEW_TEST_EMAIL: email, REVIEW_TEST_OTP: '135790', REVIEW_TEST_PASSWORD: 'Fixture#Review1' });
  try {
    const signIn = async () => {
      await postTo(t, '/auth/otp/request', { identifier: email });
      return postTo(t, '/auth/otp/verify', { identifier: email, code: '135790' });
    };
    const first = await signIn();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    await t.ctx.db.delete(users).where(eq(users.id, first.body.user.id));
    const again = await signIn();
    assert.equal(again.status, 200);
    assert.notEqual(again.body.user.id, first.body.user.id);
    assert.equal((await postTo(t, '/auth/login', { identifier: email, password: 'Fixture#Review1' })).status, 200);
  } finally {
    await t.close();
  }
});
