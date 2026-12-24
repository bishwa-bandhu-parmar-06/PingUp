/// <reference types="node" />
/** End to end: the app's real live-sync layer (src/store/live.ts + reducer + API client + socket manager) for two
 *  users against a real PingUp backend (in-memory Postgres), in one process. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Message } from '@/data/types';
import { createApiClient, type AuthPayload, type StoredSession } from '@/services/api/client';
import { createSocketManager } from '@/services/socket/manager';
import { createLiveSync, type LiveSync } from '@/store/live';
import { initialState, reducer, type AppState } from '@/store/reducer';

const BACKEND = path.resolve(__dirname, '../../../backend');
const helpersPath = path.join(BACKEND, 'tests/helpers.ts');
const HAS_BACKEND = existsSync(helpersPath) && existsSync(path.join(BACKEND, 'node_modules'));

interface Helpers {
  startTestServer: () => Promise<{ url: string; close: () => Promise<void> }>;
  signup: (s: unknown, over?: { name?: string }) => Promise<{ id: string; name: string; username: string; email: string; mobile: string; accessToken: string; refreshToken: string; deviceId: string }>;
}

/** One phone: its own store, API client (memory "secure store"), socket and live sync. */
function phone(url: string) {
  let state: AppState = initialState({ live: true });
  let stored: StoredSession | null = null;
  const toasts: string[] = [];
  const api = createApiClient({
    baseUrl: url,
    storage: { get: async () => stored, set: async (s) => { stored = s; }, clear: async () => { stored = null; } },
  });
  const sockets = createSocketManager(url, api);
  const live: LiveSync = createLiveSync({
    api, sockets,
    dispatch: (a) => { state = reducer(state, a); },
    getState: () => state,
    toast: (t) => toasts.push(t),
  });
  const unbind = live.bind();
  return {
    api, sockets, live, toasts,
    get state() { return state; },
    dispatch: (a: Parameters<typeof reducer>[1]) => { state = reducer(state, a); },
    /** what AppStore.sendMessage does in live mode */
    send(chatId: string, text: string) {
      const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
      const m: Message = { id, clientId: id, chatId, senderId: 'me', kind: 'text', text, createdAt: Date.now(), status: 'pending', local: true };
      state = reducer(state, { type: 'ADD_MESSAGE', message: m });
      live.send(m);
      return id;
    },
    msgs: (chatId: string) => state.messages[chatId] ?? [],
    shutdown() { unbind(); sockets.close(); },
  };
}

async function until<T>(what: string, fn: () => T | undefined | null | false, timeoutMs = 8000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('live sync against the real backend', { skip: !HAS_BACKEND && 'backend not installed next to frontend', timeout: 90_000 }, () => {
  let server: Awaited<ReturnType<Helpers['startTestServer']>>;
  let h: Helpers;
  let alice: ReturnType<typeof phone>;
  let bob: ReturnType<typeof phone>;
  let aliceId = '';
  let bobId = '';
  let chatId = '';

  before(async () => {
    h = (await import(pathToFileURL(helpersPath).href)) as Helpers;
    server = await h.startTestServer();
    const [a, b] = [await h.signup(server, { name: 'Alice Test' }), await h.signup(server, { name: 'Bob Test' })];
    aliceId = a.id;
    bobId = b.id;
    alice = phone(server.url);
    bob = phone(server.url);
    const payload = (u: typeof a): AuthPayload => ({ accessToken: u.accessToken, refreshToken: u.refreshToken, deviceId: u.deviceId, expiresIn: 1800, user: { id: u.id, name: u.name, username: u.username } } as unknown as AuthPayload);
    await alice.api.adopt(payload(a));
    await bob.api.adopt(payload(b));
    alice.sockets.connect();
    bob.sockets.connect();
    await until('both online', () => alice.state.online && bob.state.online);
  });

  after(async () => {
    alice?.shutdown();
    bob?.shutdown();
    await server?.close();
  });

  it('boots: profile from /users/me, empty chat list', async () => {
    await until('alice profile', () => alice.state.profile.name === 'Alice Test');
    assert.deepEqual(alice.state.chats, []);
  });

  it('opens a direct chat and sends: pending → sent → delivered, recipient gets chat + message + unread', async () => {
    chatId = (await alice.live.openDirect(bobId))!;
    assert.ok(chatId);
    assert.equal(alice.state.chats[0].avatarId, bobId);
    const clientId = alice.send(chatId, 'hey bob 👋');
    assert.equal(alice.msgs(chatId)[0].status, 'pending');
    await until('alice sees sent/delivered', () => alice.msgs(chatId).find((m) => m.clientId === clientId && m.server));
    const got = await until('bob gets message', () => bob.msgs(chatId).find((m) => m.text === 'hey bob 👋'));
    assert.equal(got.senderId, aliceId);
    const bobChat = await until('bob gets the chat row', () => bob.state.chats.find((c) => c.id === chatId));
    assert.equal(bobChat.avatarId, aliceId);
    assert.ok(bobChat.unread >= 1);
    await until('delivered tick', () => alice.msgs(chatId)[0].status === 'delivered');
    assert.equal(alice.msgs(chatId).length, 1, 'optimistic bubble replaced, no duplicate');
  });

  it('read receipts: bob opens the chat → alice sees read', async () => {
    bob.live.markRead(chatId);
    bob.dispatch({ type: 'MARK_READ', chatId });
    await until('read tick', () => alice.msgs(chatId)[0].status === 'read');
  });

  it('typing indicator reaches the other side', async () => {
    // a stranger's chat is a message request: no typing either way until Bob accepts it
    assert.equal(bob.state.chats.find((c) => c.id === chatId)?.accepted, false);
    assert.equal(await bob.live.acceptChat(chatId), true);
    bob.live.typing(chatId);
    await until('alice sees bob typing', () => alice.state.chats.find((c) => c.id === chatId)?.typingUserId === bobId);
  });

  it('reactions, edits and delete-for-everyone sync both ways', async () => {
    const mid = alice.msgs(chatId)[0].id;
    bob.dispatch({ type: 'REACTION_EVENT', chatId, id: mid, userId: 'me', emoji: '❤️' });
    await bob.live.react(chatId, mid, '❤️', undefined);
    await until('alice sees ❤️', () => alice.msgs(chatId)[0].reactions?.some((r) => r.emoji === '❤️' && r.count === 1 && !r.mine));
    assert.equal(bob.msgs(chatId)[0].reactions?.[0].count, 1, 'optimistic + echo count once');

    await alice.live.edit(chatId, mid, 'hey bob (edited)');
    await until('bob sees edit', () => bob.msgs(chatId)[0].text === 'hey bob (edited)' && bob.msgs(chatId)[0].edited);

    await alice.live.deleteMessage(chatId, alice.msgs(chatId)[0], true);
    await until('bob sees deleted', () => bob.msgs(chatId)[0].deleted);
  });

  it('offline outbox: messages sent while disconnected go out once on reconnect', async () => {
    alice.live.disconnect();
    await until('alice offline', () => !alice.state.online);
    const c1 = alice.send(chatId, 'queued 1');
    const c2 = alice.send(chatId, 'queued 2');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(alice.msgs(chatId).filter((m) => m.status === 'pending').length, 2);
    alice.live.reconnect();
    await until('both acked', () => [c1, c2].every((c) => alice.msgs(chatId).some((m) => m.clientId === c && m.server)));
    await until('bob got both', () => bob.msgs(chatId).filter((m) => m.text?.startsWith('queued')).length === 2);
    // a forced resend of an acked message is idempotent on clientMessageId
    alice.live.flushOutbox();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(bob.msgs(chatId).filter((m) => m.text === 'queued 1').length, 1);
    assert.equal(alice.msgs(chatId).filter((m) => m.text === 'queued 1').length, 1);
  });

  it('catches up on messages that arrived while offline (/sync)', async () => {
    bob.live.disconnect();
    await until('bob offline', () => !bob.state.online);
    alice.send(chatId, 'while you were away');
    await until('alice acked', () => alice.msgs(chatId).some((m) => m.text === 'while you were away' && m.server));
    bob.live.reconnect();
    await until('bob caught up', () => bob.msgs(chatId).some((m) => m.text === 'while you were away'));
  });

  it('chat list actions persist on the server (pin, archive, mute) and survive a reload', async () => {
    await alice.live.chatAction([chatId], 'pin');
    await alice.live.chatAction([chatId], 'mute');
    assert.equal(alice.state.chats[0].pinned, true);
    await alice.live.chatAction([chatId], 'archive');
    const c = alice.state.chats.find((x) => x.id === chatId)!;
    assert.equal(c.archived, true);
    assert.equal(c.pinned, false, 'archiving unpins');
    assert.equal(c.muted, true);
    // bob's copy of the chat is untouched (flags are per member)
    assert.equal(bob.state.chats.find((x) => x.id === chatId)?.archived, false);
    await alice.live.chatAction([chatId], 'unarchive');
  });

  it('groups: create → members get the chat and messages with sender names', async () => {
    const gid = (await alice.live.createGroup('E2E Group', 'testing', [bobId]))!;
    assert.ok(gid);
    await until('bob gets the group', () => bob.state.chats.find((c) => c.id === gid));
    alice.send(gid, 'hello group');
    const m = await until('bob gets group message', () => bob.msgs(gid).find((x) => x.text === 'hello group'));
    assert.equal(m.senderId, aliceId);
    await until('bob knows the members', () => bob.state.chats.find((c) => c.id === gid)?.memberIds.includes(aliceId));
  });

  it('logout resets the store', async () => {
    bob.sockets.close();
    assert.equal(bob.state.chats.length, 0);
    assert.equal(bob.state.live, true);
  });

  it('calls a phone whose app is closed, on a connection that died unnoticed; End while reconnecting cancels it', async () => {
    const [ua, ub] = [await h.signup(server, { name: 'Dead Line' }), await h.signup(server, { name: 'Closed App' })];
    const a = phone(server.url);
    try {
      await a.api.adopt({ user: { id: ua.id, name: ua.name, username: ua.username }, accessToken: ua.accessToken, refreshToken: ua.refreshToken, deviceId: ua.deviceId } as never);
      a.sockets.connect();
      await until('online', () => a.state.online);
      // the request meets a connection that breaks on it
      const breakNext = () => {
        const s = a.sockets.get()!;
        const real = s.timeout.bind(s);
        s.timeout = ((ms: number) => { s.timeout = real; s.io.engine.close(); void ms; return { emitWithAck: () => Promise.reject(new Error('socket has been disconnected')) }; }) as never;
      };
      breakNext();
      assert.equal(await a.live.startCall(ub.id, 'voice'), true);
      assert.equal(a.state.activeCall?.phase, 'calling');
      assert.deepEqual(a.toasts, []);
      await a.live.endCall();
      const calls = async () => (await a.api.request<{ calls?: unknown[]; items?: unknown[] }>('/calls'));
      const before = JSON.stringify(await calls()).match(/"state":/g)?.length ?? 0;
      assert.equal(before, 1);
      breakNext();
      const placing = a.live.startCall(ub.id, 'voice');
      await new Promise((r) => setTimeout(r, 50));
      await a.live.endCall();
      assert.equal(await placing, false);
      assert.equal(a.state.activeCall, null);
      assert.deepEqual(a.toasts, []);
      await until('online again', () => a.state.online);
      assert.equal(JSON.stringify(await calls()).match(/"state":/g)?.length, 1); // the cancelled one never rang
    } finally {
      a.shutdown();
    }
  });
});
