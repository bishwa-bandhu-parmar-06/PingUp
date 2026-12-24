/// <reference types="node" />
/** Group moderators and member labels. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { auth, connect, send, signup, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const api = () => s.api;
const T = { timeout: 60_000 };

describe('group roles and labels', T, () => {
  test('moderators remove members, delete messages and answer join requests, but not settings or admins', async () => {
    const [owner, mod, m1, m2, joiner] = await Promise.all([signup(s), signup(s), signup(s), signup(s), signup(s)]);
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Class 7B', memberIds: [mod.id, m1.id, m2.id] });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    const gid = g.body.chat.id;
    const sm = await connect(s, m1);
    try {
      // only admins hand out roles
      assert.equal((await api().put(`/api/v1/groups/${gid}/roles/${m2.id}`).set(auth(mod)).send({ role: 'moderator' })).status, 403);
      const told = waitFor(sm, 'chat:member', (p) => p.userId === mod.id && p.role === 'moderator');
      const made = await api().put(`/api/v1/groups/${gid}/roles/${mod.id}`).set(auth(owner)).send({ role: 'moderator' });
      assert.equal(made.status, 200, JSON.stringify(made.body));
      assert.equal(made.body.role, 'moderator');
      await told;
      assert.equal((await api().put(`/api/v1/groups/${gid}/roles/${mod.id}`).set(auth(owner)).send({ role: 'owner' })).status, 400);
      let info = (await api().get(`/api/v1/groups/${gid}`).set(auth(mod))).body;
      assert.equal(info.myRole, 'moderator');
      assert.equal(info.members.find((m: { user: { id: string } }) => m.user.id === mod.id).role, 'moderator');
      const hist = (await api().get(`/api/v1/chats/${gid}/messages`).set(auth(owner))).body.messages;
      assert.ok(hist.some((m: { kind: string; text: string }) => m.kind === 'system' && /a moderator/.test(m.text)));

      // no group settings, no admin changes, no invite reset
      assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(mod)).send({ approvalRequired: true })).status, 403);
      assert.equal((await api().put(`/api/v1/groups/${gid}/admins/${m1.id}`).set(auth(mod))).status, 403);
      assert.equal((await api().post(`/api/v1/groups/${gid}/invite`).set(auth(mod))).status, 403);

      // join requests: moderators see and answer them
      assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ approvalRequired: true })).status, 200);
      const code = (await api().get(`/api/v1/groups/${gid}`).set(auth(owner))).body.inviteCode;
      assert.equal((await api().post('/api/v1/groups/join').set(auth(joiner)).send({ code })).body.pending, true);
      info = (await api().get(`/api/v1/groups/${gid}`).set(auth(mod))).body;
      assert.equal(info.requests.length, 1);
      assert.equal(info.inviteCode, null, 'the invite link stays with admins');
      assert.equal((await api().get(`/api/v1/groups/${gid}`).set(auth(m1))).body.requests.length, 0);
      assert.equal((await api().post(`/api/v1/groups/${gid}/requests/${joiner.id}`).set(auth(m1)).send({ approve: true })).status, 403);
      assert.equal((await api().post(`/api/v1/groups/${gid}/requests/${joiner.id}`).set(auth(mod)).send({ approve: true })).body.approved, true);

      // delete for everyone: a member's message yes, an admin's message no
      const mine = (await send(s, m1, gid, 'spam spam')).body.message;
      const boss = (await send(s, owner, gid, 'homework due Monday')).body.message;
      assert.equal((await api().delete(`/api/v1/messages/${boss.id}?forEveryone=true`).set(auth(mod))).status, 403);
      assert.equal((await api().delete(`/api/v1/messages/${mine.id}?forEveryone=true`).set(auth(m2))).status, 403, 'members can’t');
      assert.equal((await api().delete(`/api/v1/messages/${mine.id}?forEveryone=true`).set(auth(mod))).status, 204);

      // remove: ordinary members only
      assert.equal((await api().delete(`/api/v1/groups/${gid}/members/${owner.id}`).set(auth(mod))).status, 403);
      assert.equal((await api().delete(`/api/v1/groups/${gid}/members/${m2.id}`).set(auth(m1))).status, 403);
      assert.equal((await api().delete(`/api/v1/groups/${gid}/members/${m2.id}`).set(auth(mod))).status, 204);

      // making a moderator an admin, then dismissing: back to member; the last admin stays
      assert.equal((await api().put(`/api/v1/groups/${gid}/admins/${mod.id}`).set(auth(owner))).status, 204);
      assert.equal((await api().put(`/api/v1/groups/${gid}/roles/${mod.id}`).set(auth(owner)).send({ role: 'member' })).status, 200);
      assert.equal((await api().put(`/api/v1/groups/${gid}/roles/${owner.id}`).set(auth(owner)).send({ role: 'moderator' })).body.error.code, 'last_admin');
      // "Dismiss as admin" keeps a moderator a moderator
      await api().put(`/api/v1/groups/${gid}/roles/${m1.id}`).set(auth(owner)).send({ role: 'moderator' });
      assert.equal((await api().delete(`/api/v1/groups/${gid}/admins/${m1.id}`).set(auth(owner))).status, 204);
      info = (await api().get(`/api/v1/groups/${gid}`).set(auth(owner))).body;
      assert.equal(info.members.find((m: { user: { id: string } }) => m.user.id === m1.id).role, 'moderator');
      // a moderator who leaves and is added back is an ordinary member
      await api().post(`/api/v1/groups/${gid}/exit`).set(auth(m1));
      await api().post(`/api/v1/groups/${gid}/members`).set(auth(owner)).send({ userIds: [m1.id] });
      info = (await api().get(`/api/v1/groups/${gid}`).set(auth(owner))).body;
      assert.equal(info.members.find((m: { user: { id: string } }) => m.user.id === m1.id).role, 'member');
    } finally {
      sm.close();
    }
  });

  test('labels: my own (unless only admins edit), admins label anyone, 30 characters with emoji', async () => {
    const [owner, a, b] = await Promise.all([signup(s), signup(s), signup(s)]);
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Tuition', memberIds: [a.id, b.id] });
    const gid = g.body.chat.id;
    const tag = (by: typeof a, body: object) => api().put(`/api/v1/groups/${gid}/tag`).set(auth(by)).send(body);

    assert.equal((await tag(a, { tag: '📚 Class monitor' })).status, 200);
    assert.equal((await tag(a, { tag: 'Boss', userId: b.id })).body.error.code, 'admins_only', 'members label only themselves');
    assert.equal((await tag(owner, { tag: '👩‍🏫 Teacher', userId: b.id })).status, 200);
    // 30 emoji are 30 characters, 31 is too long
    assert.equal((await tag(a, { tag: '😀'.repeat(30) })).status, 200);
    assert.equal((await tag(a, { tag: '😀'.repeat(31) })).status, 400);
    let info = (await api().get(`/api/v1/groups/${gid}`).set(auth(b))).body;
    const tagOf = (id: string) => info.members.find((m: { user: { id: string } }) => m.user.id === id).tag;
    assert.equal(tagOf(b.id), '👩‍🏫 Teacher');
    assert.equal(tagOf(a.id), '😀'.repeat(30));

    // "Edit group settings: only admins" → labels are set by admins
    await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ adminOnlyEdit: true });
    assert.equal((await tag(a, { tag: 'Me' })).body.error.code, 'admins_only');
    assert.equal((await tag(owner, { tag: '', userId: a.id })).status, 200);
    info = (await api().get(`/api/v1/groups/${gid}`).set(auth(b))).body;
    assert.equal(tagOf(a.id), null);
    assert.equal((await tag(owner, { tag: 'x', userId: '00000000-0000-4000-8000-000000000000' })).status, 404);
  });
});
