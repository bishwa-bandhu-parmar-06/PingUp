/// <reference types="node" />
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { matchContacts, SYNC_BATCH, type MatchedUser } from '../src/lib/contactSync';
import { normalizeE164, prettyE164 } from '../src/lib/phone';
import { authApi } from '../src/services/api/auth';
import { createApiClient, type StoredSession } from '../src/services/api/client';
import { initialState, reducer } from '../src/store/reducer';

const sha = async (s: string) => createHash('sha256').update(s).digest('hex');

describe('phone normalisation (must equal the server’s E.164 → same hash)', () => {
  const cases: [string, string | undefined][] = [
    ['98765 43210', '+919876543210'],
    ['+91 98765-43210', '+919876543210'],
    ['(+91) 98765 43210', '+919876543210'],
    ['098765 43210', '+919876543210'],
    ['0091 9876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['+1 415 555 2671', '+14155552671'],
    ['+44 20 7946 0958', '+442079460958'],
    ['12345', undefined],
    ['022 2345 6789', '+912223456789'], // Indian landline (trunk 0)
    ['2345 6789', undefined], // too short to place
    ['+91 12345 67890', '+911234567890'], // well-formed international → hashed as-is (no match costs nothing)
    ['', undefined],
  ];
  for (const [raw, want] of cases) test(`${JSON.stringify(raw)} → ${want ?? 'skip'}`, () => assert.equal(normalizeE164(raw), want));

  test('pretty print', () => {
    assert.equal(prettyE164('+919876543210'), '+91 98765 43210');
    assert.equal(prettyE164('+14155552671'), '+14155552671');
  });

  const backendIdentity = path.resolve(__dirname, '../../backend/src/utils/identity.ts');
  test('agrees with the backend (libphonenumber) for every number it accepts', { skip: !existsSync(backendIdentity) && 'backend not next to frontend' }, async () => {
    const { normalizeMobile } = (await import(pathToFileURL(backendIdentity).href)) as { normalizeMobile: (s: string, c?: string) => string | undefined };
    for (const [raw] of cases) {
      const mine = normalizeE164(raw);
      const server = normalizeMobile(raw, 'IN');
      // the server is stricter about some formatting (e.g. "(+91)") — fine, it only stores its own E.164;
      // what matters is that both never produce *different* E.164 strings, and that the phone doesn't skip numbers the server takes
      if (mine && server) assert.equal(mine, server, raw);
      if (server) assert.equal(mine, server, `phone skipped a number the server accepts: ${raw}`);
    }
  });
});

describe('contact matching (hash on the phone, batches of ≤500)', () => {
  const user = (id: string, e164: string): Promise<MatchedUser> =>
    sha(e164).then((mobileHash) => ({ id, name: `User ${id}`, username: `u${id}`, avatarUrl: null, about: null, mobileHash }));

  test('splits the address book into On PingUp / Invite; only hashes leave the phone', async () => {
    const priya = await user('1', '+919811111111');
    const sent: string[][] = [];
    const r = await matchContacts(
      [
        { name: 'Priya', numbers: ['098111 11111', '+91 98222 22222'] }, // 2 numbers, one registered
        { name: 'Mom', numbers: ['+91 98333 33333'] },
        { name: 'Bad number', numbers: ['123'] },
        { name: 'Priya (work)', numbers: ['+919811111111'] }, // same person saved twice → listed once
      ],
      {
        hash: sha,
        request: async (hashes) => {
          sent.push(hashes);
          // a well-behaved server answers only with hashes it was sent; also simulate a stray one
          return [priya, await user('9', '+910000000000')].filter((u) => hashes.includes(u.mobileHash) || u.id === '9');
        },
      },
    );
    assert.deepEqual(r.onPingUp.map((m) => [m.contactName, m.user.id, m.number]), [['Priya', '1', '+919811111111']]);
    assert.deepEqual(r.invite, [{ contactName: 'Mom', number: '+919833333333' }]);
    assert.equal(r.checked, 3, 'unique valid numbers');
    for (const h of sent.flat()) assert.match(h, /^[a-f0-9]{64}$/, 'only sha256 hex is sent');
    assert.ok(!JSON.stringify(sent).includes('98111'), 'no raw digits are sent');
  });

  test('large address books go in batches of at most 500', async () => {
    const entries = Array.from({ length: 1234 }, (_, i) => ({ name: `C${i}`, numbers: [`+9190${String(i).padStart(8, '0')}`] }));
    const sizes: number[] = [];
    const r = await matchContacts(entries, { hash: sha, request: async (h) => { sizes.push(h.length); return []; }, batchSize: 10_000 });
    assert.deepEqual(sizes, [SYNC_BATCH, SYNC_BATCH, 234]);
    assert.equal(r.invite.length, 1234);
  });
});

describe('auth API: Google sign-in, complete profile, contact sync', () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  function setup(handler: (p: string, body: any) => Response) {
    let stored: StoredSession | null = null;
    const calls: { path: string; body: any; auth?: string }[] = [];
    const api = createApiClient({
      baseUrl: 'http://api.test',
      storage: { get: async () => stored, set: async (v) => { stored = v; }, clear: async () => { stored = null; } },
      fetch: (async (url: string, init: RequestInit = {}) => {
        const p = String(url).replace('http://api.test/api/v1', '');
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ path: p, body, auth: (init.headers as Record<string, string> | undefined)?.Authorization });
        return handler(p, body);
      }) as typeof fetch,
    });
    return { a: authApi(api, { name: 'Test', platform: 'android' }), calls, stored: () => stored };
  }
  const session = { accessToken: 'acc-1', refreshToken: 'ref-1', expiresIn: 1800, deviceId: 'd1', user: { id: 'u1', name: 'G User', username: 'g.user', email: 'g@gmail.com', mobile: null, about: '', avatarUrl: null, needsMobileSetup: true } };

  test('Google: sends the ID token, stores the persistent session, reports needsMobileSetup', async () => {
    const { a, calls, stored } = setup(() => json(201, { ...session, needsMobileSetup: true, isNewUser: true }));
    const r = await a.google('eyJ.header.sig');
    assert.equal(calls[0].path, '/auth/google');
    assert.equal(calls[0].body.idToken, 'eyJ.header.sig');
    assert.deepEqual(calls[0].body.device, { name: 'Test', platform: 'android' });
    assert.equal(r.needsMobileSetup, true);
    assert.equal(stored()?.refreshToken, 'ref-1', 'refresh token kept → stays logged in');
  });

  test('complete profile + contact sync use the signed-in session', async () => {
    const { a, calls } = setup((p) =>
      p === '/auth/google' ? json(200, { ...session, needsMobileSetup: true, isNewUser: false })
        : p === '/auth/complete-profile' ? json(200, { user: { ...session.user, mobile: '+919876543210' }, needsMobileSetup: false })
          : json(200, { matches: [{ id: 'u2', name: 'F', username: 'f', avatarUrl: null, about: null, mobileHash: 'a'.repeat(64) }] }));
    await a.google('eyJ.header.sig');
    const done = await a.completeProfile('+919876543210', 'new.name');
    assert.equal(done.needsMobileSetup, false);
    assert.deepEqual(calls[1].body, { mobile: '+919876543210', username: 'new.name' });
    assert.equal(calls[1].auth, 'Bearer acc-1');
    await a.completeProfile('+919876543210');
    assert.deepEqual(calls[2].body, { mobile: '+919876543210' }, 'username omitted when not given');
    const m = await a.syncContacts(['a'.repeat(64)]);
    assert.equal(calls[3].path, '/contacts/sync');
    assert.equal(m[0].id, 'u2');
  });

  test('store flag drives the one-time "Complete your profile" screen', () => {
    let s = initialState({ live: true });
    assert.equal(s.needsMobileSetup, false);
    s = reducer(s, { type: 'SET_NEEDS_MOBILE', value: true });
    assert.equal(s.needsMobileSetup, true);
    s = reducer(s, { type: 'SET_NEEDS_MOBILE', value: false });
    assert.equal(s.needsMobileSetup, false);
  });
});
