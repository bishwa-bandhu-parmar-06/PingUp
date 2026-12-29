/** Profile photo (own uploads only, live update) and WhatsApp-style About history. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DEFAULT_ABOUT } from '../src/db/schema.js';
import { ABOUT_HISTORY_MAX } from '../src/services/user.service.js';
import { auth, connect, pair, signup, startTestServer, waitFor, type TestServer } from './helpers.js';

const mediaDir = mkdtempSync(path.join(tmpdir(), 'pingup-avatar-'));
let s: TestServer;
before(async () => { s = await startTestServer({ MEDIA_DIR: mediaDir }); });
after(async () => {
  await s.close();
  rmSync(mediaDir, { recursive: true, force: true });
});
const api = () => s.api;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(996, 7)]);

async function uploadAvatar(u: { accessToken: string }) {
  const t = (await api().post('/api/v1/media/upload-url').set(auth(u)).send({ purpose: 'avatar', mimeType: 'image/jpeg', size: JPEG.length })).body;
  const url = new URL(t.uploadUrl);
  const put = await api().put(url.pathname + url.search).set('Content-Type', 'image/jpeg').send(JPEG);
  assert.ok(put.status < 300, JSON.stringify(put.body));
  return t.publicUrl as string;
}

describe('profile photo', { timeout: 30_000 }, () => {
  test('set from my own avatar upload → in /users/me, visible to contacts, live "user:updated"; remove → null', async () => {
    const { a, b } = await pair(s);
    const sock = await connect(s, b);
    try {
      const url = await uploadAvatar(a);
      const updated = waitFor<{ userId: string; avatarChanged?: boolean }>(sock, 'user:updated', (p) => p.userId === a.id && !!p.avatarChanged);
      const r = await api().patch('/api/v1/users/me').set(auth(a)).send({ avatarUrl: url });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      await updated;
      assert.equal((await api().get('/api/v1/users/me').set(auth(a))).body.avatarUrl, url, 'survives a restart (server copy)');
      assert.equal((await api().get(`/api/v1/users/${a.id}`).set(auth(b))).body.avatarUrl, url);
      assert.equal((await api().patch('/api/v1/users/me').set(auth(a)).send({ avatarUrl: null })).body.avatarUrl, null);
    } finally {
      sock.disconnect();
    }
  });

  test('refused: someone else’s photo, a message file, any outside URL', async () => {
    const a = await signup(s);
    const other = await signup(s);
    const theirs = await uploadAvatar(other);
    for (const avatarUrl of [theirs, theirs.replace('/avatar/', '/message/'), 'https://tracker.example.com/pixel.png']) {
      const r = await api().patch('/api/v1/users/me').set(auth(a)).send({ avatarUrl });
      assert.equal(r.status, 400, avatarUrl);
      assert.equal(r.body.error.code, 'invalid_avatar');
    }
  });
});

describe('group icon', { timeout: 30_000 }, () => {
  test('set from my own upload; refused for someone else’s photo or an outside URL', async () => {
    const { a, b } = await pair(s);
    const g = await api().post('/api/v1/groups').set(auth(a)).send({ title: 'Trip', memberIds: [b.id] });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    const gid = g.body.id ?? g.body.chat?.id;
    const mine = await uploadAvatar(a);
    const ok = await api().patch(`/api/v1/groups/${gid}`).set(auth(a)).send({ avatarUrl: mine });
    assert.ok(ok.status < 300, JSON.stringify(ok.body));
    const theirs = await uploadAvatar(b);
    for (const avatarUrl of [theirs, 'https://tracker.example.com/pixel.png']) {
      const r = await api().patch(`/api/v1/groups/${gid}`).set(auth(a)).send({ avatarUrl });
      assert.equal(r.status, 400, avatarUrl);
      assert.equal(r.body.error.code, 'invalid_avatar');
    }
    const bad = await api().post('/api/v1/groups').set(auth(a)).send({ title: 'X', memberIds: [b.id], avatarUrl: theirs });
    assert.equal(bad.status, 400);
  });
});

describe('About history', { timeout: 30_000 }, () => {
  const setAbout = (u: { accessToken: string }, about: string) => api().patch('/api/v1/users/me').set(auth(u)).send({ about });
  const history = async (u: { accessToken: string }) => (await api().get('/api/v1/users/me/about-history').set(auth(u))).body.items as { id: string; text: string }[];

  test('every About is remembered once, newest first; reusing one moves it to the top', async () => {
    const a = await signup(s);
    await setAbout(a, 'Available');
    await setAbout(a, 'At work 💼');
    await setAbout(a, 'Battery about to die');
    await setAbout(a, 'Available');
    assert.deepEqual((await history(a)).map((h) => h.text), ['Available', 'Battery about to die', 'At work 💼']);
  });

  test('everyone starts with the standard About; it is never blank; strangers see it, but not my own words', async () => {
    const a = await signup(s);
    const stranger = await signup(s);
    const seen = async () => (await api().get(`/api/v1/users/${a.id}`).set(auth(stranger))).body.about;
    assert.equal((await api().get('/api/v1/users/me').set(auth(a))).body.about, DEFAULT_ABOUT);
    assert.equal(await seen(), DEFAULT_ABOUT);
    await setAbout(a, 'At work');
    assert.equal(await seen(), null);
    assert.equal((await setAbout(a, '  ')).body.about, DEFAULT_ABOUT);
    assert.deepEqual((await history(a)).map((h) => h.text), ['At work']);
    await api().patch('/api/v1/users/me/settings').set(auth(a)).send({ privacy: { about: 'nobody' } });
    assert.equal(await seen(), null);
  });

  test('delete one, clear all; only my own entries; needs auth', async () => {
    const a = await signup(s);
    const b = await signup(s);
    await setAbout(a, 'One');
    await setAbout(a, 'Two');
    await setAbout(b, 'Bee');
    const [two] = await history(a);
    assert.equal((await api().delete(`/api/v1/users/me/about-history/${two.id}`).set(auth(b))).status, 404, 'not someone else’s');
    assert.equal((await api().delete(`/api/v1/users/me/about-history/${two.id}`).set(auth(a))).status, 204);
    assert.deepEqual((await history(a)).map((h) => h.text), ['One']);
    assert.equal((await api().delete('/api/v1/users/me/about-history').set(auth(a))).status, 204);
    assert.deepEqual(await history(a), []);
    assert.deepEqual((await history(b)).map((h) => h.text), ['Bee']);
    assert.equal((await api().get('/api/v1/users/me/about-history')).status, 401);
  });

  test(`keeps the newest ${ABOUT_HISTORY_MAX}`, async () => {
    const a = await signup(s);
    for (let i = 0; i <= ABOUT_HISTORY_MAX; i++) await setAbout(a, `About ${i}`);
    const h = await history(a);
    assert.equal(h.length, ABOUT_HISTORY_MAX);
    assert.equal(h[0].text, `About ${ABOUT_HISTORY_MAX}`);
    assert.ok(!h.some((x) => x.text === 'About 0'));
  });
});
