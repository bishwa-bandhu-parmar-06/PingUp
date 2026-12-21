/// <reference types="node" />
/**
 * End to end: "Continue with Google" (server-side ID-token check, stubbed verifier) → one-time
 * Complete Profile → hashed contact sync from a phone book → open the 1-to-1 chat — the app's real
 * API client, auth helpers and contact matcher against a real backend.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { matchContacts } from '@/lib/contactSync';
import { authApi } from '@/services/api/auth';
import { ApiError, createApiClient, type StoredSession } from '@/services/api/client';

const BACKEND = path.resolve(__dirname, '../../../backend');
const helpersPath = path.join(BACKEND, 'tests/helpers.ts');
const HAS_BACKEND = existsSync(helpersPath) && existsSync(path.join(BACKEND, 'node_modules'));

type Identity = { sub: string; email: string; emailVerified: boolean; name?: string; picture?: string };
interface Helpers {
  startTestServer: (env?: Record<string, string>, opts?: { google?: { verify: (t: string) => Promise<Identity> } }) => Promise<{ url: string; close: () => Promise<void> }>;
  signup: (s: unknown, over?: { name?: string; mobile?: string }) => Promise<{ id: string; mobile: string }>;
}

/** Test double for Google: the "ID token" carries its claims in the middle segment (the server code path is the real one). */
const stub = {
  verify: async (t: string): Promise<Identity> => {
    const id = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()) as Identity;
    if (!id.sub) throw Object.assign(new Error('bad'), { status: 401 });
    return id;
  },
};
const googleToken = (id: Partial<Identity> & { sub: string; email: string }) =>
  `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ emailVerified: true, ...id })).toString('base64url')}.sig`;

function phone(url: string) {
  let stored: StoredSession | null = null;
  const api = createApiClient({ baseUrl: url, storage: { get: async () => stored, set: async (s) => { stored = s; }, clear: async () => { stored = null; } } });
  return { api, auth: authApi(api, { name: 'E2E phone', platform: 'android' }), session: () => stored };
}
const sha = async (s: string) => createHash('sha256').update(s).digest('hex');

describe('Google sign-in + contact discovery against the real backend', { skip: !HAS_BACKEND && 'backend not installed next to frontend', timeout: 60_000 }, () => {
  let server: Awaited<ReturnType<Helpers['startTestServer']>>;
  let h: Helpers;
  const priyaMobile = `+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

  before(async () => {
    h = (await import(pathToFileURL(helpersPath).href)) as Helpers;
    server = await h.startTestServer({}, { google: stub });
  });
  after(async () => { await server?.close(); });

  it('first Google sign-in → needs mobile → complete profile → returning sign-in skips setup', async () => {
    const p = phone(server.url);
    const id = { sub: `g-${Date.now()}`, email: `priya.${Date.now()}@gmail.com`, name: 'Priya Sharma' };
    const first = await p.auth.google(googleToken(id));
    assert.equal(first.isNewUser, true);
    assert.equal(first.needsMobileSetup, true);
    assert.ok(p.session()?.refreshToken, 'persistent session stored');

    // the app's format: user typed "+91 " then the national number with spaces
    const done = await p.auth.completeProfile(priyaMobile.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2'));
    assert.equal(done.needsMobileSetup, false);
    assert.equal(done.user.mobile, priyaMobile);

    const again = phone(server.url);
    const second = await again.auth.google(googleToken(id));
    assert.equal(second.isNewUser, false);
    assert.equal(second.needsMobileSetup, false);
    assert.equal(second.user.id, first.user.id);
  });

  it('a second account can’t claim the same mobile number', async () => {
    const p = phone(server.url);
    await p.auth.google(googleToken({ sub: `g2-${Date.now()}`, email: `other.${Date.now()}@gmail.com` }));
    await assert.rejects(p.auth.completeProfile(priyaMobile), (e) => e instanceof ApiError && e.status === 409 && e.code === 'mobile_taken');
  });

  it('phone book sync finds friends on PingUp, lists the rest to invite, and opens the chat', async () => {
    const rahul = await h.signup(server, { name: 'Rahul Password' }); // password account, also discoverable
    const me = phone(server.url);
    await me.auth.google(googleToken({ sub: `g3-${Date.now()}`, email: `me.${Date.now()}@gmail.com`, name: 'Me' }));
    const sent: string[] = [];
    const r = await matchContacts(
      [
        { name: 'Priya ❤️', numbers: [`0${priyaMobile.slice(3, 8)} ${priyaMobile.slice(8)}`] }, // saved without +91
        { name: 'Rahul', numbers: [rahul.mobile] },
        { name: 'Dentist', numbers: ['+91 90000 00001'] },
      ],
      { hash: sha, request: async (hashes) => { sent.push(...hashes); return me.auth.syncContacts(hashes); } },
    );
    assert.deepEqual(r.onPingUp.map((m) => m.contactName).sort(), ['Priya ❤️', 'Rahul']);
    assert.deepEqual(r.invite.map((c) => c.contactName), ['Dentist']);
    assert.ok(sent.every((x) => /^[a-f0-9]{64}$/.test(x)), 'only hashes were sent');

    const priya = r.onPingUp.find((m) => m.contactName === 'Priya ❤️')!.user;
    assert.deepEqual(Object.keys(priya).sort(), ['about', 'avatarUrl', 'id', 'mobileHash', 'name', 'username']);
    const chat = await me.api.request<{ id: string }>('/chats/direct', { body: { userId: priya.id } });
    assert.ok(chat.id, 'tapping "On PingUp" opens a 1-to-1 chat');
  });
});
