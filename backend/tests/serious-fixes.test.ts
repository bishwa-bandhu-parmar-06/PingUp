/// <reference types="node" />
/** Late chat deletes, server-checked group messages, joining a call as it ends, and the PIN on an unproven email. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { twoStepPins, users } from '../src/db/schema.js';
import { PASSWORD, auth, cid, connect, emitAck, signup, sleep, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false' }); });
after(async () => { await s.close(); });

const api = (method: 'get' | 'post' | 'delete' | 'patch', p: string, u?: { accessToken: string }, body?: object) => {
  const r = s.api[method](`/api/v1${p}`);
  return (u ? r.set(auth(u)) : r).send(body ?? {});
};
const device = { name: 'Phone', platform: 'android' as const };
const b64 = (n: number) => randomBytes(n).toString('base64');
const opaque = () => JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 3 }, ct: b64(80) });
const groupBody = () => JSON.stringify({ v: 1, g: { kid: 1, it: 0, ct: b64(60), sig: b64(64) } });
const relay = async (from: TestUser, chatId: string, to: TestUser, extra: object = {}, group = false) => {
  const r = await api('post', '/relay/send', from, { chatId, messageId: cid(), envelopes: [{ to: to.id, type: group ? 'group' : 'msg', body: group ? groupBody() : opaque() }], ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
const inList = async (u: TestUser, chatId: string) => ((await api('get', '/chats', u)).body.chats as { id: string }[]).some((c) => c.id === chatId);

describe('a chat deleted offline', { timeout: 60_000 }, () => {
  const chatOf2 = async () => {
    const [a, b] = [await signup(s), await signup(s)];
    const chatId = (await api('post', '/chats/direct', a, { userId: b.id })).body.id as string;
    await relay(b, chatId, a);
    return { a, b, chatId };
  };
  test('stays when a message came after the delete', async () => {
    const { a, chatId } = await chatOf2();
    assert.equal((await api('delete', `/chats/${chatId}?ago=60000`, a)).status, 204);
    assert.equal(await inList(a, chatId), true);
  });
  test('goes when nothing newer came, and without `ago` (older apps)', async () => {
    const { a, chatId } = await chatOf2();
    await sleep(1100);
    assert.equal((await api('delete', `/chats/${chatId}?ago=1000`, a)).status, 204);
    assert.equal(await inList(a, chatId), false);
    const two = await chatOf2();
    assert.equal((await api('delete', `/chats/${two.chatId}`, two.a)).status, 204);
    assert.equal(await inList(two.a, two.chatId), false);
  });
  test('a bad `ago` is refused', async () => {
    const { a, chatId } = await chatOf2();
    for (const ago of ['-5', 'x', '99999999999999']) assert.equal((await api('delete', `/chats/${chatId}?ago=${ago}`, a)).status, 400, ago);
  });
});

test('group messages say the server checked them; controls never do, live or waiting', async () => {
  const [owner, m] = [await signup(s), await signup(s)];
  const gid = (await api('post', '/groups', owner, { title: 'G', memberIds: [m.id] })).body.chat.id as string;
  const so = await connect(s, owner);
  try {
    const live = waitFor(so, 'relay:message');
    await relay(m, gid, owner, {}, true);
    assert.equal((await live).checked, true);
    const control = waitFor(so, 'relay:message');
    await relay(m, gid, owner, { control: true }, true);
    assert.equal('checked' in (await control), false);
    const { messages } = (await api('get', '/relay/pending', owner)).body as { messages: { checked?: boolean }[] };
    assert.deepEqual(messages.map((x) => x.checked), [true, undefined]);
  } finally { so.close(); }
});

describe('joining a call as it ends', { timeout: 60_000 }, () => {
  /** the parts of GroupCallManager a race needs (some are private) */
  type Inside = {
    leave(me: string, roomId: string): Promise<unknown>; busy(me: string): boolean;
    rooms: Map<string, object>; byUser: Map<string, string>;
    everyone(r: object): string[]; enter(r: object, me: string): Promise<unknown>;
  };
  const gm = () => s.ctx.groupCalls as unknown as Inside;

  test('the last person leaves while I join by link: I open a new call and can call again later', async () => {
    const [a, b] = [await signup(s), await signup(s)];
    const [sa, sb] = [await connect(s, a), await connect(s, b)];
    const g = gm();
    const real = g.everyone;
    try {
      const { code } = (await api('post', '/calls/links', a, { media: 'voice' })).body as { code: string };
      const first = (await emitAck<{ roomId: string }>(sa, 'gcall:link-join', { code })).data!.roomId;
      // a leaves between b's checks
      let n = 0;
      let left: Promise<unknown> | undefined;
      g.everyone = function (this: Inside, r: object) {
        const all = real.call(this, r);
        if (++n === 2) left = g.leave(a.id, first);
        return all;
      };
      const join = await emitAck<{ roomId: string }>(sb, 'gcall:link-join', { code });
      g.everyone = real;
      assert.ok(left, 'the race was set up');
      await left;
      assert.ok(join.ok, JSON.stringify(join.error));
      assert.equal(g.rooms.has(join.data!.roomId), true, 'a call that is really open');
      assert.notEqual(join.data!.roomId, first);
      assert.ok((await emitAck(sb, 'gcall:leave', { roomId: join.data!.roomId })).ok);
      assert.equal(g.busy(b.id), false);
    } finally { g.everyone = real; sa.close(); sb.close(); }
  });

  test('a call that ended can’t be entered, and a leftover place is cleared on leaving', async () => {
    const [a, b] = [await signup(s), await signup(s)];
    const sa = await connect(s, a);
    const g = gm();
    try {
      const { code } = (await api('post', '/calls/links', a, { media: 'voice' })).body as { code: string };
      const id = (await emitAck<{ roomId: string }>(sa, 'gcall:link-join', { code })).data!.roomId;
      const room = g.rooms.get(id)!;
      await g.leave(a.id, id);
      await assert.rejects(g.enter(room, b.id), (e: { code?: string }) => e.code === 'call_not_found');
      assert.equal(g.busy(b.id), false);
      g.byUser.set(b.id, id);
      await assert.rejects(g.leave(b.id, id));
      assert.equal(g.busy(b.id), false);
    } finally { sa.close(); }
  });
});

describe('two-step PIN on an email nobody proved', { timeout: 60_000 }, () => {
  test('a password alone can’t turn it on; an emailed code proves the inbox and can', async () => {
    const u = await signup(s);
    const no = await api('post', '/auth/two-step', u, { pin: '482913', currentPassword: PASSWORD });
    assert.equal(no.status, 403);
    assert.equal(no.body.error.code, 'email_not_verified');
    assert.equal((await s.ctx.db.select().from(twoStepPins).where(eq(twoStepPins.userId, u.id))).length, 0);
    await api('post', '/auth/reauth/code', u);
    const yes = await api('post', '/auth/two-step', u, { pin: '482913', code: s.mailer.lastCode(u.email) });
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
  });

  test('a PIN from before this rule: whoever has the inbox gets in after the wait, and it can’t be cancelled', async () => {
    const u = await signup(s);
    await s.ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, u.id));
    assert.equal((await api('post', '/auth/two-step', u, { pin: '482913', currentPassword: PASSWORD })).status, 200);
    await s.ctx.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, u.id));
    const codeLogin = async () => {
      await api('post', '/auth/otp/request', undefined, { identifier: u.email });
      const r = await api('post', '/auth/otp/verify', undefined, { identifier: u.email, code: s.mailer.lastCode(u.email), device });
      assert.equal(r.body.error?.code, 'two_step_required', JSON.stringify(r.body));
      return r.body.error.details.challengeToken as string;
    };
    const waiting = async () => (await s.ctx.db.select().from(twoStepPins).where(eq(twoStepPins.userId, u.id)))[0]?.resetRequestedAt;
    const ch = await codeLogin();
    assert.equal((await api('post', '/auth/two-step/forgot', undefined, { challengeToken: ch })).body.method, 'wait');
    // the one with the PIN can't stop it, from settings or by signing in
    assert.equal((await api('delete', '/auth/two-step/reset', u)).body.error.code, 'email_not_verified');
    assert.equal((await api('post', '/auth/two-step/confirm', u, { pin: '482913' })).status, 200);
    assert.ok(await waiting());
    await s.ctx.db.update(twoStepPins).set({ resetRequestedAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(twoStepPins.userId, u.id));
    const done = await api('post', '/auth/two-step/reset', undefined, { challengeToken: ch, device });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.passwordRemoved, true, 'the stranger’s password is gone');
    assert.equal((await api('get', '/users/me', u)).status, 401, 'and so is their session');
  });
});
