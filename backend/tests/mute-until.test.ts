/// <reference types="node" />
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { auth, signup, startTestServer, type TestServer } from './helpers.js';

let s: TestServer;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });
const T = { timeout: 30_000 };

describe('chat mute with a duration', T, () => {
  test('8 hours / 1 week / always / a queued mute with the time left; unmute clears it', async () => {
    const me = await signup(s);
    const other = await signup(s);
    const chatId = (await s.api.post('/api/v1/chats/direct').set(auth(me)).send({ userId: other.id })).body.id;
    const act = (body: object) => s.api.post('/api/v1/chats/actions').set(auth(me)).send({ chatIds: [chatId], ...body });
    const near = (iso: string, seconds: number) => Math.abs(Date.parse(iso) - (Date.now() + seconds * 1000)) < 60_000;

    const eight = (await act({ action: 'mute', muteSeconds: 28_800 })).body.chats[0];
    assert.equal(eight.muted, true);
    assert.ok(near(eight.mutedUntil, 28_800), 'ends in 8 hours');

    const week = (await act({ action: 'mute', muteSeconds: 604_800 })).body.chats[0];
    assert.ok(near(week.mutedUntil, 604_800), 'ends in a week');

    // a mute chosen offline goes out later with the time it has left
    const left = (await act({ action: 'mute', muteSeconds: 3_600 })).body.chats[0];
    assert.ok(near(left.mutedUntil, 3_600));

    const always = (await act({ action: 'mute' })).body.chats[0];
    assert.equal(always.muted, true);
    assert.ok(Date.parse(always.mutedUntil) > Date.UTC(9000, 0, 1), 'always = far future');

    const list = (await s.api.get('/api/v1/chats').set(auth(me))).body.chats.find((c: { id: string }) => c.id === chatId);
    assert.equal(list.muted, true);

    const un = (await act({ action: 'unmute' })).body.chats[0];
    assert.equal(un.muted, false);
    assert.equal(un.mutedUntil, null);

    for (const bad of [0, 59, 604_801, 1.5, '28800']) assert.equal((await act({ action: 'mute', muteSeconds: bad })).status, 400, `rejects ${bad}`);
  });
});
