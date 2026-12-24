/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { auth, cid, connect, emitAck, expectNo, pair, send, signup, sleep, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer({ CALL_RING_TIMEOUT_SECONDS: '5' }); });
after(async () => { await s.close(); });
const api = () => s.api;
const T = { timeout: 30_000 };

const chatOf = async (u: { accessToken: string }, chatId: string) => (await api().get('/api/v1/chats').set(auth(u))).body.chats.find((c: any) => c.id === chatId);

describe('chat list management', T, () => {
  test('pin (max 3), mute, archive (unpins), favorite, mark unread/read', async () => {
    const me = await signup(s);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const o = await signup(s);
      ids.push((await api().post('/api/v1/chats/direct').set(auth(me)).send({ userId: o.id })).body.id);
    }
    const act = (body: object) => api().post('/api/v1/chats/actions').set(auth(me)).send(body);
    assert.equal((await act({ chatIds: ids.slice(0, 3), action: 'pin' })).status, 200);
    const over = await act({ chatIds: [ids[3]], action: 'pin' });
    assert.equal(over.status, 409);
    assert.equal(over.body.error.code, 'pin_limit');
    const list = (await api().get('/api/v1/chats').set(auth(me))).body.chats;
    assert.deepEqual(list.slice(0, 3).map((c: any) => c.pinned), [true, true, true]);

    const muted = await act({ chatIds: [ids[0]], action: 'mute', muteSeconds: 28800 });
    assert.equal(muted.body.chats[0].muted, true);
    const archived = await act({ chatIds: [ids[1]], action: 'archive' });
    assert.equal(archived.body.chats[0].archived, true);
    assert.equal(archived.body.chats[0].pinned, false, 'archiving unpins');
    assert.equal((await act({ chatIds: [ids[3]], action: 'pin' })).status, 200, 'a pin slot freed up');
    assert.equal((await act({ chatIds: [ids[2]], action: 'favorite' })).body.chats[0].favorite, true);
    assert.equal((await act({ chatIds: [ids[2]], action: 'unread' })).body.chats[0].markedUnread, true);
    assert.equal((await act({ chatIds: [ids[2]], action: 'read' })).body.chats[0].markedUnread, false);
    assert.equal((await act({ chatIds: [ids[0]], action: 'nope' })).status, 400);
  });

  test('keep archived: on → stays archived on new message; off → pops out', async () => {
    const { a, b, chatId } = await pair(s);
    await api().post('/api/v1/chats/actions').set(auth(b)).send({ chatIds: [chatId], action: 'archive' });
    await send(s, a, chatId, 'still archived?');
    assert.equal((await chatOf(b, chatId)).archived, true);
    await api().patch('/api/v1/users/me/settings').set(auth(b)).send({ keepArchived: false });
    await send(s, a, chatId, 'now?');
    assert.equal((await chatOf(b, chatId)).archived, false);
  });

  test('clear chat (keep starred) and delete chat (comes back on a new message)', async () => {
    const { a, b, chatId } = await pair(s);
    const m1 = (await send(s, a, chatId, 'keep me')).body.message;
    await send(s, a, chatId, 'drop me');
    await api().put(`/api/v1/messages/${m1.id}/star`).set(auth(b)).send({ starred: true });
    assert.equal((await api().post(`/api/v1/chats/${chatId}/clear`).set(auth(b)).send({ keepStarred: true })).status, 204);
    const left = (await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b))).body.messages;
    assert.deepEqual(left.map((m: any) => m.text), ['keep me']);
    assert.equal((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(a))).body.messages.length, 2, 'other side untouched');

    assert.equal((await api().delete(`/api/v1/chats/${chatId}`).set(auth(b))).status, 204);
    assert.equal(await chatOf(b, chatId), undefined);
    await sleep(5);
    await send(s, a, chatId, 'hello again');
    const back = await chatOf(b, chatId);
    assert.ok(back, 'chat reappears');
    assert.equal(back.lastMessage.text, 'hello again');
    assert.equal(back.unreadCount, 1);
  });
});

describe('groups & polls', T, () => {
  test('WhatsApp group permissions: unnamed groups, who can add / share, admin approval, member tags', async () => {
    const owner = await signup(s, { name: 'Owner Person' });
    const a = await signup(s, { name: 'Bikash Parmar' });
    const b = await signup(s, { name: 'Sweety Singh' });
    const c = await signup(s);
    const joiner = await signup(s, { name: 'Late Joiner' });
    const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: '', memberIds: [a.id, b.id], disappearingSeconds: 86400 });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    const gid = g.body.chat.id;
    let info = (await api().get(`/api/v1/groups/${gid}`).set(auth(owner))).body;
    assert.equal(info.named, false);
    assert.equal(info.title, 'Bikash & Sweety');
    assert.equal(info.disappearingSeconds, 86400);
    assert.deepEqual([info.adminOnlyAdd, info.adminOnlyInvite, info.approvalRequired, info.adminOnlyEdit], [false, true, false, false]);
    const sys = (await api().get(`/api/v1/chats/${gid}/messages`).set(auth(a))).body.messages.map((m: any) => m.text);
    assert.ok(sys.some((t: string) => /created this group/.test(t)) && sys.some((t: string) => /added Bikash Parmar and Sweety Singh/.test(t)), JSON.stringify(sys));

    // Add new members: everyone → a plain member can add; only admins → they can't
    assert.equal((await api().post(`/api/v1/groups/${gid}/members`).set(auth(a)).send({ userIds: [c.id] })).status, 200);
    assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(a)).send({ adminOnlyAdd: true })).status, 403, 'members cannot change permissions');
    assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ adminOnlyAdd: true, adminOnlyInvite: false, approvalRequired: true })).status, 200);
    assert.equal((await api().post(`/api/v1/groups/${gid}/members`).set(auth(a)).send({ userIds: [joiner.id] })).status, 403);

    // Share group invite: everyone → members see the code
    const code = (await api().get(`/api/v1/groups/${gid}`).set(auth(b))).body.inviteCode;
    assert.ok(code);
    const pre = (await api().get(`/api/v1/groups/invite/${code}`).set(auth(joiner))).body;
    assert.equal(pre.memberCount, 4);
    assert.equal(pre.approvalRequired, true);
    assert.equal(pre.chatId, null);

    // Require admin approval: joining waits; the admin approves
    const j = (await api().post('/api/v1/groups/join').set(auth(joiner)).send({ code })).body;
    assert.equal(j.pending, true);
    assert.notEqual((await send(s, joiner, gid, 'hi')).status, 201, 'not a member until approved');
    info = (await api().get(`/api/v1/groups/${gid}`).set(auth(owner))).body;
    assert.equal(info.requests.length, 1);
    assert.equal((await api().get(`/api/v1/groups/${gid}`).set(auth(a))).body.requests.length, 0, 'only admins see requests');
    assert.equal((await api().post(`/api/v1/groups/${gid}/requests/${joiner.id}`).set(auth(a)).send({ approve: true })).status, 403);
    assert.equal((await api().post(`/api/v1/groups/${gid}/requests/${joiner.id}`).set(auth(owner)).send({ approve: true })).body.approved, true);
    assert.equal((await send(s, joiner, gid, 'thanks!')).status, 201);

    // member tag + naming the group
    assert.equal((await api().put(`/api/v1/groups/${gid}/tag`).set(auth(b)).send({ tag: 'Sweety' })).status, 200);
    assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(a)).send({ title: 'Family', description: 'Our group' })).status, 200);
    info = (await api().get(`/api/v1/groups/${gid}`).set(auth(owner))).body;
    assert.equal(info.named, true);
    assert.equal(info.members.find((m: any) => m.user.id === b.id).tag, 'Sweety');
  });
  test('create, admin-only messages, add/remove, promote, invite link, exit hands over admin', async () => {
    const owner = await signup(s);
    const m1 = await signup(s);
    const m2 = await signup(s);
    const late = await signup(s);
    const s1 = await connect(s, m1);
    try {
      const added = waitFor(s1, 'chat:added');
      const g = await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Trip 🏔️', memberIds: [m1.id, m2.id] });
      assert.equal(g.status, 201, JSON.stringify(g.body));
      const gid = g.body.chat.id;
      assert.equal(g.body.chat.memberCount, 3);
      assert.equal(g.body.chat.role, 'admin');
      await added;

      assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(m1)).send({ adminOnlyMessages: true })).status, 403);
      assert.equal((await api().patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ adminOnlyMessages: true })).status, 200);
      const blocked = await send(s, m1, gid, 'can I talk?');
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.error.code, 'admins_only');
      assert.equal((await send(s, owner, gid, 'admins only now')).status, 201);

      assert.equal((await api().put(`/api/v1/groups/${gid}/admins/${m1.id}`).set(auth(owner))).status, 204);
      assert.equal((await send(s, m1, gid, 'I am admin')).status, 201);

      const info = await api().get(`/api/v1/groups/${gid}`).set(auth(owner));
      assert.ok(info.body.inviteCode);
      assert.equal((await api().get(`/api/v1/groups/${gid}`).set(auth(m2))).body.inviteCode, null, 'members do not see the invite code');
      const join = await api().post('/api/v1/groups/join').set(auth(late)).send({ code: info.body.inviteCode });
      assert.equal(join.body.chatId, gid);
      // the late joiner can't see history from before they joined
      const hist = (await api().get(`/api/v1/chats/${gid}/messages`).set(auth(late))).body.messages;
      assert.ok(hist.every((m: any) => m.kind === 'system'), JSON.stringify(hist.map((m: any) => m.text)));

      const removed = waitFor(s1, 'message:new', (m) => m.kind === 'system' && /removed/.test(m.text));
      assert.equal((await api().delete(`/api/v1/groups/${gid}/members/${m2.id}`).set(auth(m1))).status, 204);
      await removed;
      assert.equal((await send(s, m2, gid, 'still here?')).body.error.code, 'not_a_participant');

      // owner and m1 leave → late (longest-standing remaining member) becomes admin
      assert.equal((await api().post(`/api/v1/groups/${gid}/exit`).set(auth(owner))).status, 200);
      assert.equal((await api().delete(`/api/v1/chats/${gid}`).set(auth(m1))).body.error.code, 'exit_group_first');
      const ex = await api().post(`/api/v1/groups/${gid}/exit`).set(auth(m1));
      assert.equal(ex.body.left, true);
      const after = await api().get(`/api/v1/groups/${gid}`).set(auth(late));
      assert.equal(after.body.myRole, 'admin');
      assert.equal((await api().delete(`/api/v1/chats/${gid}`).set(auth(m1))).status, 204, 'can delete after exiting');
    } finally {
      s1.close();
    }
  });

  test('polls: single choice replaces vote, multiple choice, live updates', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const gid = (await api().post('/api/v1/groups').set(auth(a)).send({ title: 'Lunch', memberIds: [b.id] })).body.chat.id;
    const sa = await connect(s, a);
    try {
      const p = await api().post(`/api/v1/chats/${gid}/messages`).set(auth(a)).send({
        clientMessageId: cid(), kind: 'poll', poll: { question: 'Where?', options: ['Dosa', 'Pizza', 'Thali'] },
      });
      assert.equal(p.status, 201, JSON.stringify(p.body));
      const msg = p.body.message;
      const [dosa, pizza] = msg.poll.options;
      const live = waitFor(sa, 'poll:updated');
      const v1 = await api().post(`/api/v1/messages/${msg.id}/vote`).set(auth(b)).send({ optionIds: [dosa.id] });
      assert.equal(v1.body.options[0].votes, 1);
      assert.deepEqual((await live).poll.options[0].voterIds, [b.id]);
      const v2 = await api().post(`/api/v1/messages/${msg.id}/vote`).set(auth(b)).send({ optionIds: [pizza.id] });
      assert.deepEqual(v2.body.options.map((o: any) => o.votes), [0, 1, 0]);
      assert.equal((await api().post(`/api/v1/messages/${msg.id}/vote`).set(auth(b)).send({ optionIds: [dosa.id, pizza.id] })).body.error.code, 'single_choice');
      const dupOpts = await api().post(`/api/v1/chats/${gid}/messages`).set(auth(a)).send({ clientMessageId: cid(), kind: 'poll', poll: { question: 'x', options: ['A', 'a'] } });
      assert.equal(dupOpts.status, 400);

      const multi = (await api().post(`/api/v1/chats/${gid}/messages`).set(auth(a)).send({
        clientMessageId: cid(), kind: 'poll', poll: { question: 'Which days?', options: ['Mon', 'Tue', 'Wed'], allowMultiple: true },
      })).body.message;
      const mv = await api().post(`/api/v1/messages/${multi.id}/vote`).set(auth(b)).send({ optionIds: multi.poll.options.slice(0, 2).map((o: any) => o.id) });
      assert.deepEqual(mv.body.options.map((o: any) => o.votes), [1, 1, 0]);
      const retract = await api().post(`/api/v1/messages/${multi.id}/vote`).set(auth(b)).send({ optionIds: [] });
      assert.deepEqual(retract.body.options.map((o: any) => o.votes), [0, 0, 0]);
    } finally {
      sa.close();
    }
  });

  test('group message ticks: read only when everyone has read it', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const c = await signup(s);
    const gid = (await api().post('/api/v1/groups').set(auth(a)).send({ title: 'Ticks', memberIds: [b.id, c.id] })).body.chat.id;
    const m = (await send(s, a, gid, 'everyone read this')).body.message;
    await api().post(`/api/v1/chats/${gid}/read`).set(auth(b)).send({});
    const status = async () => (await api().get(`/api/v1/chats/${gid}/messages`).set(auth(a))).body.messages.find((x: any) => x.id === m.id).status;
    assert.equal(await status(), 'sent', 'c has not received it yet');
    await api().post('/api/v1/messages/delivered').set(auth(c)).send({ messageIds: [m.id] });
    assert.equal(await status(), 'delivered');
    await api().post(`/api/v1/chats/${gid}/read`).set(auth(c)).send({});
    assert.equal(await status(), 'read');
  });
});

describe('status updates', T, () => {
  test('close friends statuses reach only close friends; mentions must be able to see it', async () => {
    const { a: owner, b: friend } = await pair(s);
    const other = await signup(s);
    assert.equal((await api().post('/api/v1/chats/direct').set(auth(owner)).send({ userId: other.id })).status, 200);
    const stranger = await signup(s);

    // only contacts can be close friends
    const cf = await api().put('/api/v1/statuses/close-friends').set(auth(owner)).send({ userIds: [friend.id, stranger.id] });
    assert.equal(cf.status, 200, JSON.stringify(cf.body));
    assert.deepEqual(cf.body.userIds, [friend.id]);
    assert.deepEqual((await api().get('/api/v1/statuses/close-friends').set(auth(owner))).body.userIds, [friend.id]);

    // mentioning someone who can't see a close-friends status is refused
    const bad = await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'Just us', audience: 'close_friends', mentions: [other.id] });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'mention_not_allowed');

    const so = await connect(s, friend);
    try {
      const mention = waitFor(so, 'status:mention');
      const st = await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'Just us', audience: 'close_friends', mentions: [friend.id] });
      assert.equal(st.status, 201, JSON.stringify(st.body));
      assert.equal(st.body.audience, 'close_friends');
      assert.deepEqual(st.body.mentions, [friend.id], 'the owner sees who they mentioned');
      assert.equal((await mention).statusId, st.body.id);

      const forFriend = (await api().get('/api/v1/statuses').set(auth(friend))).body.updates.find((u: any) => u.user.id === owner.id);
      assert.equal(forFriend.statuses[0].mentionedMe, true);
      assert.equal(forFriend.statuses[0].mentions, undefined, 'viewers never get the mention list');
      const forOther = (await api().get('/api/v1/statuses').set(auth(other))).body.updates.find((u: any) => u.user.id === owner.id);
      assert.equal(forOther, undefined, 'not a close friend → the status is hidden');
      assert.equal((await api().post(`/api/v1/statuses/${st.body.id}/view`).set(auth(other))).status, 404);
      assert.equal((await api().post(`/api/v1/statuses/${st.body.id}/view`).set(auth(friend))).status, 204);
    } finally {
      so.disconnect();
    }

    // a normal status: any contact can be mentioned
    const open = await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'Hi all', mentions: [other.id] });
    assert.equal(open.status, 201, JSON.stringify(open.body));
    const forOther = (await api().get('/api/v1/statuses').set(auth(other))).body.updates.find((u: any) => u.user.id === owner.id);
    assert.equal(forOther.statuses.length, 1);
    assert.equal(forOther.statuses[0].mentionedMe, true);
  });

  test('text statuses keep their typeface; unknown fonts are refused', async () => {
    const { a: owner, b: friend } = await pair(s);
    const st = await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'Typewriter day', background: '#334155', font: 'mono' });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    assert.equal(st.body.font, 'mono');
    const feed = await api().get('/api/v1/statuses').set(auth(friend));
    const entry = feed.body.updates.find((u: any) => u.user.id === owner.id);
    assert.equal(entry.statuses[0].font, 'mono', 'contacts see the same typeface');
    const plain = await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'No font', background: '#334155' });
    assert.equal(plain.body.font, null, 'no font → the app default');
    const bad = await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'x', background: '#334155', font: 'comic-sans; drop' });
    assert.equal(bad.status, 400);
  });

  test('contacts see statuses; views, likes/reactions notify the owner and land in chat', async () => {
    const { a: owner, b: friend, chatId } = await pair(s);
    const stranger = await signup(s);
    const st = await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'Sunset run 🌅', background: '#8B1E3F' });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    const feed = await api().get('/api/v1/statuses').set(auth(friend));
    const entry = feed.body.updates.find((u: any) => u.user.id === owner.id);
    assert.ok(entry);
    assert.equal(entry.statuses[0].viewed, false);
    assert.equal((await api().get('/api/v1/statuses').set(auth(stranger))).body.updates.length, 0, 'non-contacts see nothing');
    assert.equal((await api().post(`/api/v1/statuses/${st.body.id}/view`).set(auth(stranger))).status, 404);

    const so = await connect(s, owner);
    try {
      const viewed = waitFor(so, 'status:viewed');
      assert.equal((await api().post(`/api/v1/statuses/${st.body.id}/view`).set(auth(friend))).status, 204);
      await viewed;
      const reaction = waitFor(so, 'status:reaction');
      const chatMsg = waitFor(so, 'message:new', (m) => m.statusReply?.statusId === st.body.id);
      const r = await api().put(`/api/v1/statuses/${st.body.id}/reaction`).set(auth(friend)).send({ emoji: '❤️' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal((await reaction).emoji, '❤️');
      const m = await chatMsg;
      assert.equal(m.chatId, chatId);
      assert.equal(m.text, '❤️');
      assert.equal(m.statusReply.preview, 'Sunset run 🌅');

      const viewers = await api().get(`/api/v1/statuses/${st.body.id}/viewers`).set(auth(owner));
      assert.equal(viewers.body.viewers[0].user.id, friend.id);
      assert.equal(viewers.body.viewers[0].reaction, '❤️');
      assert.equal((await api().get(`/api/v1/statuses/${st.body.id}/viewers`).set(auth(friend))).status, 403);
      const mine = (await api().get('/api/v1/statuses').set(auth(owner))).body.mine[0];
      assert.equal(mine.viewCount, 1);
      assert.equal(mine.reactionCount, 1);
      assert.equal((await api().put(`/api/v1/statuses/${st.body.id}/reaction`).set(auth(owner)).send({ emoji: '🔥' })).status, 400);
    } finally {
      so.close();
    }
  });

  test('audience "except", mute, and 24 h expiry', async () => {
    const { a: owner, b: hidden } = await pair(s);
    const friend = await signup(s);
    assert.equal((await api().post('/api/v1/chats/direct').set(auth(owner)).send({ userId: friend.id })).status, 200);
    // each status keeps the audience it was posted to (a later privacy change doesn't affect it)
    assert.equal((await api().put('/api/v1/statuses/audience').set(auth(owner)).send({ audience: 'except', userIds: [hidden.id] })).status, 200);
    const st = (await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'not for you' })).body;
    assert.equal((await api().get('/api/v1/statuses').set(auth(hidden))).body.updates.length, 0);
    // both lists are kept: switching to "only share with…" and back doesn't lose the hidden list
    const both = await api().put('/api/v1/statuses/audience').set(auth(owner)).send({ audience: 'only', only: [friend.id] });
    assert.deepEqual([both.body.audience, both.body.except, both.body.only], ['only', [hidden.id], [friend.id]]);
    assert.equal((await api().get('/api/v1/statuses').set(auth(hidden))).body.updates.length, 0, 'not on the only-list');
    assert.equal((await api().get('/api/v1/statuses').set(auth(friend))).body.updates.length, 1, 'on the only-list');
    const got = await api().get('/api/v1/statuses/audience').set(auth(owner));
    assert.deepEqual([got.body.audience, got.body.except, got.body.only], ['only', [hidden.id], [friend.id]]);
    await api().put('/api/v1/statuses/audience').set(auth(owner)).send({ audience: 'contacts' });
    assert.deepEqual((await api().get('/api/v1/statuses/audience').set(auth(owner))).body.except, [hidden.id], 'kept under My contacts');
    assert.equal((await api().get('/api/v1/statuses').set(auth(hidden))).body.updates.length, 0, 'the one posted while hidden stays hidden');
    const st2 = (await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'for all my contacts' })).body;
    assert.equal((await api().put(`/api/v1/statuses/mutes/${owner.id}`).set(auth(hidden))).body.muted, true);
    assert.equal((await api().get('/api/v1/statuses').set(auth(hidden))).body.updates[0].muted, true);
    const { sql } = await import('drizzle-orm');
    await s.ctx.db.execute(sql`update statuses set expires_at = now() - interval '1 minute' where id in (${st.id}, ${st2.id})`);
    assert.equal((await api().get('/api/v1/statuses').set(auth(hidden))).body.updates.length, 0, 'expired statuses vanish');
  });
});

describe('calls', T, () => {
  test('network switch mid-call: a dropped socket gets a grace period; back in time → call goes on', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    let sb = await connect(s, b);
    try {
      const incoming = waitFor(sb, 'call:incoming');
      const { callId } = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!;
      await incoming;
      const accepted = waitFor(sa, 'call:accepted');
      assert.ok((await emitAck(sb, 'call:accept', { callId })).ok);
      await accepted;

      const dropping = waitFor(sa, 'call:peer-reconnecting', (p) => p.callId === callId);
      sb.close(); // Wi-Fi → mobile data
      assert.equal((await dropping).from, b.id);
      const notEnded = expectNo(sa, 'call:ended', (p) => p.callId === callId, 600);
      const back = waitFor(sa, 'call:peer-reconnected', (p) => p.callId === callId);
      sb = await connect(s, b);
      await back;
      await notEnded;
      // the ICE-restart offer reaches the reconnected phone
      const offer = waitFor(sb, 'call:offer');
      assert.ok((await emitAck(sa, 'call:offer', { callId, sdp: { type: 'offer', sdp: 'v=0 ice-restart' } })).ok);
      assert.equal((await offer).sdp.sdp, 'v=0 ice-restart');
      const ended = waitFor(sb, 'call:ended', (p) => p.callId === callId);
      await emitAck(sa, 'call:end', { callId });
      await ended;
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('network switch mid-call: not back within the grace period → ended as connection lost', async () => {
    const s2 = await startTestServer({ CALL_RECONNECT_GRACE_SECONDS: '1' });
    try {
      const { a, b } = await pair(s2);
      const sa = await connect(s2, a);
      const sb = await connect(s2, b);
      try {
        const incoming = waitFor(sb, 'call:incoming');
        const { callId } = (await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' })).data!;
        await incoming;
        const accepted = waitFor(sa, 'call:accepted');
        assert.ok((await emitAck(sb, 'call:accept', { callId })).ok);
        await accepted;
        const ended = waitFor(sa, 'call:ended', (p) => p.callId === callId, 5000);
        sb.close();
        assert.equal((await ended).reason, 'connection_lost');
      } finally {
        sa.close();
        sb.close();
      }
    } finally {
      await s2.close();
    }
  });

  test('invite → ringing → accept → WebRTC relay → end; logged with duration', async () => {
    const { a, b } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      const incoming = waitFor(sb, 'call:incoming');
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'video' });
      assert.ok(inv.ok, JSON.stringify(inv.error));
      const { callId } = inv.data!;
      const inc = await incoming;
      assert.equal(inc.from.id, a.id);
      assert.equal(inc.media, 'video');

      const ringing = waitFor(sa, 'call:ringing');
      await emitAck(sb, 'call:ringing', { callId });
      await ringing;
      const accepted = waitFor(sa, 'call:accepted');
      assert.ok((await emitAck(sb, 'call:accept', { callId })).ok);
      await accepted;

      const offer = waitFor(sb, 'call:offer');
      await emitAck(sa, 'call:offer', { callId, sdp: { type: 'offer', sdp: 'v=0 fake-offer' } });
      assert.equal((await offer).sdp.sdp, 'v=0 fake-offer');
      const answer = waitFor(sa, 'call:answer');
      await emitAck(sb, 'call:answer', { callId, sdp: { type: 'answer', sdp: 'v=0 fake-answer' } });
      await answer;
      const ice = waitFor(sb, 'call:ice-candidate');
      await emitAck(sa, 'call:ice-candidate', { callId, candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
      assert.equal((await ice).from, a.id);

      // a third person can't inject signalling
      const eve = await signup(s);
      const se = await connect(s, eve);
      const bad = await emitAck(se, 'call:offer', { callId, sdp: { type: 'offer', sdp: 'evil' } });
      assert.equal(bad.ok, false);
      se.close();

      await sleep(1100);
      const ended = waitFor(sb, 'call:ended');
      await emitAck(sa, 'call:end', { callId });
      assert.ok((await ended).durationSec >= 1);
      const log = await api().get('/api/v1/calls').set(auth(b));
      const entry = log.body.calls.find((c: any) => c.id === callId);
      assert.equal(entry.direction, 'incoming');
      assert.equal(entry.state, 'ended');
      assert.equal(entry.missed, false);
      assert.ok(entry.durationSec >= 1);
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('busy, decline, and missed after the ring timeout (with push when offline)', async () => {
    const { a, b } = await pair(s);
    const c = await signup(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    const sc = await connect(s, c);
    try {
      // decline
      const inv = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      const declined = waitFor(sa, 'call:declined');
      await emitAck(sb, 'call:decline', { callId: inv.data!.callId });
      await declined;

      // busy: a calls b, then c calls b
      const inv2 = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      const busy = await emitAck(sc, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.equal(busy.ok, false);
      assert.equal(busy.error!.code, 'busy');
      const own = await emitAck(sa, 'call:invite', { toUserId: c.id, media: 'voice' });
      assert.equal(own.error!.code, 'already_in_call');
      // glare: b calls a back while a's call is still ringing on b's phone → told to answer it instead
      const glare = await emitAck(sb, 'call:invite', { toUserId: a.id, media: 'voice' });
      assert.equal(glare.error!.code, 'incoming_call');
      await emitAck(sa, 'call:end', { callId: inv2.data!.callId });

      // missed: b goes offline, nobody answers within the ring timeout (5 s here)
      sb.close();
      await sleep(150);
      const pushesBefore = s.push.sent.length;
      const inv3 = await emitAck<{ callId: string }>(sa, 'call:invite', { toUserId: b.id, media: 'video' });
      const endedForCaller = await waitFor(sa, 'call:ended', (p) => p.callId === inv3.data!.callId, 8000);
      assert.equal(endedForCaller.reason, 'no_answer');
      await sleep(100);
      const log = (await api().get('/api/v1/calls').set(auth(b))).body.calls.find((x: any) => x.id === inv3.data!.callId);
      assert.equal(log.state, 'missed');
      assert.equal(log.missed, true);
      assert.ok(s.push.sent.slice(pushesBefore).some((p) => p.userId === b.id && /call/i.test(p.payload.body)));
    } finally {
      sa.close();
      sc.close();
    }
  });

  test('blocked users cannot call; group calls are gone; media falls back to local dev storage', async () => {
    const { a, b } = await pair(s);
    await api().put(`/api/v1/users/${a.id}/block`).set(auth(b));
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      const none = expectNo(sb, 'call:incoming');
      const r = await emitAck(sa, 'call:invite', { toUserId: b.id, media: 'voice' });
      assert.equal(r.error!.code, 'user_unavailable');
      await none;
    } finally {
      sa.close();
      sb.close();
    }
    const g = (await api().post('/api/v1/groups').set(auth(a)).send({ title: 'G', memberIds: [(await signup(s)).id] })).body.chat.id;
    assert.equal((await api().post('/api/v1/calls/group').set(auth(a)).send({ chatId: g })).status, 404, 'no LiveKit group calls');
    const up = await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'message', mimeType: 'image/jpeg', size: 1000 });
    assert.equal(up.status, 200); // no Cloudinary keys → local dev storage
    assert.equal(up.body.provider, 'local');
  });
});

describe('integrations (configured)', T, () => {
  test('Cloudinary signed upload; group calls are not offered', async () => {
    const cfg = await startTestServer({
      STORAGE_PROVIDER: 'cloudinary', CLOUDINARY_CLOUD_NAME: 'pingup-test', CLOUDINARY_API_KEY: '123456789', CLOUDINARY_API_SECRET: 'cloudinary-test-secret',
    });
    try {
      const a = await signup(cfg);
      const b = await signup(cfg);
      const g = (await cfg.api.post('/api/v1/groups').set(auth(a)).send({ title: 'Call', memberIds: [b.id] })).body.chat.id;
      assert.equal((await cfg.api.post('/api/v1/calls/group').set(auth(a)).send({ chatId: g, media: 'video' })).status, 404);

      const up = await cfg.api.post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'message', mimeType: 'image/jpeg', size: 204800 });
      assert.equal(up.status, 200, JSON.stringify(up.body));
      assert.equal(up.body.provider, 'cloudinary');
      assert.equal(up.body.method, 'POST');
      assert.equal(up.body.uploadUrl, 'https://api.cloudinary.com/v1_1/pingup-test/image/upload');
      const { createHash } = await import('node:crypto');
      const f = up.body.fields as Record<string, string>;
      assert.equal(f.api_key, '123456789');
      assert.match(f.public_id, /^message\//);
      assert.equal(f.signature, createHash('sha1').update(`filename_override=upload.jpg&public_id=${f.public_id}&timestamp=${f.timestamp}cloudinary-test-secret`).digest('hex'));
      assert.equal(up.body.publicUrl, `https://res.cloudinary.com/pingup-test/image/upload/${f.public_id}.jpg`);
      assert.equal((await cfg.api.post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'message', mimeType: 'application/x-msdownload', size: 10 })).body.error.code, 'unsupported_type');
      assert.equal((await cfg.api.post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'avatar', mimeType: 'image/png', size: 50 * 1024 * 1024 })).body.error.code, 'file_too_large');

      // media messages must point at our bucket
      const chat = (await cfg.api.post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id })).body.id;
      const okMedia = await cfg.api.post(`/api/v1/chats/${chat}/messages`).set(auth(a)).send({
        clientMessageId: cid(), kind: 'image', text: 'look', media: { url: up.body.publicUrl, mimeType: 'image/jpeg', size: 204800, width: 800, height: 600 },
      });
      assert.equal(okMedia.status, 201, JSON.stringify(okMedia.body));
      const evil = await cfg.api.post(`/api/v1/chats/${chat}/messages`).set(auth(a)).send({
        clientMessageId: cid(), kind: 'image', media: { url: 'https://evil.example.net/x.jpg', mimeType: 'image/jpeg', size: 10 },
      });
      assert.equal(evil.body.error.code, 'invalid_media_url');
    } finally {
      await cfg.close();
    }
  });
});
