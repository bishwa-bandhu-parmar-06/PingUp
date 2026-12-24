/// <reference types="node" />
/** Communities: announcement group + linked groups, roles, joining, privacy, limits and deactivation. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { and, eq, isNull } from 'drizzle-orm';
import { chatMembers, chats, communities, users } from '../src/db/schema.js';
import { auth, cid, connect, send, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const api = () => s.api;
const T = { timeout: 120_000 };

const group = async (owner: TestUser, members: TestUser[], extra: Record<string, unknown> = {}) => {
  const r = await api().post('/api/v1/groups').set(auth(owner)).send({ title: `G ${Math.random().toString(36).slice(2, 7)}`, memberIds: members.map((m) => m.id), ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.chat.id as string;
};
const community = async (owner: TestUser, body: Record<string, unknown> = {}) => {
  const r = await api().post('/api/v1/communities').set(auth(owner)).send({ name: 'Green Valley', description: 'Residents', ...body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; announcementChatId: string; inviteCode: string; groups: { id: string }[] };
};
const info = (u: TestUser, id: string) => api().get(`/api/v1/communities/${id}`).set(auth(u));
const inChat = async (chatId: string, userId: string) =>
  (await s.ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, userId), isNull(chatMembers.leftAt)))).length === 1;
const joinByLink = async (u: TestUser, code: string) => api().post('/api/v1/communities/join').set(auth(u)).send({ code });

describe('communities', T, () => {
  test('create with an existing group: announcement group is admin-only, members come along', async () => {
    const [owner, a, b] = await Promise.all([signup(s), signup(s), signup(s)]);
    const g1 = await group(owner, [a, b]);
    const c = await community(owner, { groupIds: [g1] });
    assert.equal(c.groups.length, 1);
    assert.equal(c.groups[0].id, g1);
    assert.ok(c.inviteCode, 'admins see the invite code');
    // linked group members are now community members
    assert.ok(await inChat(c.announcementChatId, a.id));
    const ci = (await info(a, c.id)).body;
    assert.equal(ci.myRole, 'member');
    assert.equal(ci.memberCount, 3);
    assert.equal(ci.inviteCode, null, 'members don’t get the invite link');

    // announcements: only admins post (legacy + E2EE relay), members may react (control)
    const ann = c.announcementChatId;
    const blocked = await send(s, a, ann, 'hello?');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'admins_only');
    const relay = await api().post('/api/v1/relay/send').set(auth(a)).send({ chatId: ann, messageId: cid(), envelopes: [{ to: owner.id, type: 'msg', body: '{"v":1}' }] });
    assert.equal(relay.status, 403);
    assert.equal(relay.body.error.code, 'admins_only');
    assert.equal((await send(s, owner, ann, 'Water off tomorrow')).status, 201);

    // the chat list marks both
    const list = (await api().get('/api/v1/chats').set(auth(a))).body.chats as { id: string; communityId: string | null; announcement: boolean }[];
    assert.deepEqual(list.find((x) => x.id === ann) && { c: list.find((x) => x.id === ann)!.communityId, a: list.find((x) => x.id === ann)!.announcement }, { c: c.id, a: true });
    assert.equal(list.find((x) => x.id === g1)!.announcement, false);
    assert.equal(list.find((x) => x.id === g1)!.communityId, c.id);
    // group info says "Part of"
    const gi = (await api().get(`/api/v1/groups/${g1}`).set(auth(b))).body;
    assert.deepEqual(gi.community, { id: c.id, name: 'Green Valley', announcement: false });

    // the announcement group can't be run with the group endpoints
    assert.equal((await api().patch(`/api/v1/groups/${ann}`).set(auth(owner)).send({ adminOnlyMessages: false })).body.error.code, 'community_announcements');
    assert.equal((await api().post(`/api/v1/groups/${ann}/members`).set(auth(owner)).send({ userIds: [b.id] })).body.error.code, 'community_announcements');
    assert.equal((await api().delete(`/api/v1/groups/${ann}/members/${a.id}`).set(auth(owner))).body.error.code, 'community_announcements');
    assert.equal((await api().put(`/api/v1/groups/${ann}/roles/${a.id}`).set(auth(owner)).send({ role: 'admin' })).body.error.code, 'community_announcements');
    assert.equal((await api().post(`/api/v1/groups/${ann}/exit`).set(auth(a))).body.error.code, 'use_exit_community');

    // my communities
    const mine = (await api().get('/api/v1/communities').set(auth(b))).body.communities;
    assert.equal(mine.length, 1);
    assert.equal(mine[0].groupCount, 1);
    assert.equal(mine[0].announcementChatId, ann);
  });

  test('invite link joins the announcement group only; the group list is private to members', async () => {
    const [owner, a, joiner, outsider] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const open = await group(owner, [a]);
    const closed = await group(owner, [a], { permissions: { approvalRequired: true } });
    const c = await community(owner, { groupIds: [open, closed] });

    // outsiders can't see the community or its groups (404, not 403)
    assert.equal((await info(outsider, c.id)).status, 404);
    assert.equal((await api().get(`/api/v1/communities/${c.id}/members`).set(auth(outsider))).status, 404);
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups/${open}/join`).set(auth(outsider))).status, 404);

    const pre = (await api().get(`/api/v1/communities/invite/${c.inviteCode}`).set(auth(joiner))).body;
    assert.equal(pre.name, 'Green Valley');
    assert.equal(pre.groupCount, 2);
    assert.equal(pre.alreadyMember, false);
    assert.equal(pre.communityId, null);
    assert.equal(pre.members, undefined, 'never the members');

    const j = await joinByLink(joiner, c.inviteCode);
    assert.equal(j.status, 200, JSON.stringify(j.body));
    assert.equal(j.body.announcementChatId, c.announcementChatId);
    assert.ok(await inChat(c.announcementChatId, joiner.id));
    assert.equal(await inChat(open, joiner.id), false, 'not added to the groups');
    assert.equal((await joinByLink(joiner, c.inviteCode)).body.alreadyMember, true);

    const ci = (await info(joiner, c.id)).body;
    assert.equal(ci.groups.length, 2);
    for (const g of ci.groups) {
      assert.deepEqual(Object.keys(g).sort(), ['approvalRequired', 'avatarUrl', 'full', 'id', 'joined', 'memberCount', 'requested', 'title'], 'no members, no invite codes');
    }
    // member list: public profiles only, no phone numbers
    const members = (await api().get(`/api/v1/communities/${c.id}/members`).set(auth(joiner))).body.members as { user: Record<string, unknown>; role: string }[];
    assert.equal(members.length, 3);
    for (const m of members) assert.equal(m.user.mobile, undefined);
    assert.equal(members.find((m) => m.user.id === owner.id)!.role, 'admin');

    // open group: join directly; approval group: a request the group's admins answer
    const sOwner = await connect(s, owner);
    try {
      const joined = await api().post(`/api/v1/communities/${c.id}/groups/${open}/join`).set(auth(joiner));
      assert.deepEqual([joined.body.pending, joined.body.alreadyMember], [false, false]);
      assert.ok(await inChat(open, joiner.id));
      const told = waitFor(sOwner, 'chat:settings', (p) => p.chatId === closed);
      const req = await api().post(`/api/v1/communities/${c.id}/groups/${closed}/join`).set(auth(joiner));
      assert.equal(req.body.pending, true);
      await told;
      assert.equal(await inChat(closed, joiner.id), false);
      assert.equal((await info(joiner, c.id)).body.groups.find((g: { id: string }) => g.id === closed).requested, true);
      const gi = (await api().get(`/api/v1/groups/${closed}`).set(auth(owner))).body;
      assert.equal(gi.requests.length, 1);
      assert.equal((await api().post(`/api/v1/groups/${closed}/requests/${joiner.id}`).set(auth(owner)).send({ approve: true })).body.approved, true);
      assert.ok(await inChat(closed, joiner.id));
    } finally {
      sOwner.close();
    }

    // a fresh invite link: the old one stops working
    assert.equal((await api().post(`/api/v1/communities/${c.id}/invite`).set(auth(joiner))).status, 403);
    const rotated = await api().post(`/api/v1/communities/${c.id}/invite`).set(auth(owner));
    assert.notEqual(rotated.body.inviteCode, c.inviteCode);
    assert.equal((await joinByLink(outsider, c.inviteCode)).status, 404);
  });

  test('joining a linked group brings you into the community', async () => {
    const [owner, a, newbie] = await Promise.all([signup(s), signup(s), signup(s)]);
    const g = await group(owner, [a]);
    const c = await community(owner, { groupIds: [g] });
    const added = await api().post(`/api/v1/groups/${g}/members`).set(auth(owner)).send({ userIds: [newbie.id] });
    assert.deepEqual(added.body.added, [newbie.id]);
    assert.ok(await inChat(c.announcementChatId, newbie.id));
  });

  test('link / unlink, new groups inside, "who can add groups"', async () => {
    const [owner, a, b] = await Promise.all([signup(s), signup(s), signup(s)]);
    const c = await community(owner);
    assert.ok((await joinByLink(a, c.inviteCode)).status === 200);
    const aGroup = await group(a, [b]);

    // admins only by default
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(a)).send({ chatIds: [aGroup] })).status, 403);
    assert.equal((await api().patch(`/api/v1/communities/${c.id}`).set(auth(a)).send({ adminOnlyAddGroups: false })).status, 403);
    const upd = await api().patch(`/api/v1/communities/${c.id}`).set(auth(owner)).send({ adminOnlyAddGroups: false, name: 'Valley 2' });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.canAddGroups, true);
    // the announcement group mirrors the name
    const [ann] = await s.ctx.db.select().from(chats).where(eq(chats.id, c.announcementChatId));
    assert.equal(ann.title, 'Valley 2');

    // a member links a group they admin; only groups you admin
    const ownerGroup = await group(owner, [b]);
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(a)).send({ chatIds: [ownerGroup] })).status, 404, 'not in that group');
    const linked = await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(a)).send({ chatIds: [aGroup] });
    assert.deepEqual(linked.body.linked, [aGroup]);
    assert.ok(await inChat(c.announcementChatId, b.id));
    // a group belongs to one community only; announcement groups can't be linked
    const other = await community(a);
    assert.equal((await api().post(`/api/v1/communities/${other.id}/groups`).set(auth(a)).send({ chatIds: [aGroup] })).body.error.code, 'already_in_community');
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(a)).send({ chatIds: [other.announcementChatId] })).body.error.code, 'already_in_community');

    // a new group inside, starting with just me
    const made = await api().post(`/api/v1/communities/${c.id}/groups/new`).set(auth(owner)).send({ title: 'Parking', approvalRequired: true });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.chat.communityId, c.id);
    assert.equal((await info(owner, c.id)).body.groups.length, 2);

    // unlink: members stay in the community, the group stays a normal group
    assert.equal((await api().delete(`/api/v1/communities/${c.id}/groups/${aGroup}`).set(auth(b))).status, 403);
    assert.equal((await api().delete(`/api/v1/communities/${c.id}/groups/${aGroup}`).set(auth(owner))).status, 200);
    assert.equal((await api().get(`/api/v1/groups/${aGroup}`).set(auth(b))).body.community, null);
    assert.ok(await inChat(c.announcementChatId, b.id));
    assert.ok(await inChat(aGroup, b.id));
  });

  test('remove from community removes from every group; leave does the same with hand-over', async () => {
    const [owner, admin2, a, b] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    const g1 = await group(owner, [a, b]);
    const g2 = await group(a, [b, owner]); // a is g2's only admin
    const c = await community(owner, { groupIds: [g1] });
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(owner)).send({ chatIds: [g2] })).status, 403, 'owner isn’t g2’s admin');
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(a)).send({ chatIds: [g2] })).status, 403, 'admins only');
    await api().patch(`/api/v1/communities/${c.id}`).set(auth(owner)).send({ adminOnlyAddGroups: false });
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(a)).send({ chatIds: [g2] })).status, 200);
    assert.equal((await joinByLink(admin2, c.inviteCode)).status, 200);

    // roles
    assert.equal((await api().put(`/api/v1/communities/${c.id}/admins/${admin2.id}`).set(auth(a))).status, 403);
    const sb = await connect(s, b);
    try {
      const told = waitFor(sb, 'chat:member', (p) => p.chatId === c.announcementChatId && p.userId === admin2.id && p.role === 'admin');
      assert.equal((await api().put(`/api/v1/communities/${c.id}/admins/${admin2.id}`).set(auth(owner))).body.role, 'admin');
      await told;
    } finally {
      sb.close();
    }
    // new community admin may post announcements and manage, but not remove or dismiss the creator
    assert.equal((await send(s, admin2, c.announcementChatId, 'Hi all')).status, 201);
    assert.equal((await api().delete(`/api/v1/communities/${c.id}/members/${owner.id}`).set(auth(admin2))).body.error.code, 'community_owner');
    assert.equal((await api().delete(`/api/v1/communities/${c.id}/admins/${owner.id}`).set(auth(admin2))).body.error.code, 'community_owner');
    assert.equal((await api().delete(`/api/v1/communities/${c.id}/members/${b.id}`).set(auth(a))).status, 403);

    // remove a (g2's only admin) from everything
    const sa = await connect(s, a);
    try {
      const removed = waitFor(sa, 'community:removed', (p) => p.communityId === c.id);
      assert.equal((await api().delete(`/api/v1/communities/${c.id}/members/${a.id}`).set(auth(admin2))).status, 204);
      await removed;
    } finally {
      sa.close();
    }
    for (const id of [c.announcementChatId, g1, g2]) assert.equal(await inChat(id, a.id), false);
    // g2 still has an admin: its longest-standing member
    const g2Admins = await s.ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, g2), eq(chatMembers.role, 'admin'), isNull(chatMembers.leftAt)));
    assert.equal(g2Admins.length, 1);
    assert.equal((await info(a, c.id)).status, 404);

    // leave: out of the announcement group and its groups
    const left = await api().post(`/api/v1/communities/${c.id}/exit`).set(auth(b));
    assert.equal(left.status, 200);
    for (const id of [c.announcementChatId, g1, g2]) assert.equal(await inChat(id, b.id), false);

    // last admin can't be dismissed; the creator leaving hands admin to the next one
    assert.equal((await api().delete(`/api/v1/communities/${c.id}/admins/${admin2.id}`).set(auth(admin2))).status, 200);
    assert.equal((await api().delete(`/api/v1/communities/${c.id}/admins/${owner.id}`).set(auth(owner))).body.error.code, 'last_admin');
    assert.equal((await api().post(`/api/v1/communities/${c.id}/exit`).set(auth(owner))).status, 200);
    assert.equal((await info(admin2, c.id)).body.myRole, 'admin');
  });

  test('deactivate: groups stay as normal groups, the announcement group goes', async () => {
    const [owner, admin2, a] = await Promise.all([signup(s), signup(s), signup(s)]);
    const g = await group(owner, [a, admin2]);
    const c = await community(owner, { groupIds: [g] });
    await api().put(`/api/v1/communities/${c.id}/admins/${admin2.id}`).set(auth(owner));
    assert.equal((await api().delete(`/api/v1/communities/${c.id}`).set(auth(a))).status, 403);
    assert.equal((await api().delete(`/api/v1/communities/${c.id}`).set(auth(admin2))).body.error.code, 'community_owner', 'the creator decides while still an admin');
    const sa = await connect(s, a);
    try {
      const gone = waitFor(sa, 'chat:deleted', (p) => p.chatId === c.announcementChatId);
      const done = waitFor(sa, 'community:deleted', (p) => p.communityId === c.id);
      assert.equal((await api().delete(`/api/v1/communities/${c.id}`).set(auth(owner))).status, 200);
      await Promise.all([gone, done]);
    } finally {
      sa.close();
    }
    assert.equal((await s.ctx.db.select().from(communities).where(eq(communities.id, c.id))).length, 0);
    assert.equal((await s.ctx.db.select().from(chats).where(eq(chats.id, c.announcementChatId))).length, 0);
    const [gRow] = await s.ctx.db.select().from(chats).where(eq(chats.id, g));
    assert.equal(gRow.communityId, null);
    assert.ok(await inChat(g, a.id));
    assert.equal((await api().get(`/api/v1/groups/${g}`).set(auth(a))).body.community, null);
  });

  test('blocked users can’t add you; Groups privacy sends an invite instead', async () => {
    const [owner, blocker, picky, ok] = await Promise.all([signup(s), signup(s), signup(s), signup(s)]);
    await api().put(`/api/v1/users/${owner.id}/block`).set(auth(blocker));
    await api().patch('/api/v1/users/me/settings').set(auth(picky)).send({ privacy: { groups: 'contacts' } });
    const c = await community(owner);
    const r = await api().post(`/api/v1/communities/${c.id}/members`).set(auth(owner)).send({ userIds: [blocker.id, picky.id, ok.id] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.added, [ok.id]);
    assert.deepEqual(r.body.skipped, [blocker.id]);
    assert.deepEqual(r.body.needsInvite, [picky.id]);
    assert.equal(await inChat(c.announcementChatId, blocker.id), false);

    // linking a group doesn't pull in someone who blocked the linker
    const host = await signup(s);
    const g = await group(host, [owner, blocker]);
    await api().put(`/api/v1/groups/${g}/admins/${owner.id}`).set(auth(host));
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(owner)).send({ chatIds: [g] })).status, 200);
    assert.equal(await inChat(c.announcementChatId, blocker.id), false);
    assert.ok(await inChat(g, blocker.id), 'still in their group');
  });

  test('limits: 50 groups per community, members bounded by the group size cap', async () => {
    const [owner, m] = await Promise.all([signup(s), signup(s)]);
    const c = await community(owner);
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) {
      const r = await api().post(`/api/v1/communities/${c.id}/groups/new`).set(auth(owner)).send({ title: `Block ${i}` });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      ids.push(r.body.chat.id);
    }
    const extra = await group(owner, [m]);
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups`).set(auth(owner)).send({ chatIds: [extra] })).body.error.code, 'too_many_groups');
    assert.equal((await api().post(`/api/v1/communities/${c.id}/groups/new`).set(auth(owner)).send({ title: 'One more' })).body.error.code, 'too_many_groups');

    // fill the announcement group to the cap with stand-in accounts, then the link is full
    const fillers = await s.ctx.db.insert(users).values(Array.from({ length: 255 }, (_, i) => ({
      name: `Filler ${i}`, username: `filler_${i}_${Math.random().toString(36).slice(2, 6)}`, email: `filler${i}.${Math.random().toString(36).slice(2, 6)}@example.com`,
    }))).returning({ id: users.id });
    await s.ctx.db.insert(chatMembers).values(fillers.map((f) => ({ chatId: c.announcementChatId, userId: f.id })));
    assert.equal((await info(owner, c.id)).body.memberCount, 256);
    assert.equal((await joinByLink(m, c.inviteCode)).body.error.code, 'community_full');
    // joining a linked group that would grow the community is refused too
    assert.equal((await api().post(`/api/v1/groups/${ids[0]}/members`).set(auth(owner)).send({ userIds: [m.id] })).body.error.code, 'community_full');
  });

  test('account deletion leaves communities with admin hand-over', async () => {
    const [owner, a] = await Promise.all([signup(s), signup(s)]);
    const g = await group(owner, [a]);
    const c = await community(owner, { groupIds: [g] });
    const del = await api().delete('/api/v1/users/me').set(auth(owner)).send({ password: owner.password });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const ci = await info(a, c.id);
    assert.equal(ci.status, 200);
    assert.equal(ci.body.myRole, 'admin', 'longest-standing member takes over');
    assert.equal(ci.body.memberCount, 1);

    // the last member leaving ends the community; its groups stay
    assert.equal((await api().post(`/api/v1/communities/${c.id}/exit`).set(auth(a))).status, 200);
    assert.equal((await s.ctx.db.select().from(communities).where(eq(communities.id, c.id))).length, 0);
    assert.equal((await s.ctx.db.select().from(chats).where(eq(chats.id, g))).length, 1);
  });
});
