/// <reference types="node" />
/** Text status styles, and scheduled statuses (stored by the server, posted at their time to the audience of then). */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { keyFromMediaUrl } from '../src/services/media.service.js';
import { publishDueStatuses } from '../src/services/status.service.js';
import { auth, connect, pair, signup, startTestServer, waitFor, type TestServer } from './helpers.js';

const mediaDir = mkdtempSync(path.join(tmpdir(), 'pingup-sched-'));
let s: TestServer;
before(async () => { s = await startTestServer({ MEDIA_DIR: mediaDir }); });
after(async () => {
  await s.close();
  rmSync(mediaDir, { recursive: true, force: true });
});
const api = () => s.api;
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const later = (m: number) => new Date(Date.now() + m * 60_000);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(996, 7)]);

describe('text status style', { timeout: 20_000 }, () => {
  test('gradient, alignment and the script font reach viewers; bad values refused', async () => {
    const { a, b } = await pair(s);
    const body = { kind: 'text', text: 'Hello', background: '#7C3AED', font: 'script', style: { gradient: ['#7C3AED', '#DB2777'], align: 'left' } };
    const r = await api().post('/api/v1/statuses').set(auth(a)).send(body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const seen = (await api().get('/api/v1/statuses').set(auth(b))).body.updates[0].statuses[0];
    assert.equal(seen.font, 'script');
    assert.equal(seen.background, '#7C3AED', 'old apps still get a solid colour');
    assert.deepEqual(seen.style, { gradient: ['#7C3AED', '#DB2777'], align: 'left' });
    assert.equal((await api().post('/api/v1/statuses').set(auth(a)).send({ ...body, style: { gradient: ['red', '#000000'] } })).status, 400);
    assert.equal((await api().post('/api/v1/statuses').set(auth(a)).send({ ...body, style: { align: 'justify' } })).status, 400);
    // a style only applies to text statuses
    const plain = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'text', text: 'plain' });
    assert.equal(plain.body.style, null);
  });
});

describe('scheduled statuses', { timeout: 60_000 }, () => {
  test('time window enforced; hidden until due; published once, to the owner’s socket too', async () => {
    const { a, b } = await pair(s);
    const post = (publishAt: string) => api().post('/api/v1/statuses/scheduled').set(auth(a)).send({ kind: 'text', text: 'Later', background: '#1D4ED8', publishAt, clientId: `c${publishAt}` });
    assert.equal((await post(inMin(1))).body.error.code, 'schedule_too_soon');
    assert.equal((await post(inMin(8 * 24 * 60))).body.error.code, 'schedule_too_far');
    const r = await post(inMin(30));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    // a retry with the same clientId → the same row
    const again = await api().post('/api/v1/statuses/scheduled').set(auth(a)).send({ kind: 'text', text: 'Later', publishAt: inMin(40), clientId: `c${r.body.publishAt}` });
    assert.equal(again.body.id, r.body.id);
    const list = (await api().get('/api/v1/statuses/scheduled').set(auth(a))).body.scheduled;
    assert.equal(list.length, 1);
    assert.equal(list[0].text, 'Later');
    // nobody sees it yet, and someone else can't read or touch my list
    assert.equal((await api().get('/api/v1/statuses').set(auth(b))).body.updates.length, 0);
    assert.equal((await api().get('/api/v1/statuses/scheduled').set(auth(b))).body.scheduled.length, 0);
    assert.equal((await api().delete(`/api/v1/statuses/scheduled/${r.body.id}`).set(auth(b))).status, 404);
    // edit the time
    const moved = await api().patch(`/api/v1/statuses/scheduled/${r.body.id}`).set(auth(a)).send({ publishAt: inMin(60) });
    assert.equal(moved.status, 200);
    assert.ok(Date.parse(moved.body.publishAt) > Date.now() + 50 * 60_000);
    assert.equal((await api().patch(`/api/v1/statuses/scheduled/${r.body.id}`).set(auth(a)).send({ publishAt: inMin(2) })).status, 400);
    // not due yet
    assert.equal(await publishDueStatuses(s.ctx, later(30)), 0);
    const so = await connect(s, a);
    try {
      const published = waitFor(so, 'status:published', (p) => p.scheduledId === r.body.id);
      assert.equal(await publishDueStatuses(s.ctx, later(61)), 1);
      const p = await published;
      assert.equal(p.status.text, 'Later');
    } finally {
      so.close();
    }
    assert.equal(await publishDueStatuses(s.ctx, later(61)), 0, 'published once');
    const feed = (await api().get('/api/v1/statuses').set(auth(b))).body.updates;
    assert.equal(feed[0].statuses.length, 1);
    assert.equal(feed[0].statuses[0].background, '#1D4ED8');
    assert.equal((await api().get('/api/v1/statuses/scheduled').set(auth(a))).body.scheduled.length, 0);
    // the owner's copy carries the phone's id (the archive matches on it)
    assert.ok((await api().get('/api/v1/statuses').set(auth(a))).body.mine[0].clientId);
  });

  test('audience is worked out at publish time (close friends added, someone blocked)', async () => {
    const { a, b } = await pair(s);
    const c = await signup(s);
    await api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: c.id });
    await api().post('/api/v1/chats/direct').set(auth(c)).send({ userId: a.id });
    const cf = await api().post('/api/v1/statuses/scheduled').set(auth(a)).send({ kind: 'text', text: 'CF only', audience: 'close_friends', publishAt: inMin(10) });
    assert.equal(cf.status, 201, JSON.stringify(cf.body));
    const all = await api().post('/api/v1/statuses/scheduled').set(auth(a)).send({ kind: 'text', text: 'Everyone', publishAt: inMin(10) });
    assert.equal(all.status, 201);
    // after scheduling: b becomes a close friend, a blocks c
    await api().put('/api/v1/statuses/close-friends').set(auth(a)).send({ userIds: [b.id] });
    await api().put(`/api/v1/users/${c.id}/block`).set(auth(a));
    assert.equal(await publishDueStatuses(s.ctx, later(11)), 2);
    const bSees = (await api().get('/api/v1/statuses').set(auth(b))).body.updates[0].statuses.map((x: { text: string }) => x.text).sort();
    assert.deepEqual(bSees, ['CF only', 'Everyone']);
    assert.equal((await api().get('/api/v1/statuses').set(auth(c))).body.updates.length, 0);
  });

  test('a mention of someone who can no longer see it is dropped, not a failure', async () => {
    const { a, b } = await pair(s);
    const r = await api().post('/api/v1/statuses/scheduled').set(auth(a)).send({ kind: 'text', text: 'hi @b', mentions: [b.id], publishAt: inMin(10) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await api().put('/api/v1/statuses/audience').set(auth(a)).send({ audience: 'except', except: [b.id] });
    assert.equal(await publishDueStatuses(s.ctx, later(11)), 1);
    const mine = (await api().get('/api/v1/statuses').set(auth(a))).body.mine;
    assert.deepEqual(mine[0].mentions, []);
  });

  test('cancelling deletes the uploaded photo; a published one keeps it', async () => {
    const a = await signup(s);
    const upload = async () => {
      const t = (await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'status', mimeType: 'image/jpeg', size: JPEG.length })).body;
      const u = new URL(t.uploadUrl);
      await api().put(u.pathname + u.search).set('Content-Type', 'image/jpeg').send(JPEG);
      const file = path.join(mediaDir, keyFromMediaUrl(t.publicUrl)!);
      assert.ok(existsSync(file));
      const r = await api().post('/api/v1/statuses/scheduled').set(auth(a)).send({ kind: 'image', caption: 'soon', media: { url: t.publicUrl, key: t.key, mimeType: 'image/jpeg', size: JPEG.length }, publishAt: inMin(20) });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return { id: r.body.id as string, file };
    };
    const one = await upload();
    assert.equal((await api().delete(`/api/v1/statuses/scheduled/${one.id}`).set(auth(a))).status, 204);
    assert.equal(existsSync(one.file), false);
    const two = await upload();
    assert.equal(await publishDueStatuses(s.ctx, later(21)), 1);
    assert.ok(existsSync(two.file));
    // wrong media type is refused when scheduling, not at publish time
    const bad = await api().post('/api/v1/statuses/scheduled').set(auth(a)).send({ kind: 'voice', media: { url: 'http://127.0.0.1/x.jpg', mimeType: 'image/jpeg', size: 10 }, publishAt: inMin(20) });
    assert.equal(bad.status, 400);
  });
});
