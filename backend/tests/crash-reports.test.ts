/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { crashReports } from '../src/db/schema.js';
import { scrubServerSide } from '../src/services/crashReport.service.js';
import { auth, signup, startTestServer, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const api = () => s.api;
const T = { timeout: 60_000 };

const report = (over: Record<string, unknown> = {}) => ({
  kind: 'native_crash', errorName: 'java.lang.IllegalStateException',
  frames: ['app.pingup.notify.Notifier.show(Notifier.kt:120)', 'Chat@index.android.bundle:1:2345'],
  appVersion: '1.4.2', osVersion: 'Android 15', deviceModel: 'Pixel 8', at: Date.now() - 1000, ...over,
});

describe('opt-in crash reports', T, () => {
  test('signed in only; validated; stored', async () => {
    const u = await signup(s);
    assert.equal((await api().post('/api/v1/crash-reports').send({ reports: [report()] })).status, 401);
    const ok = await api().post('/api/v1/crash-reports').set(auth(u)).send({ reports: [report(), report({ kind: 'js_fatal', errorName: 'TypeError' })] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const rows = await s.ctx.db.select().from(crashReports).where(eq(crashReports.userId, u.id));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.find((r) => r.kind === 'native_crash')!.frames, report().frames);
  });

  test('refuses free text, extra fields, too many and too big', async () => {
    const u = await signup(s);
    const post = (body: unknown) => api().post('/api/v1/crash-reports').set(auth(u)).send(body as object);
    assert.equal((await post({ reports: [] })).status, 400);
    assert.equal((await post({ reports: Array.from({ length: 6 }, () => report()) })).status, 400);
    assert.equal((await post({ reports: [report({ kind: 'whatever' })] })).status, 400);
    assert.equal((await post({ reports: [report({ errorName: 'x'.repeat(201) })] })).status, 400);
    assert.equal((await post({ reports: [report({ frames: Array.from({ length: 31 }, () => 'a.b(C.kt:1)') })] })).status, 400);
    // a message-like string with quotes / newlines isn't a frame
    assert.equal((await post({ reports: [report({ frames: ['hello "Priya"\nhow are you'] })] })).status, 400);
    // unknown keys (e.g. a message) are dropped, never stored
    assert.equal((await post({ reports: [report({ message: 'secret text' })] })).status, 201);
    const rows = await s.ctx.db.select().from(crashReports).where(eq(crashReports.userId, u.id));
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows[0]).includes('secret text'));
  });

  test('server-side scrub masks anything that slipped through', async () => {
    assert.equal(scrubServerSide('at /Users/priya/app/x.js'), 'at /Users/[user]/app/[file].js');
    // same rules as the phone (frontend crashReportsCore.ts)
    assert.equal(scrubServerSide('/data/user/0/app.pingup.mobile/files/IMG_priya.jpg'), '/data/user/0/[app]/files/[file].jpg');
    assert.equal(scrubServerSide('https://pingup.app/u/priya_k ok'), 'https://pingup.app/u/[user] ok');
    assert.equal(scrubServerSide('/users/by-username/rahul99'), '/users/by-username/[user]');
    assert.equal(scrubServerSide('connect 192.168.1.5:8081 failed'), 'connect [ip] failed');
    assert.equal(scrubServerSide('[fe80::1c2a:3b4c]:443 x'), '[ip] x');
    assert.equal(scrubServerSide('priya@gmail.com:5 x'), '[email]:5 x');
    assert.equal(scrubServerSide('GET /api/v1/users/home/feed'), 'GET /api/v1/users/home/feed');
    assert.equal(scrubServerSide('ChatScreen@index.android.bundle:1:234567'), 'ChatScreen@index.android.bundle:1:234567');
    assert.equal(scrubServerSide('a@b.com'), '[email]');
    assert.equal(scrubServerSide('+91 98765 43210'), '[phone]');
  });

  test('masking that makes text longer is cut to the column, never a server error', async () => {
    const u = await signup(s);
    const long = 'a@b.co '.repeat(28).trim(); // 195 chars, longer once each email becomes [email]
    const r = await api().post('/api/v1/crash-reports').set(auth(u)).send({ reports: [report({ errorName: long, frames: ['x@y.io '.repeat(42).trim()] })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const [row] = await s.ctx.db.select().from(crashReports).where(eq(crashReports.userId, u.id));
    assert.ok(row.errorName.length <= 200 && row.errorName.startsWith('[email]'));
    assert.ok(row.frames[0].length <= 300);
  });

  test('rate limited per user (20 uploads an hour)', async () => {
    const strict = await startTestServer({ RATE_LIMIT_MULTIPLIER: '1' });
    try {
      const u = await signup(strict);
      const codes: number[] = [];
      for (let i = 0; i < 21; i++) codes.push((await strict.api.post('/api/v1/crash-reports').set(auth(u)).send({ reports: [report()] })).status);
      assert.deepEqual(codes.slice(0, 20), Array(20).fill(201));
      assert.equal(codes[20], 429);
    } finally {
      await strict.close();
    }
  });

  test('deleted after 30 days by the cleanup job, and with the account', async () => {
    const [u, v] = await Promise.all([signup(s), signup(s)]);
    await api().post('/api/v1/crash-reports').set(auth(u)).send({ reports: [report()] });
    await api().post('/api/v1/crash-reports').set(auth(v)).send({ reports: [report()] });
    // age u's report past the window
    await s.ctx.db.update(crashReports).set({ createdAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(crashReports.userId, u.id));
    await s.cleanup();
    assert.equal((await s.ctx.db.select().from(crashReports).where(eq(crashReports.userId, u.id))).length, 0);
    assert.equal((await s.ctx.db.select().from(crashReports).where(eq(crashReports.userId, v.id))).length, 1);

    const del = await api().delete('/api/v1/users/me').set(auth(v)).send({ password: v.password });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal((await s.ctx.db.select().from(crashReports).where(eq(crashReports.userId, v.id))).length, 0);
  });
});
