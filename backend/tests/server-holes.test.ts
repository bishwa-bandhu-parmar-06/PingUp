/// <reference types="node" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { MIGRATIONS_DIR } from '../src/db/index.js';
import { chatMembers } from '../src/db/schema.js';
import { relaySend } from '../src/services/relay.service.js';
import { auth, cid, send, signup, startTestServer, type TestServer, type TestUser } from './helpers.js';

/** Security holes found in the December 2026 review: each stays closed. */

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });

const api = () => s.api;
const open = (a: TestUser, b: TestUser) => api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id });
const profileOf = async (viewer: TestUser, of: TestUser) => (await api().get(`/api/v1/users/${of.id}`).set(auth(viewer))).body;
const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64');

describe('a stranger can’t make themselves my contact', { timeout: 30_000 }, () => {
  test('opening a chat with me alone shows them nothing; my reply does', async () => {
    const [me, stranger] = [await signup(s), await signup(s)];
    await api().patch('/api/v1/users/me').set(auth(me)).send({ about: 'Private about' });
    await api().patch('/api/v1/users/me/settings').set(auth(me)).send({ privacy: { about: 'contacts', lastSeen: 'contacts', groups: 'contacts' } });
    const chatId = (await open(stranger, me)).body.id as string;
    assert.equal((await send(s, stranger, chatId, 'hi')).status, 201);
    assert.equal((await profileOf(stranger, me)).about, null);

    // nor do they see my statuses, or add me to a group directly
    await api().post('/api/v1/statuses').set(auth(me)).send({ kind: 'text', text: 'for my contacts' });
    assert.ok(!JSON.stringify((await api().get('/api/v1/statuses').set(auth(stranger))).body).includes('for my contacts'));
    const g = await api().post('/api/v1/groups').set(auth(stranger)).send({ title: 'Spam', memberIds: [me.id] });
    const groupId = g.body.chat?.id;
    if (groupId) {
      const [row] = await s.ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, groupId), eq(chatMembers.userId, me.id)));
      assert.equal(row, undefined, 'not added without being a contact');
    }

    assert.equal((await send(s, me, chatId, 'hello')).status, 201);
    assert.equal((await profileOf(stranger, me)).about, 'Private about');
  });

  test('opening the chat myself counts too, and brings back one I deleted', async () => {
    const [me, friend] = [await signup(s), await signup(s)];
    await api().patch('/api/v1/users/me').set(auth(me)).send({ about: 'Hello there' });
    await api().patch('/api/v1/users/me/settings').set(auth(me)).send({ privacy: { about: 'contacts' } });
    const chatId = (await open(friend, me)).body.id as string;
    assert.equal((await profileOf(friend, me)).about, null);
    await s.ctx.db.update(chatMembers).set({ deletedAt: new Date() }).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me.id)));
    const again = await open(me, friend);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.id, chatId);
    assert.equal((await profileOf(friend, me)).about, 'Hello there');
  });
});

describe('uploads and group sends can’t fill the server’s memory', { timeout: 30_000 }, () => {
  test('a bad upload link is refused, however large the body says it is', async () => {
    // answered (or cut off) without reading the 2 MB body
    const r = await api().put('/api/v1/media/local/message/x/2026/12/a.jpg?mime=image%2Fjpeg&size=10&exp=9999999999&sig=bad').set('Content-Type', 'image/jpeg').send(Buffer.alloc(2 * 1024 * 1024)).then((x) => x.status, (e: { code?: string }) => e.code);
    assert.ok([400, 403, 'ECONNRESET', 'EPIPE'].includes(r as number | string), String(r));
  });

  test('with cloud storage the upload route doesn’t exist', async () => {
    const { createApp } = await import('../src/app.js');
    const { default: request } = await import('supertest');
    const app = createApp({ ...s.ctx, config: { ...s.ctx.config, storage: { ...s.ctx.config.storage, provider: 'cloudinary' } } });
    const r = await request(app).put('/api/v1/media/local/message/x.jpg').set('Content-Type', 'image/jpeg').send(Buffer.alloc(10));
    assert.equal(r.status, 404);
  });

  test('envelopes for strangers and repeats are dropped before the shared part is copied', async () => {
    const [owner, member, outsider] = [await signup(s), await signup(s), await signup(s)];
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Small', memberIds: [member.id] });
    const group = JSON.stringify({ kid: 1, it: 0, ct: b64(90_000), sig: b64(64) });
    const to = (id: string) => ({ to: id, type: 'group' as const, body: '{"v":1}' });
    // 1,000 copies would be over the 32 MB cap: it passes only because they are never made
    const r = await relaySend(s.ctx, owner.id, { chatId: g.body.chat.id, messageId: cid(), group, envelopes: [...Array(500).fill(to(member.id)), ...Array(500).fill(to(outsider.id))] });
    assert.equal(r.accepted, 1);
    assert.deepEqual(r.rejected, [outsider.id]);
  });
});

test('migrations are dated in order, so the next deploy never skips one', () => {
  const { entries } = JSON.parse(readFileSync(`${MIGRATIONS_DIR}/meta/_journal.json`, 'utf8')) as { entries: { when: number; tag: string }[] };
  for (let i = 1; i < entries.length; i++) assert.ok(entries[i].when > entries[i - 1].when, `${entries[i].tag} must be dated after ${entries[i - 1].tag}`);
});
