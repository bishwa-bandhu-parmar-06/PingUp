/// <reference types="node" />
/** Two-step verification PIN (login gate, lockout, reset, changes) and passkey sign-in (verification mocked). */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { passkeys, twoStepPins, users } from '../src/db/schema.js';
import { apkKeyHashOrigin } from '../src/config/env.js';
import { webauthn } from '../src/services/passkey.service.js';
import { PIN_LOCK_MINUTES, PIN_MAX_FAILURES, PIN_RESET_WAIT_MS, weakPin } from '../src/services/twoStep.service.js';
import type { GoogleIdentity, GoogleVerifier } from '../src/services/google.service.js';
import { PASSWORD, auth, signup, startTestServer, type TestServer, type TestUser } from './helpers.js';

const stub: GoogleVerifier = { async verify(t) { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()) as GoogleIdentity; } };
const gToken = (g: Partial<GoogleIdentity>) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ emailVerified: true, ...g })).toString('base64url')}.c2lnbmF0dXJl`;
const CERT = 'AB:'.repeat(31) + 'CD';

let s: TestServer;
before(async () => {
  s = await startTestServer({ PASSKEY_RP_ID: 'pingup.example', ANDROID_CERT_SHA256: CERT }, { google: stub });
});
after(async () => { await s.close(); });

const api = (method: 'get' | 'post' | 'put' | 'delete' | 'patch', path: string, body?: object, u?: { accessToken: string }) => {
  const r = s.api[method](`/api/v1${path}`);
  return (u ? r.set(auth(u)) : r).send(body ?? {});
};
const device = { name: 'New phone', platform: 'android' as const };
const login = (u: TestUser) => api('post', '/auth/login', { identifier: u.email, password: PASSWORD, device });
const db = () => s.ctx.db;
const mails = (to: string) => s.mailer.outbox.filter((m) => m.to === to);

const setProven = (u: TestUser, on: boolean) => db().update(users).set({ emailVerifiedAt: on ? new Date() : null }).where(eq(users.id, u.id));
/** `proven: false`: a PIN set before a confirmed email was required */
async function withPin(pin = '482913', email?: string, proven = true) {
  const u = await signup(s);
  await setProven(u, true);
  const r = await api('post', '/auth/two-step', { pin, currentPassword: PASSWORD, ...(email ? { email } : {}) }, u);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  if (!proven) await setProven(u, false);
  return u;
}
async function challenge(u: TestUser) {
  const r = await login(u);
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.error.code, 'two_step_required');
  assert.equal(r.body.accessToken, undefined);
  return r.body.error.details as { challengeToken: string; recoveryEmail: string | null; resetAvailableAt: string | null };
}

describe('two-step PIN', { timeout: 120_000 }, () => {
  test('weak PINs are refused', async () => {
    assert.ok(weakPin('111111') && weakPin('123456') && weakPin('987654') && weakPin('456789'));
    assert.ok(!weakPin('482913'));
    const u = await signup(s);
    const r = await api('post', '/auth/two-step', { pin: '123456' }, u);
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'weak_pin');
    assert.equal((await api('post', '/auth/two-step', { pin: '12345' }, u)).status, 400);
  });

  test('only a hash is stored; turning it on emails the owner', async () => {
    const u = await withPin('482913');
    const [row] = await db().select().from(twoStepPins).where(eq(twoStepPins.userId, u.id));
    assert.ok(row.pinHash.startsWith('$argon2id$'));
    assert.ok(!row.pinHash.includes('482913'));
    assert.ok(mails(u.email).some((m) => m.subject === 'Two-step verification is on'));
    const st = await api('get', '/auth/two-step', undefined, u);
    assert.equal(st.body.enabled, true);
    assert.equal((await api('post', '/auth/two-step', { pin: '739204' }, u)).status, 409);
  });

  test('password, code and Google sign-in all stop at the PIN; no session before it', async () => {
    const u = await withPin('482913');
    const ch = await challenge(u);
    assert.equal(ch.recoveryEmail, null);
    // code login
    await api('post', '/auth/otp/request', { identifier: u.email });
    const otp = await api('post', '/auth/otp/verify', { identifier: u.email, code: s.mailer.lastCode(u.email), device });
    assert.equal(otp.status, 403);
    assert.equal(otp.body.error.code, 'two_step_required');
    // Google (verified email links to the existing account)
    const g = await api('post', '/auth/google', { idToken: gToken({ sub: `g-${u.id}`, email: u.email, name: 'G' }), device });
    assert.equal(g.status, 403);
    // the old device is still signed in (no session was issued)
    assert.equal((await api('get', '/users/me', undefined, u)).status, 200);
    // wrong PIN, then right PIN
    const bad = await api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '000001', device });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.code, 'invalid_pin');
    assert.equal(bad.body.error.details.attemptsLeft, PIN_MAX_FAILURES - 1);
    const ok = await api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '482913', device });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.accessToken && ok.body.refreshToken);
    assert.equal(ok.body.user.id, u.id);
    // single-device: the old phone is signed out now
    assert.equal((await api('get', '/users/me', undefined, u)).status, 401);
    // the right PIN cleared the wrong-PIN count
    const [row] = await db().select().from(twoStepPins).where(eq(twoStepPins.userId, u.id));
    assert.equal(row.failures, 0);
  });

  test('a forged or tampered challenge token is refused', async () => {
    const u = await withPin();
    const ch = await challenge(u);
    const r = await api('post', '/auth/two-step/verify', { challengeToken: `${ch.challengeToken.slice(0, -4)}AAAA`, pin: '482913', device });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'two_step_expired');
  });

  test('lockout with backoff, kept in the database, and emailed', async () => {
    const u = await withPin('482913');
    const ch = await challenge(u);
    for (let i = 1; i < PIN_MAX_FAILURES; i++) {
      assert.equal((await api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '000002', device })).status, 401);
    }
    const locked = await api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '000002', device });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'pin_locked');
    assert.ok(Math.abs(locked.body.error.details.retryAfterSeconds - PIN_LOCK_MINUTES[0] * 60) <= 2);
    // even the right PIN waits now
    const right = await api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '482913', device });
    assert.equal(right.status, 429);
    assert.ok(mails(u.email).some((m) => m.subject.startsWith('Too many wrong PINs')));
    // the next lockout waits longer
    await db().update(twoStepPins).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(twoStepPins.userId, u.id));
    for (let i = 1; i < PIN_MAX_FAILURES; i++) await api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '000003', device });
    const again = await api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '000003', device });
    assert.equal(again.status, 429);
    assert.ok(Math.abs(again.body.error.details.retryAfterSeconds - PIN_LOCK_MINUTES[1] * 60) <= 2);
    const [row] = await db().select().from(twoStepPins).where(eq(twoStepPins.userId, u.id));
    assert.equal(row.lockouts, 2);
  });

  test('parallel guesses never get more than the allowed tries', async () => {
    const u = await withPin('482913');
    const ch = await challenge(u);
    const rs = await Promise.all(Array.from({ length: 12 }, () => api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '000004', device })));
    assert.equal(rs.filter((r) => r.status === 401).length, PIN_MAX_FAILURES - 1);
    assert.equal(rs.filter((r) => r.status === 429).length, 12 - (PIN_MAX_FAILURES - 1));
  });

  test('change PIN and turn off need the PIN, and email the owner', async () => {
    const u = await withPin('482913');
    assert.equal((await api('put', '/auth/two-step/pin', { currentPin: '000005', newPin: '739204' }, u)).status, 401);
    assert.equal((await api('put', '/auth/two-step/pin', { currentPin: '482913', newPin: '739204' }, u)).status, 200);
    assert.ok(mails(u.email).some((m) => m.subject === 'Your PingUp two-step PIN was changed'));
    assert.equal((await api('post', '/auth/two-step/confirm', { pin: '739204' }, u)).status, 200);
    assert.equal((await api('post', '/auth/two-step/disable', { pin: '482913' }, u)).status, 401);
    assert.equal((await api('post', '/auth/two-step/disable', { pin: '739204' }, u)).status, 200);
    assert.ok(mails(u.email).some((m) => m.subject === 'Two-step verification was turned off'));
    // off: password login issues a session again
    assert.equal((await login(u)).status, 200);
  });

  test('recovery email: verified by code, then Forgot PIN resets by code', async () => {
    const rec = `rec.${Date.now()}@example.org`;
    const u = await withPin('482913', rec, false);
    let st = await api('get', '/auth/two-step', undefined, u);
    assert.equal(st.body.recoveryEmailVerified, false);
    // the account email stays unverified: this code proves only the recovery inbox
    const v = await api('post', '/auth/two-step/email/verify', { code: s.mailer.lastCode(rec) }, u);
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal(v.body.recoveryEmailVerified, true);
    st = await api('get', '/users/me', undefined, u);
    assert.equal(st.body.emailVerified ?? false, false);

    const ch = await challenge(u);
    assert.ok(ch.recoveryEmail?.endsWith('@example.org'));
    const f = await api('post', '/auth/two-step/forgot', { challengeToken: ch.challengeToken });
    assert.equal(f.body.method, 'email');
    const code = s.mailer.lastCode(rec)!;
    assert.equal((await api('post', '/auth/two-step/reset', { challengeToken: ch.challengeToken, code: code === '111111' ? '222222' : '111111', device })).status, 401);
    const r = await api('post', '/auth/two-step/reset', { challengeToken: ch.challengeToken, code, device });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.accessToken);
    assert.equal((await db().select().from(twoStepPins).where(eq(twoStepPins.userId, u.id))).length, 0);
    assert.ok(mails(rec).some((m) => m.subject === 'Your PingUp two-step PIN was removed'));
  });

  test('no recovery email: Forgot PIN waits 7 days; the right PIN or the owner cancels it', async () => {
    const u = await withPin('482913');
    const ch = await challenge(u);
    const f = await api('post', '/auth/two-step/forgot', { challengeToken: ch.challengeToken });
    assert.equal(f.body.method, 'wait');
    const at = Date.parse(f.body.resetAvailableAt);
    assert.ok(Math.abs(at - (Date.now() + PIN_RESET_WAIT_MS)) < 60_000);
    assert.ok(mails(u.email).some((m) => m.subject.startsWith('Someone asked to reset')));
    // asking again never restarts the wait
    const f2 = await api('post', '/auth/two-step/forgot', { challengeToken: ch.challengeToken });
    assert.equal(f2.body.resetAvailableAt, f.body.resetAvailableAt);
    const early = await api('post', '/auth/two-step/reset', { challengeToken: ch.challengeToken, device });
    assert.equal(early.status, 403);
    assert.equal(early.body.error.code, 'reset_waiting');
    // the signed-in owner sees and cancels it
    const st = await api('get', '/auth/two-step', undefined, u);
    assert.equal(st.body.resetAvailableAt, f.body.resetAvailableAt);
    assert.equal((await api('delete', '/auth/two-step/reset', undefined, u)).body.resetAvailableAt, null);
    // start again, and let 7 days pass
    await api('post', '/auth/two-step/forgot', { challengeToken: ch.challengeToken });
    await db().update(twoStepPins).set({ resetRequestedAt: new Date(Date.now() - PIN_RESET_WAIT_MS - 1000) }).where(eq(twoStepPins.userId, u.id));
    const ch2 = await challenge(u);
    assert.ok(ch2.resetAvailableAt && Date.parse(ch2.resetAvailableAt) < Date.now());
    const done = await api('post', '/auth/two-step/reset', { challengeToken: ch2.challengeToken, device });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.ok(done.body.accessToken);
  });

  test('a correct PIN cancels a pending reset', async () => {
    const u = await withPin('482913');
    const ch = await challenge(u);
    await api('post', '/auth/two-step/forgot', { challengeToken: ch.challengeToken });
    assert.equal((await api('post', '/auth/two-step/verify', { challengeToken: ch.challengeToken, pin: '482913', device })).status, 200);
    const [row] = await db().select().from(twoStepPins).where(eq(twoStepPins.userId, u.id));
    assert.equal(row.resetRequestedAt, null);
  });

  /** forgot password → code → reset: the 403 two-step answer of the reset step */
  async function resetChallenge(u: TestUser, newPassword = 'Moonlight#2027') {
    await api('post', '/auth/password/forgot', { identifier: u.email });
    const v = await api('post', '/auth/password/verify', { identifier: u.email, code: s.mailer.lastCode(u.email) });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const reset = await api('post', '/auth/password/reset', { resetToken: v.body.resetToken, newPassword, device });
    assert.equal(reset.status, 403, JSON.stringify(reset.body));
    assert.equal(reset.body.error.code, 'two_step_required');
    return reset.body.error.details.challengeToken as string;
  }
  const account = async (id: string) => {
    const [row] = await db().select().from(users).where(eq(users.id, id));
    return { pw: row.passwordHash, tv: row.tokenVersion, verified: row.emailVerifiedAt, googleId: row.googleId, keys: (await db().select().from(passkeys).where(eq(passkeys.userId, id))).length };
  };

  test('only the inbox: a password reset, code login or Google link changes nothing before the PIN', async () => {
    const u = await withPin('482913', undefined, false);
    await db().insert(passkeys).values({ userId: u.id, credentialId: `own${Date.now()}`, publicKey: 'AAAA', name: 'mine' });
    const before = await account(u.id);
    assert.equal(before.verified, null, 'unproven email: a code login would drop the password');
    // reset: stops at the PIN
    await resetChallenge(u);
    // code login and link Google by code: stop at the PIN too
    await api('post', '/auth/otp/request', { identifier: u.email });
    const otp = await api('post', '/auth/otp/verify', { identifier: u.email, code: s.mailer.lastCode(u.email), device });
    assert.equal(otp.body.error.code, 'two_step_required');
    const g = await api('post', '/auth/google', { idToken: gToken({ sub: `g-x-${u.id}`, email: u.email }), device });
    assert.equal(g.body.error.code, 'google_link_requires_verification');
    await api('post', '/auth/google/link/code', { idToken: gToken({ sub: `g-x-${u.id}`, email: u.email }) });
    const link = await api('post', '/auth/google/link', { idToken: gToken({ sub: `g-x-${u.id}`, email: u.email }), code: s.mailer.lastCode(u.email), device });
    assert.equal(link.status, 403, JSON.stringify(link.body));
    assert.equal(link.body.error.code, 'two_step_required');
    // nothing changed: same password, sessions, passkeys; email still unproven; nothing linked
    assert.deepEqual(await account(u.id), before);
    assert.equal((await api('get', '/users/me', undefined, u)).status, 200);
    assert.equal((await login(u)).body.error.code, 'two_step_required', 'the old password still works');
    // the owner finishes the Google link with the PIN: linked, the unproven password goes
    const done = await api('post', '/auth/two-step/verify', { challengeToken: link.body.error.details.challengeToken, pin: '482913', device });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.passwordRemoved, true);
    const after = await account(u.id);
    assert.equal(after.googleId, `g-x-${u.id}`);
    assert.equal(after.pw, null);
  });

  test('the owner with the PIN: the reset completes and signs every device out', async () => {
    const u = await withPin('482913');
    await db().insert(passkeys).values({ userId: u.id, credentialId: `own${Date.now()}`, publicKey: 'AAAA', name: 'mine' });
    const old = await challenge(u);
    const ch = await resetChallenge(u, 'Moonlight#2027');
    // the new password must come with the PIN; a missing one costs no PIN try
    const missing = await api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '000001', device });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'password_required');
    const [pinRow] = await db().select().from(twoStepPins).where(eq(twoStepPins.userId, u.id));
    assert.equal(pinRow.failures, 0);
    const ok = await api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '482913', newPassword: 'Moonlight#2027', device });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.accessToken);
    const after = await account(u.id);
    assert.equal(after.keys, 0, 'a completed reset removes passkeys');
    assert.ok(after.verified, 'the reset code proved the inbox');
    assert.equal((await api('get', '/users/me', undefined, u)).status, 401, 'old sessions revoked');
    // single use, and a challenge from before the reset is over
    assert.equal((await api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '482913', newPassword: 'Another#2028x', device })).status, 401);
    assert.equal((await api('post', '/auth/two-step/verify', { challengeToken: old.challengeToken, pin: '482913', device })).body.error.code, 'two_step_expired');
    const pw = await api('post', '/auth/login', { identifier: u.email, password: 'Moonlight#2027', device });
    assert.equal(pw.body.error.code, 'two_step_required', 'the new password works');
  });

  test('a reset waiting on the PIN: wrong PINs lock out as usual; after the 7-day wait it completes', async () => {
    const u = await withPin('482913');
    const before = await account(u.id);
    const ch = await resetChallenge(u);
    for (let i = 1; i < PIN_MAX_FAILURES; i++) {
      assert.equal((await api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '000001', newPassword: 'Moonlight#2027', device })).body.error.code, 'invalid_pin');
    }
    const locked = await api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '000001', newPassword: 'Moonlight#2027', device });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'pin_locked');
    assert.deepEqual(await account(u.id), before, 'nothing changed');
    // Forgot PIN → wait: the reset completes once the wait is over
    await api('post', '/auth/two-step/forgot', { challengeToken: ch, method: 'wait' });
    await db().update(twoStepPins).set({ resetRequestedAt: new Date(Date.now() - PIN_RESET_WAIT_MS - 1000) }).where(eq(twoStepPins.userId, u.id));
    const ch2 = await resetChallenge(u);
    assert.equal((await api('post', '/auth/two-step/reset', { challengeToken: ch2, device })).body.error.code, 'password_required');
    const done = await api('post', '/auth/two-step/reset', { challengeToken: ch2, newPassword: 'Moonlight#2027', device });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.notEqual((await account(u.id)).pw, before.pw);
    assert.equal((await api('get', '/users/me', undefined, u)).status, 401);
  });

  test('account deletion still works with two-step on (it needs the password, not the PIN)', async () => {
    const u = await withPin('482913');
    const r = await s.api.delete('/api/v1/users/me').set(auth(u)).send({ password: PASSWORD });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await db().select().from(twoStepPins).where(eq(twoStepPins.userId, u.id))).length, 0);
  });
});

/* ------------------------------------------------------------------ */
const fakeReg = (id: string) => ({
  id, rawId: id, type: 'public-key', clientExtensionResults: {},
  response: { clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0', attestationObject: 'o2NmbXRkbm9uZQ', transports: ['internal', 'hybrid'] },
});
const fakeAuth = (id: string) => ({
  id, rawId: id, type: 'public-key', clientExtensionResults: {},
  response: { clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0', authenticatorData: 'SZYN5YgO', signature: 'MEUCIQ' },
});

describe('passkeys', { timeout: 60_000 }, () => {
  const real = { ...webauthn };
  after(() => Object.assign(webauthn, real));
  const seen: { origins?: unknown; rpId?: unknown; challenge?: unknown } = {};
  before(() => {
    webauthn.verifyRegistrationResponse = (async (o: { response: { id: string }; expectedOrigin: unknown; expectedRPID?: unknown; expectedChallenge: unknown }) => {
      Object.assign(seen, { origins: o.expectedOrigin, rpId: o.expectedRPID, challenge: o.expectedChallenge });
      if (o.response.id === 'bad') return { verified: false };
      return { verified: true, registrationInfo: { credential: { id: o.response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] }, credentialBackedUp: true } };
    }) as unknown as typeof webauthn.verifyRegistrationResponse;
    webauthn.verifyAuthenticationResponse = (async (o: { response: { id: string }; credential: { publicKey: Uint8Array; counter: number } }) => {
      assert.deepEqual([...o.credential.publicKey], [1, 2, 3]);
      return { verified: o.response.id !== 'denied', authenticationInfo: { credentialID: o.response.id, newCounter: o.credential.counter + 1, credentialBackedUp: true, userVerified: true } };
    }) as unknown as typeof webauthn.verifyAuthenticationResponse;
  });

  const register = async (u: TestUser, credId: string) => {
    const o = await api('post', '/auth/passkeys/register/options', { currentPassword: PASSWORD }, u);
    assert.equal(o.status, 200, JSON.stringify(o.body));
    assert.equal(o.body.options.rp.id, 'pingup.example');
    assert.equal(o.body.options.authenticatorSelection.residentKey, 'required');
    return api('post', '/auth/passkeys', { challengeId: o.body.challengeId, name: 'Pixel 9', credential: fakeReg(credId) }, u);
  };
  const passkeyLogin = async (credId: string) => {
    const o = await api('post', '/auth/passkeys/login/options');
    assert.equal(o.status, 200);
    return { res: await api('post', '/auth/passkeys/login', { challengeId: o.body.challengeId, credential: fakeAuth(credId), device }), challengeId: o.body.challengeId as string };
  };

  test('config: on with an RP; origins include the Android apk-key-hash', async () => {
    const c = await api('get', '/auth/passkeys/config');
    assert.deepEqual(c.body, { enabled: true, rpId: 'pingup.example' });
    assert.match(apkKeyHashOrigin(CERT), /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/);
  });

  test('register, list, rename, sign in (single use challenge), remove', async () => {
    const u = await signup(s);
    const credId = `cred${Date.now()}`;
    const r = await register(u, credId);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(seen.origins, ['https://pingup.example', apkKeyHashOrigin(CERT)]);
    assert.equal(seen.rpId, 'pingup.example');
    assert.ok(mails(u.email).some((m) => m.subject.startsWith('A passkey was added')));
    // the same credential can't be added twice
    assert.equal((await register(u, credId)).status, 409);
    const list = await api('get', '/auth/passkeys', undefined, u);
    assert.equal(list.body.passkeys.length, 1);
    assert.equal(list.body.passkeys[0].name, 'Pixel 9');
    const id = list.body.passkeys[0].id;
    assert.equal((await api('patch', `/auth/passkeys/${id}`, { name: 'Work phone' }, u)).body.passkey.name, 'Work phone');

    const { res, challengeId } = await passkeyLogin(credId);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.user.id, u.id);
    const [row] = await db().select().from(passkeys).where(eq(passkeys.credentialId, credId));
    assert.equal(row.counter, 1);
    assert.ok(row.lastUsedAt);
    // a challenge works once
    const replay = await api('post', '/auth/passkeys/login', { challengeId, credential: fakeAuth(credId), device });
    assert.equal(replay.status, 401);
    assert.equal(replay.body.error.code, 'passkey_challenge_expired');
    // single-device: the earlier session is gone
    assert.equal((await api('get', '/users/me', undefined, u)).status, 401);
    const me = { accessToken: res.body.accessToken as string };
    assert.equal((await api('delete', `/auth/passkeys/${id}`, undefined, me)).status, 204);
    assert.equal((await passkeyLogin(credId)).res.body.error.code, 'passkey_unknown');
  });

  test('failed verification, unknown credential, and someone else’s challenge are refused', async () => {
    const a = await signup(s);
    const b = await signup(s);
    assert.equal((await register(a, 'bad')).status, 400);
    const o = await api('post', '/auth/passkeys/register/options', { currentPassword: PASSWORD }, a);
    const stolen = await api('post', '/auth/passkeys', { challengeId: o.body.challengeId, credential: fakeReg(`x${Date.now()}`) }, b);
    assert.equal(stolen.status, 401);
    const credId = `deny${Date.now()}`;
    assert.equal((await register(a, credId)).status, 201);
    await db().update(passkeys).set({ credentialId: 'denied' }).where(eq(passkeys.credentialId, credId));
    assert.equal((await passkeyLogin('denied')).res.body.error.code, 'passkey_invalid');
    assert.equal((await passkeyLogin('never-registered')).res.status, 401);
  });

  test('passkey sign-in still stops at the two-step PIN', async () => {
    const u = await withPin('482913');
    const credId = `pin${Date.now()}`;
    assert.equal((await register(u, credId)).status, 201);
    const { res } = await passkeyLogin(credId);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'two_step_required');
    const ok = await api('post', '/auth/two-step/verify', { challengeToken: res.body.error.details.challengeToken, pin: '482913', device });
    assert.equal(ok.status, 200);
  });

  test('passkeys are off without an RP id', async () => {
    const plain = await startTestServer();
    try {
      const c = await plain.api.get('/api/v1/auth/passkeys/config');
      assert.deepEqual(c.body, { enabled: false, rpId: null });
      assert.equal((await plain.api.post('/api/v1/auth/passkeys/login/options').send({})).status, 503);
    } finally {
      await plain.close();
    }
  });
});
