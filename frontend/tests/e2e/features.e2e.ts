/// <reference types="node" />
/**
 * End to end, part 2: photos & voice notes (upload → send → receive), history pagination,
 * delete-before-send tombstones, statuses (post / view / like → chat reply / mute / viewers) and
 * calls (invite → ringing → accept → WebRTC relay → end, decline, missed after the ring timeout,
 * history, group calls not available yet) — the app's real live-sync layer against a real backend.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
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

type User = { id: string; name: string; username: string; email: string; mobile: string; accessToken: string; refreshToken: string; deviceId: string };
interface Helpers {
  startTestServer: (env?: Record<string, string>) => Promise<{ url: string; close: () => Promise<void> }>;
  signup: (s: unknown, over?: { name?: string }) => Promise<User>;
  send: (s: unknown, u: User, chatId: string, text: string) => Promise<{ status: number }>;
}

/** "Files on the phone" for the picker / recorder: uri → bytes. */
const files = new Map<string, { bytes: Uint8Array; type: string }>();
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 300 }, (_, i) => i % 256)]);
const M4A = Uint8Array.from(Array.from({ length: 2048 }, (_, i) => (i * 7) % 256));
files.set('file:///photo.png', { bytes: PNG, type: 'image/png' });
files.set('file:///voice.m4a', { bytes: M4A, type: 'audio/mp4' });

function phone(url: string) {
  let state: AppState = initialState({ live: true });
  let stored: StoredSession | null = null;
  const toasts: string[] = [];
  const banners: { title: string; body: string }[] = [];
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
    notify: (b) => banners.push(b),
    readFile: async (uri) => {
      const f = files.get(uri);
      if (!f) throw new Error(`no such file ${uri}`);
      return new Blob([f.bytes as Uint8Array<ArrayBuffer>], { type: f.type });
    },
  });
  const unbind = live.bind();
  const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
  return {
    api, sockets, live, toasts, banners,
    get state() { return state; },
    dispatch: (a: Parameters<typeof reducer>[1]) => { state = reducer(state, a); },
    send(chatId: string, text: string) {
      const id = newId();
      const m: Message = { id, clientId: id, chatId, senderId: 'me', kind: 'text', text, createdAt: Date.now(), status: 'pending', local: true };
      state = reducer(state, { type: 'ADD_MESSAGE', message: m });
      live.send(m);
      return m;
    },
    /** what AppStore.sendMedia does in live mode */
    sendMedia(chatId: string, kind: 'image' | 'voice', uri: string, extra: Partial<NonNullable<Message['media']>> = {}) {
      const id = newId();
      const f = files.get(uri)!;
      const m: Message = {
        id, clientId: id, chatId, senderId: 'me', kind, createdAt: Date.now(), status: 'pending', local: true,
        caption: kind === 'image' ? 'Look at this' : undefined,
        durationSec: kind === 'voice' ? 3 : undefined,
        media: { localUri: uri, mimeType: f.type, ...extra },
      };
      state = reducer(state, { type: 'ADD_MESSAGE', message: m });
      live.send(m);
      return m;
    },
    /** what AppStore.deleteMessage does for a message the server hasn't confirmed */
    deleteUnsent(chatId: string, m: Message) {
      state = reducer(state, { type: 'DELETE', chatId, id: m.id, forEveryone: false });
      void live.deleteMessage(chatId, m, false);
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('live features against the real backend', { skip: !HAS_BACKEND && 'backend not installed next to frontend', timeout: 120_000 }, () => {
  let server: Awaited<ReturnType<Helpers['startTestServer']>>;
  let h: Helpers;
  let alice: ReturnType<typeof phone>;
  let bob: ReturnType<typeof phone>;
  let a: User;
  let b: User;
  let chatId = '';
  const mediaDir = mkdtempSync(path.join(os.tmpdir(), 'pingup-e2e-media-'));

  before(async () => {
    h = (await import(pathToFileURL(helpersPath).href)) as Helpers;
    // no R2 / Cloudinary keys → local dev storage; short ring timeout for the missed-call test
    server = await h.startTestServer({ MEDIA_DIR: mediaDir, CALL_RING_TIMEOUT_SECONDS: '5' });
    [a, b] = [await h.signup(server, { name: 'Alice Media' }), await h.signup(server, { name: 'Bob Media' })];
    alice = phone(server.url);
    bob = phone(server.url);
    const payload = (u: User) => ({ accessToken: u.accessToken, refreshToken: u.refreshToken, deviceId: u.deviceId, expiresIn: 1800, user: { id: u.id, name: u.name, username: u.username } } as unknown as AuthPayload);
    await alice.api.adopt(payload(a));
    await bob.api.adopt(payload(b));
    alice.sockets.connect();
    bob.sockets.connect();
    await until('both online', () => alice.state.online && bob.state.online);
    chatId = (await alice.live.openDirect(b.id))!;
    assert.ok(chatId);
  });

  after(async () => {
    alice?.shutdown();
    bob?.shutdown();
    await server?.close();
    rmSync(mediaDir, { recursive: true, force: true });
  });

  /* ---------------------------------- media ---------------------------------- */
  it('photo: uploads (local dev storage), sends, and the other phone can download the same bytes', async () => {
    const m = alice.sendMedia(chatId, 'image', 'file:///photo.png', { width: 400, height: 300 });
    const mine = await until('photo confirmed', () => alice.msgs(chatId).find((x) => x.clientId === m.clientId && x.server));
    assert.match(mine.media?.url ?? '', /\/media\/message\//);
    assert.equal(mine.media?.localUri, 'file:///photo.png', 'keeps the on-phone file for an instant bubble');
    const got = await until('bob gets the photo', () => bob.msgs(chatId).find((x) => x.kind === 'image'));
    assert.equal(got.caption, 'Look at this');
    assert.equal(got.media?.width, 400);
    const res = await fetch(got.media!.url!);
    assert.equal(res.status, 200);
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PNG);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });

  it('voice note: audio/mp4 upload with duration reaches the other phone', async () => {
    alice.sendMedia(chatId, 'voice', 'file:///voice.m4a', { durationSec: 3.2 });
    const got = await until('bob gets the voice note', () => bob.msgs(chatId).find((x) => x.kind === 'voice'));
    assert.equal(got.media?.mimeType, 'audio/mp4');
    assert.equal(got.durationSec, 3);
    assert.deepEqual(new Uint8Array(await (await fetch(got.media!.url!)).arrayBuffer()), M4A);
  });

  it('a file the server refuses (wrong type) is dropped with a reason, not retried forever', async () => {
    files.set('file:///evil.svg', { bytes: Uint8Array.from([60, 115, 118, 103]), type: 'image/svg+xml' });
    const m = alice.sendMedia(chatId, 'image', 'file:///evil.svg');
    await until('dropped', () => !alice.msgs(chatId).some((x) => x.id === m.id));
    assert.ok(alice.toasts.length > 0);
  });

  /* -------------------------------- pagination -------------------------------- */
  it('history: loads the newest 100, then older pages on scroll-up — no gaps, no repeats', async () => {
    const { chatId: cid2 } = await (async () => {
      const c = await bob.live.openDirect(a.id);
      return { chatId: c! };
    })();
    assert.equal(cid2, chatId);
    for (let i = 0; i < 230; i++) {
      const r = await h.send(server, b, chatId, `history ${String(i).padStart(3, '0')}`);
      assert.equal(r.status, 201);
    }
    const fresh = phone(server.url);
    try {
      await fresh.api.adopt({ accessToken: a.accessToken, refreshToken: a.refreshToken, deviceId: a.deviceId, expiresIn: 1800, user: { id: a.id, name: a.name, username: a.username } } as unknown as AuthPayload);
      await fresh.live.loadMessages(chatId);
      assert.equal(fresh.msgs(chatId).length, 100);
      assert.equal(fresh.state.history[chatId]?.hasMore, true);
      await fresh.live.loadOlder(chatId);
      assert.equal(fresh.msgs(chatId).length, 200);
      await fresh.live.loadOlder(chatId);
      assert.equal(fresh.state.history[chatId]?.hasMore, false);
      const texts = fresh.msgs(chatId).map((m) => m.text).filter((t): t is string => !!t?.startsWith('history '));
      assert.equal(texts.length, 230);
      assert.equal(new Set(texts).size, 230, 'no repeats');
      assert.deepEqual(texts, [...texts].sort(), 'oldest first, in order');
      await fresh.live.loadOlder(chatId); // nothing more: a no-op
    } finally {
      fresh.shutdown();
    }
  });

  /* ---------------------------- delete before send ---------------------------- */
  it('deleted while offline (queued) → never sent, never reappears after reconnect', async () => {
    const raw = alice.sockets.get()!;
    raw.disconnect();
    await until('alice offline', () => !alice.state.online);
    const m = alice.send(chatId, 'oops wrong chat');
    await sleep(100);
    alice.deleteUnsent(chatId, m);
    raw.connect();
    await until('alice back online', () => alice.state.online);
    const marker = alice.send(chatId, 'after reconnect');
    await until('bob gets the next message', () => bob.msgs(chatId).some((x) => x.text === 'after reconnect'));
    await sleep(300);
    assert.ok(!bob.msgs(chatId).some((x) => x.text === 'oops wrong chat'), 'bob never receives it');
    assert.ok(!alice.msgs(chatId).some((x) => x.text === 'oops wrong chat'), 'it never comes back for alice');
    assert.ok(alice.msgs(chatId).some((x) => x.clientId === marker.clientId));
  });

  it('deleted while in flight (before the ack) → the late ack is ignored and it is gone for everyone', async () => {
    const m = alice.send(chatId, 'racy message');
    alice.deleteUnsent(chatId, m); // same tick: the send is already on the wire
    await sleep(800);
    assert.ok(!alice.msgs(chatId).some((x) => x.text === 'racy message'), 'no resurrection from the ack');
    await bob.live.loadMessages(chatId);
    assert.ok(!bob.msgs(chatId).some((x) => x.text === 'racy message' && !x.deleted), 'bob doesn’t see it');
  });

  /* --------------------------------- statuses --------------------------------- */
  it('statuses: post (text + photo) → contact sees them → view, ❤️ (chat reply + banner), reply, viewers, mute', async () => {
    assert.equal(await bob.live.postStatus({ kind: 'text', text: 'Weekend plans? 🏖️', background: '#5B3FD9' }), true);
    assert.equal(await bob.live.postStatus({ kind: 'image', uri: 'file:///photo.png', mimeType: 'image/png', caption: 'View from here' }), true);
    assert.equal(bob.state.myStatuses.length, 2);

    await alice.live.loadStatuses();
    const row = await until('alice sees bob’s updates', () => alice.state.statuses.find((s) => s.personId === b.id));
    assert.equal(row.items?.length, 2);
    const [text, photo] = row.items!;
    assert.equal(text.background, '#5B3FD9');
    assert.match(photo.mediaUrl ?? '', /\/media\/status\//);

    await alice.live.viewStatus(text.id);
    await alice.live.reactStatus(text.id, '❤️');
    // owner: a banner + the ❤️ arrives in chat as a reply quoting the status
    await until('bob banner', () => bob.banners.some((x) => x.body.includes('❤️')));
    await until('bob gets the chat reply', () => bob.msgs(chatId).some((m) => m.text === '❤️'));
    assert.equal(await alice.live.replyStatus(photo.id, 'Where is this?'), true);
    await until('bob gets the text reply', () => bob.msgs(chatId).some((m) => m.text === 'Where is this?'));

    await bob.live.loadViewers(text.id);
    await until('viewer list', () => bob.state.myViewers.some((v) => v.personId === a.id && v.reaction === '❤️'));
    await until('view count', () => bob.state.myStatuses.find((s) => s.id === text.id)?.viewCount === 1);

    await alice.live.setStatusMute(b.id, true);
    await alice.live.loadStatuses();
    assert.ok(alice.state.mutedStatus.includes(b.id));
    await alice.live.setStatusMute(b.id, false);
    await alice.live.loadStatuses();
    assert.ok(!alice.state.mutedStatus.includes(b.id));

    await bob.live.deleteStatus(photo.id);
    await alice.live.loadStatuses();
    assert.equal(alice.state.statuses.find((s) => s.personId === b.id)?.items?.length, 1);
  });

  /* ----------------------------------- calls ----------------------------------- */
  it('1-to-1 call: invite → ringing → accept → offer/answer/ICE relayed → hang up; both logs show it', async () => {
    const signals: string[] = [];
    const off = bob.live.onSignal((ev, d) => signals.push(`${ev}:${String(d.sdp ?? (d.candidate as { candidate?: string } | undefined)?.candidate)}`));
    const offA = alice.live.onSignal((ev) => signals.push(`alice<-${ev}`));
    try {
      assert.equal(await alice.live.startCall(b.id, 'video'), true);
      assert.equal(alice.state.activeCall?.phase, 'calling');
      const inc = await until('bob rings', () => bob.state.incomingCall);
      assert.equal(inc.personId, a.id);
      assert.equal(inc.media, 'video');
      await until('alice sees ringing', () => alice.state.activeCall?.phase === 'ringing');

      assert.equal(await bob.live.acceptCall(inc.callId), true);
      assert.equal(bob.state.incomingCall, null);
      assert.equal(bob.state.activeCall?.phase, 'connected');
      await until('alice connected', () => alice.state.activeCall?.phase === 'connected');

      await alice.live.sendSignal('call:offer', { callId: inc.callId, sdp: { type: 'offer', sdp: 'v=0-offer' } });
      await bob.live.sendSignal('call:answer', { callId: inc.callId, sdp: { type: 'answer', sdp: 'v=0-answer' } });
      await alice.live.sendSignal('call:ice-candidate', { callId: inc.callId, candidate: { candidate: 'candidate:1 1 udp 1 10.0.0.2 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 } });
      await until('relayed', () => signals.some((x) => x.startsWith('call:offer')) && signals.includes('alice<-call:answer') && signals.some((x) => x.startsWith('call:ice-candidate')));

      await sleep(1100);
      await alice.live.endCall();
      assert.equal(alice.state.activeCall, null);
      await until('bob’s call ends too', () => bob.state.activeCall === null);
      assert.ok(bob.toasts.some((t) => t.startsWith('Call ended')));
      await alice.live.loadCalls();
      await bob.live.loadCalls();
      assert.equal(alice.state.callLogs[0]?.direction, 'outgoing');
      assert.equal(bob.state.callLogs[0]?.direction, 'incoming');
      assert.match(bob.state.callLogs[0]?.when ?? '', /· 00:0\d$/, 'duration logged');
    } finally {
      off();
      offA();
    }
  });

  it('declined call closes the caller’s screen; unanswered call is missed after the ring timeout', async () => {
    assert.equal(await alice.live.startCall(b.id, 'voice'), true);
    const inc = await until('bob rings', () => bob.state.incomingCall);
    await bob.live.declineCall(inc.callId);
    await until('alice call cleared', () => alice.state.activeCall === null);
    assert.ok(alice.toasts.some((t) => t.includes('declined')));

    assert.equal(await alice.live.startCall(b.id, 'voice'), true);
    await until('bob rings again', () => bob.state.incomingCall);
    // nobody answers: the server times out after CALL_RING_TIMEOUT_SECONDS (5 s here)
    await until('caller: no answer', () => alice.state.activeCall === null, 9000);
    assert.ok(alice.toasts.includes('No answer'));
    await until('callee: ringing stops', () => bob.state.incomingCall === null);
    await until('callee: missed-call banner', () => bob.banners.some((x) => x.body === 'Missed voice call'));
    await bob.live.loadCalls();
    assert.equal(bob.state.callLogs[0]?.direction, 'missed');
  });

  it('blocked contacts can’t be called; group calls say they aren’t available yet', async () => {
    await bob.api.request(`/users/${a.id}/block`, { method: 'PUT' });
    assert.equal(await alice.live.startCall(b.id, 'voice'), false);
    assert.equal(alice.state.activeCall, null);
    await bob.api.request(`/users/${a.id}/block`, { method: 'DELETE' });

    const g = await alice.api.request<{ id?: string; chat?: { id: string } }>('/groups', { body: { title: 'Weekend crew', memberIds: [b.id] } });
    const groupId = g.chat?.id ?? g.id!;
    assert.ok(groupId);
    assert.equal(await alice.live.startCall(groupId, 'video', { chatId: groupId }), false);
    assert.ok(alice.toasts.some((t) => t.includes('Group calls aren’t available yet')));
  });
});
