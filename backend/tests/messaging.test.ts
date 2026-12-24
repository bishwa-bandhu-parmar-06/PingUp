/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { sql } from 'drizzle-orm';
import { auth, cid, connect, emitAck, expectNo, pair, send, signup, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });

const api = () => s.api;

describe('direct chats & delivery', { timeout: 20_000 }, () => {
  test('opening a direct chat twice returns the same chat (both directions)', async () => {
    const { a, b, chatId } = await pair(s);
    const again = await api().post('/api/v1/chats/direct').set(auth(b)).send({ userId: a.id });
    assert.equal(again.body.id, chatId);
    assert.equal(again.body.type, 'direct');
    assert.equal(again.body.title, a.name);
  });

  test('socket send is idempotent on clientMessageId', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      const clientMessageId = cid();
      const incoming = waitFor(sb, 'message:new');
      const r1 = await emitAck<{ message: any; duplicate: boolean }>(sa, 'message:send', { chatId, clientMessageId, text: 'hello 👋' });
      assert.ok(r1.ok, JSON.stringify(r1.error));
      assert.equal(r1.data!.duplicate, false);
      assert.equal(r1.data!.message.status, 'sent');
      const got = await incoming;
      assert.equal(got.text, 'hello 👋');
      assert.equal(got.status, undefined, 'recipient does not see sender ticks');
      assert.equal(got.clientMessageId, null);

      // offline queue replays the same send twice → nothing new is created
      const noDup = expectNo(sb, 'message:new');
      const r2 = await emitAck<{ message: any; duplicate: boolean }>(sa, 'message:send', { chatId, clientMessageId, text: 'hello 👋' });
      assert.equal(r2.data!.duplicate, true);
      assert.equal(r2.data!.message.id, r1.data!.message.id);
      await noDup;
      const list = await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(a));
      assert.equal(list.body.messages.length, 1);
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('concurrent duplicate sends still create one message', async () => {
    const { a, chatId } = await pair(s);
    const clientMessageId = cid();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => api().post(`/api/v1/chats/${chatId}/messages`).set(auth(a)).send({ clientMessageId, text: 'once' })),
    );
    const ids = new Set(results.map((r) => r.body.message?.id));
    assert.equal(ids.size, 1, JSON.stringify(results.map((r) => r.body)));
  });

  test('ticks: sent → delivered → read, never backwards', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      const m = (await send(s, a, chatId, 'tick test')).body.message;
      assert.equal(m.status, 'sent');
      const delivered = waitFor(sa, 'message:status', (p) => p.status === 'delivered');
      assert.ok((await emitAck(sb, 'message:delivered', { messageIds: [m.id] })).ok);
      assert.deepEqual((await delivered).messageIds, [m.id]);

      const read = waitFor(sa, 'message:status', (p) => p.status === 'read');
      assert.ok((await emitAck(sb, 'message:read', { chatId })).ok);
      assert.deepEqual((await read).messageIds, [m.id]);

      // a late "delivered" must not downgrade it
      const noDowngrade = expectNo(sa, 'message:status');
      await emitAck(sb, 'message:delivered', { messageIds: [m.id] });
      await noDowngrade;
      const hist = await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(a));
      assert.equal(hist.body.messages[0].status, 'read');
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('read receipts off → sender sees delivered only (1-to-1)', async () => {
    const { a, b, chatId } = await pair(s);
    await api().patch('/api/v1/users/me/settings').set(auth(b)).send({ readReceipts: false });
    const m = (await send(s, a, chatId, 'private reader')).body.message;
    await api().post(`/api/v1/chats/${chatId}/read`).set(auth(b)).send({});
    const hist = await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(a));
    assert.equal(hist.body.messages.find((x: any) => x.id === m.id).status, 'delivered');
  });

  test('unread count, mark read, sync after offline', async () => {
    const { a, b, chatId } = await pair(s);
    const t0 = new Date().toISOString();
    await sleep(5);
    for (const t of ['one', 'two', 'three']) await send(s, a, chatId, t);
    const listB = await api().get('/api/v1/chats').set(auth(b));
    const c = listB.body.chats.find((x: any) => x.id === chatId);
    assert.equal(c.unreadCount, 3);
    assert.equal(c.lastMessage.text, 'three');
    const sync = await api().get('/api/v1/sync').query({ since: t0 }).set(auth(b));
    assert.deepEqual(sync.body.messages.map((m: any) => m.text), ['one', 'two', 'three']);
    assert.ok(sync.body.serverTime);
    await api().post(`/api/v1/chats/${chatId}/read`).set(auth(b)).send({});
    const after = (await api().get('/api/v1/chats').set(auth(b))).body.chats.find((x: any) => x.id === chatId);
    assert.equal(after.unreadCount, 0);
  });

  test('typing indicator reaches the other person only', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      const typing = waitFor(sb, 'typing');
      const notSelf = expectNo(sa, 'typing');
      await emitAck(sa, 'typing', { chatId, isTyping: true });
      assert.deepEqual(await typing, { chatId, userId: a.id, isTyping: true });
      await notSelf;
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('outsiders cannot read or post', async () => {
    const { chatId } = await pair(s);
    const eve = await signup(s);
    assert.equal((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(eve))).status, 404);
    assert.equal((await send(s, eve, chatId, 'hi')).status, 404);
  });

  test('presence: online/offline reaches contacts', async () => {
    const { a, b } = await pair(s);
    const sb = await connect(s, b);
    try {
      const online = waitFor(sb, 'presence', (p) => p.userId === a.id && p.online);
      const sa = await connect(s, a);
      await online;
      const offline = waitFor(sb, 'presence', (p) => p.userId === a.id && !p.online);
      sa.close();
      const p = await offline;
      assert.ok(p.lastSeenAt);
    } finally {
      sb.close();
    }
  });
});

describe('message actions', { timeout: 20_000 }, () => {
  test('reply, react (toggle), star, edit window, delete for everyone', async () => {
    const { a, b, chatId } = await pair(s);
    const sb = await connect(s, b);
    try {
      const orig = (await send(s, a, chatId, 'original')).body.message;
      const reply = (await send(s, b, chatId, 'replying', { replyToId: orig.id })).body.message;
      assert.equal(reply.replyTo.id, orig.id);
      assert.equal(reply.replyTo.text, 'original');

      const reacted = waitFor(sb, 'message:reaction');
      assert.equal((await api().put(`/api/v1/messages/${orig.id}/reaction`).set(auth(a)).send({ emoji: '❤️' })).body.emoji, '❤️');
      assert.equal((await reacted).emoji, '❤️');
      assert.equal((await api().put(`/api/v1/messages/${orig.id}/reaction`).set(auth(a)).send({ emoji: '❤️' })).body.emoji, null, 'same emoji toggles off');
      assert.equal((await api().put(`/api/v1/messages/${orig.id}/reaction`).set(auth(a)).send({ emoji: 'hello' })).status, 400);

      assert.equal((await api().put(`/api/v1/messages/${orig.id}/star`).set(auth(b)).send({ starred: true })).body.starred, true);
      const starred = await api().get('/api/v1/messages/starred').set(auth(b));
      assert.deepEqual(starred.body.messages.map((m: any) => m.id), [orig.id]);

      assert.equal((await api().patch(`/api/v1/messages/${orig.id}`).set(auth(b)).send({ text: 'hijack' })).status, 403);
      const updated = waitFor(sb, 'message:updated');
      const edited = await api().patch(`/api/v1/messages/${orig.id}`).set(auth(a)).send({ text: 'edited' });
      assert.equal(edited.body.text, 'edited');
      assert.ok(edited.body.editedAt);
      assert.equal((await updated).text, 'edited');

      // edit window: 15 minutes
      await s.ctx.db.execute(sql`update chat_members set joined_at = now() - interval '1 hour' where chat_id = ${chatId}`);
      await s.ctx.db.execute(sql`update messages set created_at = now() - interval '20 minutes' where id = ${orig.id}`);
      assert.equal((await api().patch(`/api/v1/messages/${orig.id}`).set(auth(a)).send({ text: 'late' })).body.error.code, 'edit_window_passed');

      assert.equal((await api().delete(`/api/v1/messages/${orig.id}?forEveryone=true`).set(auth(b))).status, 403);
      const deleted = waitFor(sb, 'message:deleted');
      assert.equal((await api().delete(`/api/v1/messages/${orig.id}?forEveryone=true`).set(auth(a))).status, 204);
      assert.equal((await deleted).messageId, orig.id);
      const hist = await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b));
      const tomb = hist.body.messages.find((m: any) => m.id === orig.id);
      assert.equal(tomb.deleted, true);
      assert.equal(tomb.text, null);
    } finally {
      sb.close();
    }
  });

  test('delete for me hides only for me', async () => {
    const { a, b, chatId } = await pair(s);
    const m = (await send(s, a, chatId, 'hide me')).body.message;
    assert.equal((await api().delete(`/api/v1/messages/${m.id}`).set(auth(b))).status, 204);
    assert.equal((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b))).body.messages.length, 0);
    assert.equal((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(a))).body.messages.length, 1);
  });

  test('forward marks copies as forwarded', async () => {
    const { a, b, chatId } = await pair(s);
    const c = await signup(s);
    const other = (await api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: c.id })).body.id;
    const m = (await send(s, b, chatId, 'pass it on')).body.message;
    const f = await api().post('/api/v1/messages/forward').set(auth(a)).send({ messageIds: [m.id], chatIds: [other] });
    assert.equal(f.status, 201, JSON.stringify(f.body));
    assert.equal(f.body.messages[0].forwarded, true);
    assert.equal(f.body.messages[0].text, 'pass it on');
    assert.equal(f.body.messages[0].chatId, other);
  });

  test('disappearing messages expire and are purged', async () => {
    const { a, b, chatId } = await pair(s);
    const sb = await connect(s, b);
    try {
      const settings = waitFor(sb, 'chat:settings', (p: any) => p.chatId === chatId);
      const notice = waitFor(sb, 'message:new', (p: any) => p.chatId === chatId && p.kind === 'system');
      assert.equal((await api().put(`/api/v1/chats/${chatId}/disappearing`).set(auth(a)).send({ seconds: 86400 })).status, 200);
      // the other side's timer updates at once, with a notice naming who changed it (no message content)
      assert.equal((await settings).disappearingSeconds, 86400);
      const n = await notice;
      assert.equal(n.senderId, a.id);
      assert.equal(n.text, 'turned on disappearing messages. New messages will disappear from this chat after 24 hours.');
      const list = await api().get('/api/v1/chats').set(auth(b));
      assert.equal(list.body.chats.find((c: any) => c.id === chatId).disappearingSeconds, 86400);
    } finally {
      sb.disconnect();
    }
    assert.equal((await api().put(`/api/v1/chats/${chatId}/disappearing`).set(auth(a)).send({ seconds: 5 })).status, 400);
    const m = (await send(s, a, chatId, 'poof')).body.message;
    assert.ok(m.expiresAt);
    const quote = (await api().post(`/api/v1/chats/${chatId}/messages`).set(auth(b)).send({ clientMessageId: cid(), kind: 'text', text: 'nice', replyToId: m.id })).body.message;
    await s.ctx.db.execute(sql`update messages set expires_at = now() - interval '1 second' where id = ${m.id}`);
    const hist = await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b));
    assert.ok(!hist.body.messages.some((x: any) => x.id === m.id), 'expired messages are hidden immediately');
    // …and so are quotes of it, before the cleanup job has removed the row
    assert.ok(quote.replyTo, 'the quote was there');
    assert.ok(!JSON.stringify(hist.body.messages).includes('poof'), 'no quote of an expired message');
    assert.equal((await api().post(`/api/v1/chats/${chatId}/messages`).set(auth(b)).send({ clientMessageId: cid(), kind: 'text', text: 'late reply', replyToId: m.id })).status, 400);
    await s.cleanup();
    const rows = await s.ctx.db.execute(sql`select count(*)::int as n from messages where id = ${m.id}`);
    assert.equal((rows as any).rows[0].n, 0);
  });
});

describe('blocking', { timeout: 20_000 }, () => {
  test('blocked user: messages stay at one tick and are never delivered; blocker cannot send', async () => {
    const { a, b, chatId } = await pair(s);
    const sb = await connect(s, b);
    try {
      assert.equal((await api().put(`/api/v1/users/${a.id}/block`).set(auth(b))).status, 204);
      const none = expectNo(sb, 'message:new');
      const r = await send(s, a, chatId, 'are you there?');
      assert.equal(r.status, 201);
      assert.equal(r.body.message.status, 'sent');
      await none;
      assert.equal((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b))).body.messages.length, 0);
      const mine = await send(s, b, chatId, 'from blocker');
      assert.equal(mine.status, 403);
      assert.equal(mine.body.error.code, 'you_blocked');
      // profile hides details from the blocked user
      const prof = await api().get(`/api/v1/users/${b.id}`).set(auth(a));
      assert.equal(prof.body.about, null);
      assert.equal(prof.body.lastSeenAt, null);
      await api().delete(`/api/v1/users/${a.id}/block`).set(auth(b));
      assert.equal((await send(s, b, chatId, 'unblocked')).status, 201);
    } finally {
      sb.close();
    }
  });
});

describe('users & contacts', { timeout: 20_000 }, () => {
  test('search by username and name; never by or with the number', async () => {
    const u = await signup(s, { name: 'Zoya Kapoor' });
    const me = await signup(s);
    const byMobile = await api().get('/api/v1/users/search').query({ q: u.mobile }).set(auth(me));
    assert.deepEqual(byMobile.body.users, [], 'finding by number has its own, stricter route');
    const byUser = await api().get('/api/v1/users/search').query({ q: '@' + u.username }).set(auth(me));
    assert.ok(byUser.body.users.some((x: any) => x.id === u.id));
    const byName = await api().get('/api/v1/users/search').query({ q: 'zoya' }).set(auth(me));
    assert.ok(byName.body.users.some((x: any) => x.id === u.id));
    assert.equal(byName.body.users[0].email, undefined, 'never leak emails');
    const profile = await api().get(`/api/v1/users/${u.id}`).set(auth(me));
    for (const body of [byMobile.body, byUser.body, byName.body, profile.body]) {
      assert.ok(!JSON.stringify(body).includes(u.mobile.slice(-10)), 'never leak mobile numbers');
      assert.ok(!('mobile' in (body.users?.[0] ?? body)));
    }
    // the old bulk "which of these numbers are on PingUp" route is gone
    assert.equal((await api().post('/api/v1/users/lookup').set(auth(me)).send({ mobiles: [u.mobile] })).status, 404);
  });

  test('profile update & settings', async () => {
    const u = await signup(s);
    const r = await api().patch('/api/v1/users/me').set(auth(u)).send({ about: 'Busy 🚀', name: 'New Name' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.about, 'Busy 🚀');
    const st = await api().patch('/api/v1/users/me/settings').set(auth(u)).send({ privacy: { lastSeen: 'nobody' }, keepArchived: false });
    assert.equal(st.body.settings.privacy.lastSeen, 'nobody');
    assert.equal(st.body.settings.keepArchived, false);
  });

  test('auth is required and bad ids are 400', async () => {
    assert.equal((await api().get('/api/v1/chats')).status, 401);
    const u = await signup(s);
    assert.equal((await api().get('/api/v1/users/not-a-uuid').set(auth(u))).status, 400);
    assert.equal((await api().get('/health')).body.status, 'ok');
  });
});

describe('socket validation & limits', { timeout: 20_000 }, () => {
  test('invalid payloads are rejected via ack, not crashes', async () => {
    const { a } = await pair(s);
    const sa = await connect(s, a);
    try {
      const r = await emitAck(sa, 'message:send', { chatId: 'nope', clientMessageId: '!', text: 1 });
      assert.equal(r.ok, false);
      assert.equal(r.error!.code, 'validation_failed');
      const hb = await emitAck<{ serverTime: string }>(sa, 'heartbeat');
      assert.ok(hb.ok && hb.data!.serverTime);
    } finally {
      sa.close();
    }
  });

  test('per-socket rate limit kicks in on floods', async () => {
    const strict = await startTestServer({ RATE_LIMIT_MULTIPLIER: '1' });
    try {
      const u = await signup(strict);
      const sock = await connect(strict, u);
      const acks = await Promise.all(Array.from({ length: 100 }, () => emitAck(sock, 'heartbeat')));
      const limited = acks.filter((x) => !x.ok && x.error?.code === 'rate_limited').length;
      assert.ok(limited > 0, 'some events must be rate limited');
      assert.ok(acks.filter((x) => x.ok).length >= 50, 'bursts are allowed');
      sock.close();
    } finally {
      await strict.close();
    }
  });
});
