/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ApiError, createApiClient, type StoredSession, type TokenStorage } from '../src/services/api/client';
import { identifierKind, isOtpCode, validateMobile } from '../src/lib/validation';

function memoryStorage(initial: StoredSession | null = null): TokenStorage & { value: StoredSession | null } {
  const s = {
    value: initial,
    get: async () => s.value,
    set: async (v: StoredSession) => { s.value = v; },
    clear: async () => { s.value = null; },
  };
  return s;
}

const json = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const authPayload = (n: number) => ({ accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresIn: 1800, deviceId: 'dev-1', user: { id: 'u1', name: 'A', username: 'a', email: 'a@x.io', mobile: '+911', about: '', avatarUrl: null } });

/** Scripted fake server: records calls, answers via handler. */
function fakeFetch(handler: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { path: string; auth?: string; body?: any }[] = [];
  const f = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const path = String(url).replace('http://api.test/api/v1', '');
    const headers = init.headers as Record<string, string> | undefined;
    calls.push({ path, auth: headers?.Authorization, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return handler(path, init);
  }) as typeof fetch;
  return Object.assign(f, { calls });
}

describe('api client: persistent sessions', () => {
  test('refreshes silently on start (no access token yet) and stores the rotated refresh token', async () => {
    const storage = memoryStorage({ refreshToken: 'refresh-0', deviceId: 'dev-1' });
    const f = fakeFetch((path) => (path === '/auth/refresh' ? json(200, authPayload(1)) : json(200, { ok: true })));
    const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: f });
    await api.request('/users/me');
    assert.deepEqual(f.calls.map((c) => c.path), ['/auth/refresh', '/users/me']);
    assert.equal(f.calls[0].body.refreshToken, 'refresh-0');
    assert.equal(f.calls[1].auth, 'Bearer access-1');
    assert.equal(storage.value?.refreshToken, 'refresh-1');
  });

  test('concurrent requests share ONE refresh (rotation-safe single flight)', async () => {
    const storage = memoryStorage({ refreshToken: 'refresh-0', deviceId: 'dev-1' });
    let refreshes = 0;
    const f = fakeFetch(async (path) => {
      if (path === '/auth/refresh') {
        refreshes++;
        await new Promise((r) => setTimeout(r, 20));
        return json(200, authPayload(refreshes));
      }
      return json(200, { ok: true });
    });
    const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: f });
    await Promise.all([api.request('/a'), api.request('/b'), api.request('/c'), api.getAccessToken()]);
    assert.equal(refreshes, 1);
  });

  test('expired access token mid-session → refresh and retry once', async () => {
    const storage = memoryStorage();
    let first = true;
    const f = fakeFetch((path, init) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      if (path === '/auth/refresh') return json(200, authPayload(2));
      if (path === '/chats' && auth === 'Bearer access-1' && first) {
        first = false;
        return json(401, { error: { code: 'token_expired', message: 'expired' } });
      }
      return json(200, { chats: [] });
    });
    const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: f });
    await api.adopt(authPayload(1));
    const r = await api.request<{ chats: unknown[] }>('/chats');
    assert.deepEqual(r, { chats: [] });
    assert.deepEqual(f.calls.map((c) => c.path), ['/chats', '/auth/refresh', '/chats']);
  });

  test('network errors and 5xx never log the user out', async () => {
    const storage = memoryStorage({ refreshToken: 'refresh-0', deviceId: 'dev-1' });
    let ended = 0;
    const offline = createApiClient({ baseUrl: 'http://api.test', storage, fetch: (async () => { throw new TypeError('Network request failed'); }) as typeof fetch, onSessionEnded: () => ended++ });
    await assert.rejects(offline.request('/chats'), (e: ApiError) => e.isNetwork);
    const down = createApiClient({ baseUrl: 'http://api.test', storage, fetch: fakeFetch(() => json(503, { error: { code: 'unavailable', message: 'down' } })), onSessionEnded: () => ended++ });
    await assert.rejects(down.request('/chats'), (e: ApiError) => e.status === 503);
    assert.equal(ended, 0);
    assert.equal(storage.value?.refreshToken, 'refresh-0', 'session kept');
  });

  test('a revoked refresh token ends the session (logout elsewhere / password reset)', async () => {
    const storage = memoryStorage({ refreshToken: 'refresh-0', deviceId: 'dev-1' });
    const reasons: string[] = [];
    const api = createApiClient({
      baseUrl: 'http://api.test', storage, onSessionEnded: (r) => reasons.push(r),
      fetch: fakeFetch(() => json(401, { error: { code: 'invalid_refresh_token', message: 'Please log in again' } })),
    });
    await assert.rejects(api.request('/chats'), (e: ApiError) => e.status === 401);
    assert.equal(storage.value, null);
    assert.deepEqual(reasons, ['invalid_refresh_token']);
  });

  test('logout revokes on the server and clears local state, even offline', async () => {
    const storage = memoryStorage({ refreshToken: 'refresh-9', deviceId: 'dev-1' });
    const f = fakeFetch(() => json(204, undefined));
    const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: f });
    await api.logout();
    assert.equal(f.calls[0].path, '/auth/logout');
    assert.equal(f.calls[0].body.refreshToken, 'refresh-9');
    assert.equal(storage.value, null);

    const storage2 = memoryStorage({ refreshToken: 'r', deviceId: 'd' });
    const offline = createApiClient({ baseUrl: 'http://api.test', storage: storage2, fetch: (async () => { throw new TypeError('offline'); }) as typeof fetch });
    await offline.logout();
    assert.equal(storage2.value, null);
  });

  test('an offline logout queues its refresh token and revokes it once back online', async () => {
    const queue = { list: [] as string[], get: async () => queue.list, set: async (t: string[]) => { queue.list = t; } };
    const storage = memoryStorage({ refreshToken: 'lost-1', deviceId: 'dev-1', userId: 'u1' });
    let online = false;
    const f = fakeFetch(() => { if (!online) throw new TypeError('offline'); return json(204, undefined); });
    const ended: [string, string | undefined][] = [];
    const api = createApiClient({ baseUrl: 'http://api.test', storage, fetch: f, revokeQueue: queue, onSessionEnded: (r, u) => ended.push([r, u]) });
    await api.logout();
    assert.equal(storage.value, null, 'signed out locally anyway');
    assert.deepEqual(queue.list, ['lost-1']);
    assert.deepEqual(ended, [['logged_out', 'u1']], 'the ended session’s user id is reported');
    await api.flushRevokes();
    assert.deepEqual(queue.list, ['lost-1'], 'kept while still offline');
    online = true;
    await api.flushRevokes();
    assert.deepEqual(queue.list, []);
    assert.equal(f.calls.at(-1)?.path, '/auth/logout');
    assert.equal(f.calls.at(-1)?.body.refreshToken, 'lost-1');
  });

  test('field errors from the server are exposed for the form', async () => {
    const api = createApiClient({
      baseUrl: 'http://api.test', storage: memoryStorage(),
      fetch: fakeFetch(() => json(409, { error: { code: 'mobile_taken', message: 'That mobile number is already registered', details: { field: 'mobile' } } })),
    });
    const err = await api.request('/auth/signup', { auth: false, body: {} }).catch((e) => e as ApiError);
    assert.ok(err instanceof ApiError);
    assert.equal(err.fieldError('mobile'), 'That mobile number is already registered');
    assert.equal(err.fieldError('email'), undefined);
  });
});

describe('auth validation helpers', () => {
  test('identifier kinds', () => {
    assert.equal(identifierKind('aditya.v'), 'username');
    assert.equal(identifierKind('@aditya.v'), 'username');
    assert.equal(identifierKind('you@email.com'), 'email');
    assert.equal(identifierKind('+91 98765 43210'), 'mobile');
    assert.equal(identifierKind('9876543210'), 'mobile');
    assert.equal(identifierKind(''), null);
    assert.equal(identifierKind('a'), null);
  });
  test('mobile numbers and OTP codes', () => {
    assert.ok(!validateMobile('+1 (415) 555-0100').ok); // India only for now
    assert.ok(validateMobile('98765 43210').ok);
    assert.ok(!validateMobile('5876543210').ok); // Indian mobiles start 6–9
    assert.ok(!validateMobile('12345').ok);
    assert.ok(!validateMobile('98765abc10').ok);
    assert.ok(isOtpCode('012345'));
    assert.ok(!isOtpCode('12345'));
    assert.ok(!isOtpCode('12345a'));
  });
});
