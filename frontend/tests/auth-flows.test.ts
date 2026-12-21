/// <reference types="node" />
/**
 * App-side auth edge cases: double taps send one request, every sign-in method stores exactly one
 * session (and a failed one stores none), the Google "password removed" notice, lockout / mismatch
 * messages, and mobile-number formats that must agree with the server.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { authApi } from '../src/services/api/auth';
import { ApiError, createApiClient, type StoredSession, type TokenStorage } from '../src/services/api/client';
import { GOOGLE_PASSWORD_REMOVED_MESSAGE, LOGIN_MISMATCH_MESSAGE, loginLockedMessage } from '../src/lib/authMessages';
import { createFlightLock } from '../src/lib/flightLock';
import { normalizeE164 } from '../src/lib/phone';
import { identifierKind, validateEmail, validateMobile, validatePassword } from '../src/lib/validation';

function memoryStorage(initial: StoredSession | null = null): TokenStorage & { value: StoredSession | null; writes: number } {
  const s = {
    value: initial,
    writes: 0,
    get: async () => s.value,
    set: async (v: StoredSession) => { s.value = v; s.writes++; },
    clear: async () => { s.value = null; },
  };
  return s;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const payload = (id = 'u1', extra: Record<string, unknown> = {}) => ({
  accessToken: `access-${id}`, refreshToken: `refresh-${id}`, expiresIn: 1800, deviceId: `dev-${id}`,
  user: { id, name: 'A', username: 'a', email: 'a@x.io', mobile: '+919876543210', about: '', avatarUrl: null },
  ...extra,
});
function fakeServer(handler: (path: string, body: any) => Response | Promise<Response>) {
  const calls: { path: string; body?: any }[] = [];
  const f = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const path = String(url).replace('http://api.test/api/v1', '').split('?')[0];
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    return handler(path, body);
  }) as typeof fetch;
  return Object.assign(f, { calls });
}
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
};

/* ------------------------------------------------------------------ */
describe('flight lock (rapid double taps)', () => {
  test('a second call while the first is running is dropped; the lock frees afterwards', async () => {
    const lock = createFlightLock();
    const gate = deferred();
    let runs = 0;
    const first = lock.run(async () => { runs++; await gate.promise; return 'first'; });
    assert.equal(lock.busy, true);
    assert.equal(await lock.run(async () => { runs++; return 'second'; }), undefined, 'dropped');
    gate.resolve();
    assert.equal(await first, 'first');
    assert.equal(lock.busy, false);
    assert.equal(await lock.run(async () => { runs++; return 'third'; }), 'third');
    assert.equal(runs, 2);
  });

  test('a failed action releases the lock (the user can try again)', async () => {
    const lock = createFlightLock();
    await assert.rejects(lock.run(async () => { throw new Error('offline'); }));
    assert.equal(lock.busy, false);
    assert.equal(await lock.run(async () => 42), 42);
  });

  test('ten taps on "Log in" send ONE request and store ONE session', async () => {
    const storage = memoryStorage();
    const gate = deferred();
    const f = fakeServer(async (path) => {
      await gate.promise;
      return path === '/auth/login' ? json(200, payload()) : json(404, {});
    });
    const auth = authApi(createApiClient({ baseUrl: 'http://api.test', storage, fetch: f }));
    const lock = createFlightLock();
    const taps = Array.from({ length: 10 }, () => lock.run(() => auth.login('a@x.io', 'Sunrise#2026')));
    gate.resolve();
    const results = await Promise.all(taps);
    assert.equal(f.calls.filter((c) => c.path === '/auth/login').length, 1);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(storage.writes, 1);
  });
});

/* ------------------------------------------------------------------ */
describe('every sign-in method stores the session; failures store nothing', () => {
  const methods: [string, (a: ReturnType<typeof authApi>) => Promise<unknown>, string][] = [
    ['email + password', (a) => a.login('A@X.io', 'Sunrise#2026'), '/auth/login'],
    ['mobile + password', (a) => a.login('+91 98765 43210', 'Sunrise#2026'), '/auth/login'],
    ['email OTP', (a) => a.verifyLoginCode('a@x.io', '123456'), '/auth/otp/verify'],
    ['Google', (a) => a.google('header.payload.signature'), '/auth/google'],
    ['password reset', (a) => a.resetPassword('reset-token-0123456789', 'Moonlight#2027'), '/auth/password/reset'],
    ['signup', (a) => a.signup({ name: 'A', username: 'a_1', email: 'a@x.io', mobile: '9876543210', password: 'Sunrise#2026', consent: { termsVersion: '2026-12-20', ageConfirmed: true } }), '/auth/signup'],
  ];

  for (const [name, call, path] of methods) {
    test(`${name}: success → refresh token, device and user id stored`, async () => {
      const storage = memoryStorage();
      const f = fakeServer((p) => (p === path ? json(200, payload('u7', { needsMobileSetup: false, isNewUser: false })) : json(404, {})));
      const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: f });
      await call(authApi(api, { name: 'Pixel', platform: 'android' }));
      assert.deepEqual(storage.value, { refreshToken: 'refresh-u7', deviceId: 'dev-u7', userId: 'u7' });
      assert.equal(await api.currentUserId(), 'u7', 'the E2EE store opens for this account');
      assert.equal(await api.getAccessToken(), 'access-u7', 'no refresh needed right after sign-in');
      const sent = f.calls.find((c) => c.path === path)!.body;
      if (path !== '/auth/password/verify') assert.deepEqual(sent.device, { name: 'Pixel', platform: 'android' });
    });

    test(`${name}: failure → nothing stored, the previous session untouched`, async () => {
      const before: StoredSession = { refreshToken: 'refresh-old', deviceId: 'dev-old', userId: 'u-old' };
      const storage = memoryStorage(before);
      const f = fakeServer(() => json(401, { error: { code: 'invalid_credentials', message: 'Incorrect username/email/mobile or password' } }));
      await assert.rejects(call(authApi(createApiClient({ baseUrl: 'http://api.test', storage, fetch: f }))), ApiError);
      assert.deepEqual(storage.value, before);
    });
  }

  test('Google: passwordRemoved is passed through to the screen', async () => {
    const storage = memoryStorage();
    const f = fakeServer(() => json(200, payload('g1', { needsMobileSetup: false, isNewUser: false, passwordRemoved: true })));
    const r = await authApi(createApiClient({ baseUrl: 'http://api.test', storage, fetch: f })).google('h.p.s');
    assert.equal(r.passwordRemoved, true);
    assert.match(GOOGLE_PASSWORD_REMOVED_MESSAGE, /Sign-in methods/);
  });

  test('logout clears the stored session even when the server is unreachable', async () => {
    const storage = memoryStorage({ refreshToken: 'refresh-1', deviceId: 'dev-1', userId: 'u1' });
    const f = (async () => { throw new TypeError('Network request failed'); }) as typeof fetch;
    await authApi(createApiClient({ baseUrl: 'http://api.test', storage, fetch: f })).logout();
    assert.equal(storage.value, null);
  });
});

/* ------------------------------------------------------------------ */
describe('auth messages', () => {
  test('lockout says how long, and offers the other ways in', () => {
    assert.match(loginLockedMessage({ code: 'too_many_attempts', details: { retryAfterSeconds: 900 } }), /15 minutes/);
    assert.match(loginLockedMessage({ code: 'too_many_attempts', details: { retryAfterSeconds: 30 } }), /1 minute\b/);
    assert.match(loginLockedMessage({ code: 'too_many_attempts', details: { retryAfterSeconds: 61 } }), /email code|reset/);
    // per-IP limit / unknown shape → generic
    assert.equal(loginLockedMessage({ code: 'rate_limited' }), 'Too many attempts — wait a few minutes and try again.');
    assert.equal(loginLockedMessage({ code: 'too_many_attempts', details: { retryAfterSeconds: 'x' } }), 'Too many attempts — wait a few minutes and try again.');
  });

  test('the mismatch message helps Google-only users without saying whether the account exists', () => {
    assert.match(LOGIN_MISMATCH_MESSAGE, /Google/);
    assert.match(LOGIN_MISMATCH_MESSAGE, /Email OTP/);
    assert.doesNotMatch(LOGIN_MISMATCH_MESSAGE, /no account|not found|doesn.t exist/i);
  });
});

/* ------------------------------------------------------------------ */
describe('identifiers agree with the server', () => {
  test('every way of writing one Indian mobile → the same E.164', () => {
    for (const raw of ['9876543210', '98765 43210', '+91 98765 43210', '+91-98765-43210', '09876543210', '0091 9876543210', '(+91) 98765 43210', '91 98765 43210']) {
      assert.equal(normalizeE164(raw), '+919876543210', raw);
      assert.equal(validateMobile(raw).ok, true, raw);
      assert.equal(identifierKind(raw), 'mobile', raw);
    }
  });

  test('emails: any case is an email; malformed ones are not identifiers', () => {
    for (const e of ['User@Gmail.com', ' user@gmail.com ', 'USER@GMAIL.COM']) assert.equal(identifierKind(e), 'email', e);
    for (const e of ['user@', 'user@gmail', '@gmail.com x', 'a b@c.io']) assert.notEqual(identifierKind(e), 'email', e);
    assert.equal(validateEmail('User@Gmail.com').ok, true);
  });

  test('empty / whitespace / junk never enables the button', () => {
    for (const v of ['', '   ', '\n', '12', '+', '()']) assert.equal(identifierKind(v), null, JSON.stringify(v));
  });

  test('password rules match the server (8+ and mixed, or 12+)', () => {
    for (const ok of ['Sunrise#2026', 'Moonlight#2027', 'alllowercase']) assert.equal(validatePassword(ok).ok, true, ok);
    for (const bad of ['short1!', 'lowercase1', '12345678', '']) assert.equal(validatePassword(bad).ok, false, bad);
  });
});
