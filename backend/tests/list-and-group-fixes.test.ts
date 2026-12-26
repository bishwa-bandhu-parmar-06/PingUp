import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { and, eq, isNull } from 'drizzle-orm';
import { chatMembers, communities, users } from '../src/db/schema.js';
import { auth, cid, connect, emitAck, pair, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ CALL_RING_TIMEOUT_SECONDS: '5' }); });
after(async () => { await s.close(); });
const api = () => s.api;
const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64');
const sealed = JSON.stringify({ kid: 1, it: 0, ct: b64(60), sig: b64(64) });
const list = async (u: TestUser) => (await api().get('/api/v1/chats').set(auth(u))).body.chats as { id: string; archived: boolean; left: boolean; lastActivityAt: string }[];
const group = async (owner: TestUser, others: TestUser[]) =>
  (await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Plans', memberIds: others.map((o) => o.id) })).body.chat.id as string;
const write = async (from: TestUser, chatId: string, to: TestUser) => {
  const r = await api().post('/api/v1/relay/send').set(auth(from)).send({ chatId, messageId: cid(), group: sealed, envelopes: [{ to: to.id, type: 'group', body: JSON.stringify({ v: 1 }) }] });
  assert.ok(r.status < 300, JSON.stringify(r.body));
};
const admins = async (chatId: string) =>
  (await s.ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.role, 'admin'), isNull(chatMembers.leftAt)))).map((r) => r.userId);

describe('chat list and groups', { timeout: 120_000 }, () => {
  test('a chat someone only opened isn’t listed for the other person; a call lists it', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const chatId = (await api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id })).body.id as string;
    assert.ok((await list(a)).some((c) => c.id === chatId));
    assert.ok(!(await list(b)).some((c) => c.id === chatId));
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    try {
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.ok(inv.ok, JSON.stringify(inv.error));
      await emitAck(sa, 'call:end', { callId: inv.data!.callId });
      assert.ok((await list(b)).some((c) => c.id === chatId));
    } finally { sa.close(); sb.close(); }
  });

  test('a group I left stays put, and stays deleted once deleted', async () => {
    const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
    const id = await group(a, [b, c]);
    await api().post(`/api/v1/groups/${id}/exit`).set(auth(c));
    const before = (await list(c)).find((x) => x.id === id)!;
    await write(a, id, b);
    assert.equal((await list(c)).find((x) => x.id === id)!.lastActivityAt, before.lastActivityAt);
    assert.ok((await api().delete(`/api/v1/chats/${id}`).set(auth(c))).status < 300);
    await write(a, id, b);
    assert.ok(!(await list(c)).some((x) => x.id === id));
  });

  test('two admins leaving, or removing each other, at once never leaves a group without one', async () => {
    for (const how of ['exit', 'role', 'remove'] as const) {
      const [a, b, c] = await Promise.all([signup(s), signup(s), signup(s)]);
      const id = await group(a, [b, c]);
      await api().put(`/api/v1/groups/${id}/roles/${b.id}`).set(auth(a)).send({ role: 'admin' });
      assert.equal((await admins(id)).length, 2);
      const go = (me: TestUser, other: TestUser) =>
        how === 'exit' ? api().post(`/api/v1/groups/${id}/exit`).set(auth(me))
          : how === 'role' ? api().put(`/api/v1/groups/${id}/roles/${other.id}`).set(auth(me)).send({ role: 'member' })
            : api().delete(`/api/v1/groups/${id}/members/${other.id}`).set(auth(me));
      await Promise.all([go(a, b), go(b, a)]);
      assert.ok((await admins(id)).length >= 1, how);
    }
  });

  test('rejoining by link starts fresh: not archived, no old label', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const id = await group(a, [b]);
    const code = (await api().post(`/api/v1/groups/${id}/invite`).set(auth(a))).body.inviteCode as string;
    await s.ctx.db.update(chatMembers).set({ archived: true, memberTag: 'Teacher' }).where(and(eq(chatMembers.chatId, id), eq(chatMembers.userId, b.id)));
    await api().post(`/api/v1/groups/${id}/exit`).set(auth(b));
    const j = await api().post('/api/v1/groups/join').set(auth(b)).send({ code });
    assert.ok(j.status < 300, JSON.stringify(j.body));
    const [m] = await s.ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, id), eq(chatMembers.userId, b.id)));
    assert.deepEqual([m.archived, m.memberTag, m.leftAt], [false, null, null]);
  });

  test('a community that would be too big is not created', async () => {
    const [a, b] = await Promise.all([signup(s), signup(s)]);
    const ids = await Promise.all([group(a, [b]), group(a, [b])]);
    const many = await s.ctx.db.insert(users).values(Array.from({ length: 300 }, (_, i) => ({
      name: `U${i}`, username: `bulk_${i}`, email: `bulk${i}@example.test`, mobile: `+9190000${String(i).padStart(5, '0')}`, passwordHash: 'x',
    }))).returning({ id: users.id });
    await s.ctx.db.insert(chatMembers).values(many.map((u, i) => ({ chatId: ids[i % 2], userId: u.id, joinedAt: new Date() })));
    const count = async () => (await s.ctx.db.select().from(communities)).length;
    const n = await count();
    const r = await api().post('/api/v1/communities').set(auth(a)).send({ name: 'Too big', groupIds: ids });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(await count(), n);
  });

  test('a group with more than 4 members: the caller picks who to ring', async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => signup(s)));
    const [a, b, c, , , outsider] = all;
    const id = await group(a, all.slice(1, 5));
    const [sa, sb] = await Promise.all([connect(s, a), connect(s, b)]);
    try {
      assert.equal((await emitAck(sa, 'gcall:start', { chatId: id, media: 'voice' })).error?.code, 'too_many_participants');
      const ring = waitFor(sb, 'gcall:incoming');
      const st = await emitAck<{ roomId: string; chatId: string; ringing: string[] }>(sa, 'gcall:start', { chatId: id, userIds: [b.id, c.id, outsider.id], media: 'voice' });
      assert.ok(st.ok, JSON.stringify(st.error));
      assert.equal(st.data!.chatId, id);
      assert.ok(!st.data!.ringing.includes(outsider.id));
      await ring;
      await emitAck(sa, 'gcall:leave', { roomId: st.data!.roomId });
    } finally { sa.close(); sb.close(); }
  });

  test('deleting a status tells the people who could see it', async () => {
    const { a, b } = await pair(s);
    const st = (await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'text', text: 'Hi' })).body;
    const sb = await connect(s, b);
    try {
      const told = waitFor(sb, 'status:new', (p) => p.statusId === st.id);
      assert.ok((await api().delete(`/api/v1/statuses/${st.id}`).set(auth(a))).status < 300);
      await told;
      const feed = (await api().get('/api/v1/statuses').set(auth(b))).body;
      assert.ok(!JSON.stringify(feed).includes(st.id));
    } finally { sb.close(); }
  });
});
