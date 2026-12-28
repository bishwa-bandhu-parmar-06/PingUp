/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { auth, connect, expectNo, pair, send, signup, startTestServer, waitFor, type TestServer, type TestUser } from './helpers.js';

/** Settings › Privacy rules (last seen, photo, About, groups), enforced by the server. */
let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const api = () => s.api;

const settings = (u: TestUser, body: Record<string, unknown>) => api().patch('/api/v1/users/me/settings').set(auth(u)).send(body);
const profileOf = async (viewer: TestUser, subject: TestUser) => (await api().get(`/api/v1/users/${subject.id}`).set(auth(viewer))).body;
const direct = (a: TestUser, b: TestUser) => api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id });

/** owner + two contacts (shared 1-to-1 chats) + one stranger, all with a photo-like avatar and an About */
async function circle() {
  const { a: owner, b: friend } = await pair(s);
  const other = await signup(s);
  await direct(owner, other);
  const stranger = await signup(s);
  await api().patch('/api/v1/users/me').set(auth(owner)).send({ about: 'Busy building Vaanio' });
  return { owner, friend, other, stranger };
}

describe('privacy settings', { timeout: 60_000 }, () => {
  test('saves every level and the "except" lists; GET /users/me/privacy returns them', async () => {
    const { owner, friend, other } = await circle();
    const r = await settings(owner, {
      privacy: { lastSeen: 'except', online: 'same', avatar: 'except', about: 'nobody', groups: 'except' },
      exceptions: { lastSeen: [friend.id], avatar: [friend.id, other.id], groups: [other.id], about: [] },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.settings.privacy, { lastSeen: 'except', online: 'same', avatar: 'except', about: 'nobody', groups: 'except' });
    const p = (await api().get('/api/v1/users/me/privacy').set(auth(owner))).body;
    assert.deepEqual(p.exceptions.lastSeen.map((x: { id: string }) => x.id), [friend.id]);
    assert.deepEqual(p.exceptions.avatar.map((x: { id: string }) => x.id).sort(), [friend.id, other.id].sort());
    assert.deepEqual(p.exceptions.groups.map((x: { id: string }) => x.id), [other.id]);
    assert.deepEqual(p.exceptions.about, []);
    // replacing a list drops the old entries; junk is refused
    await settings(owner, { exceptions: { avatar: [other.id] } });
    const q = (await api().get('/api/v1/users/me/privacy').set(auth(owner))).body;
    assert.deepEqual(q.exceptions.avatar.map((x: { id: string }) => x.id), [other.id]);
    assert.equal((await settings(owner, { privacy: { lastSeen: 'friends' } })).status, 400);
    assert.equal((await settings(owner, { exceptions: { avatar: ['not-a-uuid'] } })).status, 400);
  });

  test('About: everyone / my contacts / except / nobody', async () => {
    const { owner, friend, other, stranger } = await circle();
    await settings(owner, { privacy: { about: 'everyone' } });
    assert.equal((await profileOf(stranger, owner)).about, 'Busy building Vaanio');
    await settings(owner, { privacy: { about: 'contacts' } });
    assert.equal((await profileOf(stranger, owner)).about, null, 'not a contact');
    assert.equal((await profileOf(friend, owner)).about, 'Busy building Vaanio');
    await settings(owner, { privacy: { about: 'except' }, exceptions: { about: [friend.id] } });
    assert.equal((await profileOf(friend, owner)).about, null, 'excluded contact');
    assert.equal((await profileOf(other, owner)).about, 'Busy building Vaanio', 'other contacts still see it');
    assert.equal((await profileOf(stranger, owner)).about, null);
    await settings(owner, { privacy: { about: 'nobody' } });
    assert.equal((await profileOf(other, owner)).about, null);
  });

  test('last seen & online: excluded contacts get neither; "online: everyone" still shows online', async () => {
    const { owner, friend, other } = await circle();
    await settings(owner, { privacy: { lastSeen: 'except', online: 'same' }, exceptions: { lastSeen: [friend.id] } });
    const so = await connect(s, owner);
    try {
      const pf = await profileOf(friend, owner);
      assert.equal(pf.online, null, 'excluded: no online');
      assert.equal(pf.lastSeenAt, null);
      assert.equal((await profileOf(other, owner)).online, true, 'other contacts see online');
      await settings(owner, { privacy: { online: 'everyone' } });
      const pf2 = await profileOf(friend, owner);
      assert.equal(pf2.online, true, 'online visible to everyone');
      assert.equal(pf2.lastSeenAt, null);
    } finally {
      so.disconnect();
    }
    // went offline: the excluded friend may know (online: everyone) but never gets the last-seen time
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await profileOf(friend, owner)).lastSeenAt, null);
    assert.ok((await profileOf(other, owner)).lastSeenAt, 'other contacts see the time');
  });

  test('last seen reciprocity: with mine on Nobody I don’t see anyone’s last seen (online still shows)', async () => {
    const { owner, other } = await circle();
    await settings(owner, { privacy: { lastSeen: 'everyone', online: 'everyone' } });
    const so = await connect(s, owner);
    so.disconnect();
    await new Promise((r) => setTimeout(r, 200));
    assert.ok((await profileOf(other, owner)).lastSeenAt, 'other sees the time');
    await settings(other, { privacy: { lastSeen: 'nobody' } });
    assert.equal((await profileOf(other, owner)).lastSeenAt, null, 'hides own → sees nobody’s');
    const so2 = await connect(s, owner);
    try {
      assert.equal((await profileOf(other, owner)).online, true, 'online still follows the owner’s choice');
    } finally {
      so2.disconnect();
    }
  });

  test('status audience: an id that isn’t an account is dropped, not a failed save', async () => {
    const { owner, friend } = await circle();
    const r = await api().put('/api/v1/statuses/audience').set(auth(owner)).send({ audience: 'except', except: [friend.id, '00000000-0000-4000-8000-000000000000'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.except, [friend.id]);
  });

  test('status privacy changes don’t affect statuses already posted (snapshot), only new ones', async () => {
    const { owner, friend } = await circle();
    const sees = async (id: string) =>
      ((await api().get('/api/v1/statuses').set(auth(friend))).body.updates as { user: { id: string }; statuses: { id: string }[] }[])
        .some((u) => u.user.id === owner.id && u.statuses.some((x) => x.id === id));
    const before = (await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'posted to my contacts', background: '#7C3AED' })).body;
    assert.ok(before.id, JSON.stringify(before));
    assert.equal(await sees(before.id), true);
    assert.equal((await api().put('/api/v1/statuses/audience').set(auth(owner)).send({ audience: 'except', except: [friend.id] })).status, 200);
    assert.equal(await sees(before.id), true, 'already shared: still visible');
    assert.equal((await api().post(`/api/v1/statuses/${before.id}/view`).set(auth(friend))).status < 300, true, 'and can still be opened');
    const after = (await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'after the change', background: '#7C3AED' })).body;
    assert.equal(await sees(after.id), false, 'new statuses follow the new setting');
    // a block still hides even an already-shared status
    await api().put(`/api/v1/users/${friend.id}/block`).set(auth(owner));
    assert.equal(await sees(before.id), false, 'blocked: hidden');
  });

  test('a status posted before two people became contacts shows once they are (not for people still excluded)', async () => {
    const owner = await signup(s);
    const late = await signup(s);
    const hidden = await signup(s);
    const sees = async (u: TestUser, id: string) =>
      ((await api().get('/api/v1/statuses').set(auth(u))).body.updates as { user: { id: string }; statuses: { id: string }[] }[])
        .some((x) => x.user.id === owner.id && x.statuses.some((y) => y.id === id));
    assert.equal((await api().put('/api/v1/statuses/audience').set(auth(owner)).send({ audience: 'except', except: [hidden.id] })).status, 200);
    const st = (await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'before we chatted', background: '#7C3AED' })).body;
    assert.ok(st.id, JSON.stringify(st));
    assert.equal(await sees(late, st.id), false, 'not a contact yet');
    // they start chatting after it was posted
    await direct(owner, late);
    await direct(late, owner);
    await direct(owner, hidden);
    await direct(hidden, owner);
    assert.equal(await sees(late, st.id), true, 'a contact now: the status shows');
    assert.equal((await api().post(`/api/v1/statuses/${st.id}/view`).set(auth(late))).status < 300, true, 'and opens');
    assert.equal(await sees(hidden, st.id), false, 'the owner’s except list still hides it');
    await api().put(`/api/v1/users/${late.id}/block`).set(auth(owner));
    assert.equal(await sees(late, st.id), false, 'blocked: hidden');
  });

  test('presence events respect the except list', async () => {
    const { owner, friend, other } = await circle();
    await settings(owner, { privacy: { lastSeen: 'except', online: 'same' }, exceptions: { lastSeen: [friend.id] } });
    const sf = await connect(s, friend);
    const sOther = await connect(s, other);
    try {
      const seen = waitFor(sOther, 'presence', (p) => p.userId === owner.id && p.online);
      const none = expectNo(sf, 'presence', (p) => p.userId === owner.id, 600);
      const so = await connect(s, owner);
      await seen;
      await none;
      so.disconnect();
    } finally {
      sf.disconnect();
      sOther.disconnect();
    }
  });

  test('profile photo: hidden users get no photo (the app shows the placeholder)', async () => {
    const { owner, friend, other, stranger } = await circle();
    // a stored avatar (set directly: the photo upload itself is covered in profile-about.test)
    await s.ctx.db.execute(`update users set avatar_url = 'https://example.com/a.jpg' where id = '${owner.id}'`);
    await settings(owner, { privacy: { avatar: 'except' }, exceptions: { avatar: [friend.id] } });
    assert.equal((await profileOf(friend, owner)).avatarUrl, null);
    assert.equal((await profileOf(other, owner)).avatarUrl, 'https://example.com/a.jpg');
    assert.equal((await profileOf(stranger, owner)).avatarUrl, null);
    // the chat list uses the same check
    const chats = (await api().get('/api/v1/chats').set(auth(friend))).body.chats as { peer?: { id: string; avatarUrl: string | null } }[];
    const row = chats.find((c) => c.peer?.id === owner.id);
    assert.equal(row?.peer?.avatarUrl, null);
  });

  test('groups: who can add me — contacts / except; others get an invite instead', async () => {
    const { owner, friend, other, stranger } = await circle();
    await settings(owner, { privacy: { groups: 'contacts' } });
    const byStranger = await api().post('/api/v1/groups').set(auth(stranger)).send({ title: 'Strangers', memberIds: [owner.id] });
    assert.equal(byStranger.status, 201, JSON.stringify(byStranger.body));
    assert.deepEqual(byStranger.body.needsInvite, [owner.id], 'not added: invite instead');
    const info = (await api().get(`/api/v1/groups/${byStranger.body.chat.id}`).set(auth(stranger))).body;
    assert.ok(!JSON.stringify(info).includes(owner.id), 'owner is not a member');

    const byFriend = await api().post('/api/v1/groups').set(auth(friend)).send({ title: 'Friends', memberIds: [owner.id] });
    assert.deepEqual(byFriend.body.needsInvite, []);

    await settings(owner, { privacy: { groups: 'except' }, exceptions: { groups: [friend.id] } });
    const added = await api().post(`/api/v1/groups/${byStranger.body.chat.id}/members`).set(auth(stranger)).send({ userIds: [owner.id] });
    assert.deepEqual(added.body.added, []);
    assert.deepEqual(added.body.needsInvite, [owner.id]);
    const g2 = await api().post('/api/v1/groups').set(auth(friend)).send({ title: 'Again', memberIds: [owner.id] });
    assert.deepEqual(g2.body.needsInvite, [owner.id], 'excluded contact');
    const g3 = await api().post('/api/v1/groups').set(auth(other)).send({ title: 'Other', memberIds: [owner.id] });
    assert.deepEqual(g3.body.needsInvite, [], 'other contacts can add');

    await settings(owner, { privacy: { groups: 'everyone' } });
    const g4 = await api().post('/api/v1/groups').set(auth(stranger)).send({ title: 'Open', memberIds: [owner.id] });
    assert.deepEqual(g4.body.needsInvite, []);
  });

  test('read receipts: off on either side → 1-to-1 shows delivered, not read', async () => {
    const { a, b, chatId } = await pair(s);
    const m = (await send(s, a, chatId, 'hello')).body.message as { id: string };
    const statusOf = async () => ((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(a))).body.messages as { id: string; status: string }[]).find((x) => x.id === m.id)?.status;
    await settings(b, { readReceipts: false });
    await api().post(`/api/v1/chats/${chatId}/read`).set(auth(b)).send({});
    assert.equal(await statusOf(), 'delivered', 'reader has them off');
    await settings(b, { readReceipts: true });
    assert.equal(await statusOf(), 'read');
    await settings(a, { readReceipts: false });
    assert.equal(await statusOf(), 'delivered', 'mine off: I don’t see theirs either');
  });

  test('read receipts off doesn’t change groups', async () => {
    const { a, b } = await pair(s);
    const g = (await api().post('/api/v1/groups').set(auth(a)).send({ title: 'Team', memberIds: [b.id] })).body.chat.id as string;
    await settings(b, { readReceipts: false });
    const m = (await send(s, a, g, 'team update')).body.message as { id: string };
    await api().post(`/api/v1/chats/${g}/read`).set(auth(b)).send({});
    const st = ((await api().get(`/api/v1/chats/${g}/messages`).set(auth(a))).body.messages as { id: string; status: string }[]).find((x) => x.id === m.id)?.status;
    assert.equal(st, 'read');
  });
});
