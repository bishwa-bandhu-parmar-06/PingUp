/// <reference types="node" />
/**
 * Auth & session upgrade (app side): identifier normalisation for the Password tab, the
 * "signed in on another device" notice, single-device session end (refresh answers
 * signed_in_elsewhere → one onSessionEnded with that reason), the Google link flow's API calls,
 * and the Sign-in methods endpoints.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { authApi } from '../src/services/api/auth';
import { ApiError, createApiClient, type StoredSession, type TokenStorage } from '../src/services/api/client';
import { LOGIN_MISMATCH_MESSAGE, SIGNED_IN_ELSEWHERE_MESSAGE, normalizeIdentifier, sessionEndedNotice } from '../src/lib/authMessages';
import { clearPendingGoogleLink, getPendingGoogleLink, pendingFromError, setPendingGoogleLink } from '../src/lib/googleLink';
import { normalizeE164 } from '../src/lib/phone';

function memoryStorage(initial: StoredSession | null = null): TokenStorage & { value: StoredSession | null } {
  const s = {
    value: initial,
    get: async () => s.value,
    set: async (v: StoredSession) => { s.value = v; },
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
function fakeServer(handler: (path: string, body: any, init: RequestInit) => Response | Promise<Response>) {
  const calls: { path: string; method: string; body?: any }[] = [];
  const f = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const path = String(url).replace('http://api.test/api/v1', '').split('?')[0];
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, method: init.method ?? 'GET', body });
    return handler(path, body, init);
  }) as typeof fetch;
  return Object.assign(f, { calls });
}

/* ------------------------------------------------------------------ */
describe('Password tab identifier', () => {
  test('mobile numbers in any format become E.164; email and username pass through trimmed', () => {
    for (const v of ['98765 43210', '+91 98765 43210', '+91-98765-43210', '(+91) 98765 43210', '098765 43210', '0091 98765 43210', ' 9876543210 ']) {
      assert.equal(normalizeIdentifier(v, normalizeE164), '+919876543210', v);
    }
    assert.equal(normalizeIdentifier('  Priya@Mail.com ', normalizeE164), 'Priya@Mail.com');
    assert.equal(normalizeIdentifier(' @aditya.v ', normalizeE164), '@aditya.v');
    assert.equal(normalizeIdentifier('aditya_99', normalizeE164), 'aditya_99');
    // not a valid number: sent as typed (the server answers with the generic error)
    assert.equal(normalizeIdentifier('12345', normalizeE164), '12345');
  });

  test('the mismatch message never says whether the account exists', () => {
    assert.match(LOGIN_MISMATCH_MESSAGE, /^Invalid credentials/);
    assert.doesNotMatch(LOGIN_MISMATCH_MESSAGE, /not found|no account|doesn.t exist|unknown/i);
  });
});

/* ------------------------------------------------------------------ */
describe('single-device session end', () => {
  test('Login screen notice for each end reason', () => {
    assert.equal(sessionEndedNotice('signed_in_elsewhere'), SIGNED_IN_ELSEWHERE_MESSAGE);
    assert.equal(SIGNED_IN_ELSEWHERE_MESSAGE, 'You were logged out because your account was signed in on another device.');
    assert.ok(sessionEndedNotice('session_revoked'));
    assert.equal(sessionEndedNotice('logged_out'), null);
    assert.equal(sessionEndedNotice(undefined), null);
  });

  test('revoked access → refresh answers signed_in_elsewhere → session cleared, onSessionEnded once with that reason', async () => {
    const storage = memoryStorage({ refreshToken: 'old-refresh', deviceId: 'dev-old', userId: 'u1' });
    const ended: string[] = [];
    const f = fakeServer((path) => {
      if (path === '/auth/refresh') return json(401, { error: { code: 'signed_in_elsewhere', message: SIGNED_IN_ELSEWHERE_MESSAGE } });
      return json(401, { error: { code: 'session_revoked', message: 'revoked' } });
    });
    const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: f, onSessionEnded: (r) => ended.push(r) });
    await assert.rejects(api.request('/users/me'), (e: unknown) => e instanceof ApiError && e.code === 'signed_in_elsewhere');
    assert.deepEqual(ended, ['signed_in_elsewhere']);
    assert.equal(storage.value, null, 'refresh token removed from the keystore');
    assert.equal(api.isDeadSessionCode('signed_in_elsewhere'), true);
  });

  test('force_logout + session:revoked arriving together end the session once', async () => {
    const storage = memoryStorage({ refreshToken: 'r', deviceId: 'd', userId: 'u1' });
    const ended: string[] = [];
    const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: fakeServer(() => json(200, {})), onSessionEnded: (r) => ended.push(r) });
    await Promise.all([api.endSession('signed_in_elsewhere'), api.endSession('session_revoked')]);
    assert.deepEqual(ended, ['signed_in_elsewhere']);
    assert.equal(storage.value, null);
  });

  test('network failures never end the session', async () => {
    const storage = memoryStorage({ refreshToken: 'r', deviceId: 'd', userId: 'u1' });
    const ended: string[] = [];
    const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: (async () => { throw new TypeError('Network request failed'); }) as typeof fetch, onSessionEnded: (r) => ended.push(r) });
    await assert.rejects(api.request('/users/me'));
    assert.deepEqual(ended, []);
    assert.ok(storage.value);
  });
});

/* ------------------------------------------------------------------ */
describe('Google link (unverified existing account)', () => {
  test('the 409 becomes a pending link held in memory; other errors don’t', () => {
    const p = pendingFromError('tok', { code: 'google_link_requires_verification', details: { email: 'a•••@x.io', hasPassword: true } });
    assert.deepEqual(p, { idToken: 'tok', email: 'a•••@x.io', hasPassword: true });
    assert.equal(pendingFromError('tok', { code: 'google_email_unverified' }), null);
    setPendingGoogleLink(p);
    assert.equal(getPendingGoogleLink()?.idToken, 'tok');
    clearPendingGoogleLink();
    assert.equal(getPendingGoogleLink(), null);
  });

  test('link by code: asks for the code with the token only, then links and stores exactly one session', async () => {
    const storage = memoryStorage();
    const f = fakeServer((path) => {
      if (path === '/auth/google/link/code') return json(200, { ok: true, message: 'sent', expiresInMinutes: 10, resendAfterSeconds: 60 });
      if (path === '/auth/google/link') return json(200, payload('u7', { needsMobileSetup: false, isNewUser: false, passwordRemoved: true }));
      return json(404, {});
    });
    const a = authApi(createApiClient({ baseUrl: 'http://api.test', storage, fetch: f }), { platform: 'android' });
    await a.requestGoogleLinkCode('id.token.sig');
    const r = await a.linkGoogle('id.token.sig', { code: '123456' });
    assert.equal(r.passwordRemoved, true);
    assert.deepEqual(f.calls.map((c) => c.path), ['/auth/google/link/code', '/auth/google/link']);
    assert.deepEqual(f.calls[0].body, { idToken: 'id.token.sig' });
    assert.equal(f.calls[1].body.code, '123456');
    assert.equal(f.calls[1].body.password, undefined);
    assert.equal(storage.value?.refreshToken, 'refresh-u7');
  });

  test('a wrong password stores no session', async () => {
    const storage = memoryStorage();
    const f = fakeServer(() => json(401, { error: { code: 'invalid_credentials', message: 'Invalid credentials' } }));
    const a = authApi(createApiClient({ baseUrl: 'http://api.test', storage, fetch: f }));
    await assert.rejects(a.linkGoogle('id.token.sig', { password: 'nope' }), (e: unknown) => e instanceof ApiError && e.code === 'invalid_credentials');
    assert.equal(storage.value, null);
  });
});

/* ------------------------------------------------------------------ */
describe('Sign-in methods endpoints', () => {
  test('each action hits its endpoint with the right method and body', async () => {
    const storage = memoryStorage({ refreshToken: 'r', deviceId: 'd', userId: 'u1' });
    const f = fakeServer((path) => (path === '/auth/refresh' ? json(200, payload('u1')) : json(200, { user: payload().user, sent: true, expiresInMinutes: 10, resendAfterSeconds: 60 })));
    const a = authApi(createApiClient({ baseUrl: 'http://api.test', storage, fetch: f }));
    await a.methods();
    await a.requestEmailVerification();
    await a.verifyEmail('111111');
    await a.requestPasswordCode();
    await a.setPassword('Moonlight#2027', { code: '222222' });
    await a.setPassword('Moonlight#2028', { currentPassword: 'Moonlight#2027' });
    await a.changeUsername('new.name');
    await a.changeMobile('+919700012345');
    await a.changeName('New Name');
    await a.linkGoogleToMe('id.token.sig');
    const seen = f.calls.filter((c) => c.path !== '/auth/refresh').map((c) => `${c.method} ${c.path}`);
    assert.deepEqual(seen, [
      'GET /auth/methods',
      'POST /auth/email/verify/request',
      'POST /auth/email/verify',
      'POST /auth/password/code',
      'POST /auth/password/set',
      'POST /auth/password/set',
      'PUT /auth/username',
      'PUT /auth/mobile',
      'PATCH /users/me',
      'POST /auth/methods/google',
    ]);
    const sets = f.calls.filter((c) => c.path === '/auth/password/set').map((c) => c.body);
    assert.deepEqual(sets[0], { newPassword: 'Moonlight#2027', code: '222222' });
    assert.deepEqual(sets[1], { newPassword: 'Moonlight#2028', currentPassword: 'Moonlight#2027' });
  });
});
