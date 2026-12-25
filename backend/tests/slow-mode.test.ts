/** Group slow mode (relay-enforced for non-admins) and an admin's @everyone push. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { chatMembers } from '../src/db/schema.js';
import { auth, cid, connect, emitAck, signup, sleep, startTestServer, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => {
  s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false' });
});
after(async () => s.close());
const api = () => s.api;

const b64 = (n: number) => randomBytes(n).toString('base64');
const groupBody = () => JSON.stringify({ v: 1, g: { kid: 1, it: 0, ct: b64(60), sig: b64(64) } });

async function group() {
  const [owner, a, b] = [await signup(s), await signup(s), await signup(s)];
  const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Slow', memberIds: [a.id, b.id] });
  assert.equal(g.status, 201, JSON.stringify(g.body));
  return { owner, a, b, gid: g.body.chat.id as string };
}
const sendTo = (u: TestUser, gid: string, to: TestUser[], extra: Record<string, unknown> = {}, messageId = cid()) =>
  api().post('/api/v1/relay/send').set(auth(u)).send({ chatId: gid, messageId, envelopes: to.map((t) => ({ to: t.id, type: 'group', body: groupBody() })), ...extra });

describe('slow mode', () => {
  test('only admins set it, only allowed values, shown in group info with a notice', async () => {
    const { owner, a, gid } = await group();
    assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(a)).send({ slowModeSeconds: 30 })).status, 403);
    assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ slowModeSeconds: 45 })).status, 400);
    const r = await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ slowModeSeconds: 30 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.slowModeSeconds, 30);
    const info = await api().get(`/api/v1/groups/${gid}`).set(auth(a));
    assert.equal(info.body.slowModeSeconds, 30);
  });

  test('a member waits between messages; a resend of the same id and admins are not limited', async () => {
    const { owner, a, b, gid } = await group();
    await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ slowModeSeconds: 10 });
    const id = cid();
    assert.equal((await sendTo(a, gid, [owner, b], {}, id)).status, 200);
    const again = await sendTo(a, gid, [owner, b]);
    assert.equal(again.status, 429);
    assert.equal(again.body.error.code, 'slow_mode');
    const wait = again.body.error.details.retryAfter as number;
    assert.ok(wait >= 9 && wait <= 10, `retryAfter ${wait}`);
    assert.equal((await sendTo(a, gid, [owner, b], {}, id)).status, 200, 'a resend after a lost ack goes through');
    assert.equal((await sendTo(a, gid, [owner, b], { control: true })).status, 200, 'receipts / reactions are not limited');
    assert.equal((await sendTo(owner, gid, [a, b])).status, 200);
    assert.equal((await sendTo(owner, gid, [a, b])).status, 200, 'admins are exempt');

    // the interval has passed
    await s.ctx.db.update(chatMembers).set({ slowSentAt: new Date(Date.now() - 11_000) }).where(and(eq(chatMembers.userId, a.id), eq(chatMembers.chatId, gid)));
    assert.equal((await sendTo(a, gid, [owner, b])).status, 200);

    // over the socket the error carries the seconds left
    const sa = await connect(s, a, { caps: ['slow_mode'] });
    try {
      const r = await emitAck(sa, 'relay:send', { chatId: gid, messageId: cid(), envelopes: [{ to: b.id, type: 'group', body: groupBody() }] });
      assert.equal(r.ok, false);
      assert.equal(r.error?.code, 'slow_mode');
      assert.ok(((r.error as { details?: { retryAfter?: number } }).details?.retryAfter ?? 0) > 0);
    } finally {
      sa.close();
    }

    await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ slowModeSeconds: 0 });
    assert.equal((await sendTo(a, gid, [owner, b])).status, 200, 'off again');
  });
});

describe('@everyone push', () => {
  test('an admin’s @everyone reaches members who muted the group; a member’s does not', async () => {
    const { owner, a, b, gid } = await group();
    const mute = await api().post('/api/v1/chats/actions').set(auth(b)).send({ chatIds: [gid], action: 'mute' });
    assert.ok(mute.status < 300, JSON.stringify(mute.body));
    // muted chats still get a quiet 'delivered' push (for ✓✓), never an alert
    const sentTo = (id: string) => s.push.sent.filter((x) => x.userId === id && x.payload.data?.type !== 'delivered');

    s.push.sent.length = 0;
    assert.equal((await sendTo(owner, gid, [a, b])).status, 200);
    await sleep(80);
    assert.equal(sentTo(b.id).length, 0, 'muted');

    s.push.sent.length = 0;
    assert.equal((await sendTo(a, gid, [owner, b], { notify: { kind: 'everyone' } })).status, 200);
    await sleep(80);
    assert.equal(sentTo(b.id).length, 0, 'a member can’t break through mute');

    s.push.sent.length = 0;
    assert.equal((await sendTo(owner, gid, [a, b], { notify: { kind: 'everyone' } })).status, 200);
    await sleep(80);
    assert.equal(sentTo(b.id).length, 1);
    assert.equal(sentTo(b.id)[0].payload.data?.type, 'message');
  });
});
