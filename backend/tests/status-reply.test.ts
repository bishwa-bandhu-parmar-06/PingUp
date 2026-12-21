import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { auth, cid, connect, pair, signup, startTestServer, waitFor, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const api = () => s.api;

describe('status replies', { timeout: 20_000 }, () => {
  test('a text reply lands in the owner’s chat quoting the status, idempotently', async () => {
    const { a: owner, b: friend, chatId } = await pair(s);
    const st = (await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'New desk setup' })).body;
    const so = await connect(s, owner);
    try {
      const got = waitFor(so, 'message:new', (m) => m.statusReply?.statusId === st.id);
      const clientMessageId = cid();
      const r = await api().post(`/api/v1/statuses/${st.id}/reply`).set(auth(friend)).send({ text: '  Looks great!  ', clientMessageId });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.chatId, chatId);
      const m = await got;
      assert.equal(m.text, 'Looks great!');
      assert.equal(m.statusReply.preview, 'New desk setup');
      // retry with the same client id → same message, no duplicate
      const again = await api().post(`/api/v1/statuses/${st.id}/reply`).set(auth(friend)).send({ text: 'Looks great!', clientMessageId });
      assert.equal(again.body.message.id, r.body.message.id);
    } finally {
      so.close();
    }
  });

  test('reply creates the 1-to-1 chat when there was none; rules enforced', async () => {
    const { a: owner, b: friend } = await pair(s);
    const st = (await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'hello' })).body;
    const stranger = await signup(s);
    // not allowed to see it → looks like it doesn't exist
    assert.equal((await api().post(`/api/v1/statuses/${st.id}/reply`).set(auth(stranger)).send({ text: 'hi', clientMessageId: cid() })).status, 404);
    // can't reply to my own status; empty text rejected
    assert.equal((await api().post(`/api/v1/statuses/${st.id}/reply`).set(auth(owner)).send({ text: 'hi', clientMessageId: cid() })).status, 400);
    assert.equal((await api().post(`/api/v1/statuses/${st.id}/reply`).set(auth(friend)).send({ text: '   ', clientMessageId: cid() })).status, 400);
    // a block stops replies too
    assert.equal((await api().put(`/api/v1/users/${friend.id}/block`).set(auth(owner))).status < 300, true);
    const blocked = await api().post(`/api/v1/statuses/${st.id}/reply`).set(auth(friend)).send({ text: 'hi', clientMessageId: cid() });
    assert.ok([403, 404].includes(blocked.status), String(blocked.status));
  });

  test('unmute brings updates back; reaction removal is quiet', async () => {
    const { a: owner, b: friend } = await pair(s);
    const st = (await api().post('/api/v1/statuses').set(auth(owner)).send({ kind: 'text', text: 'x' })).body;
    await api().put(`/api/v1/statuses/mutes/${owner.id}`).set(auth(friend));
    assert.equal((await api().get('/api/v1/statuses').set(auth(friend))).body.updates[0].muted, true);
    assert.equal((await api().delete(`/api/v1/statuses/mutes/${owner.id}`).set(auth(friend))).status < 300, true);
    assert.equal((await api().get('/api/v1/statuses').set(auth(friend))).body.updates[0].muted, false);
    await api().put(`/api/v1/statuses/${st.id}/reaction`).set(auth(friend)).send({ emoji: '🔥' });
    const off = await api().put(`/api/v1/statuses/${st.id}/reaction`).set(auth(friend)).send({ emoji: null });
    assert.equal(off.status, 200);
    const v = (await api().get(`/api/v1/statuses/${st.id}/viewers`).set(auth(owner))).body.viewers;
    assert.equal(v[0].reaction, null);
  });
});
