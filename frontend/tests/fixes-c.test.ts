/// <reference types="node" />
/** App data layer: sending that never gives up or loses text, receiving that survives a crash, unread counts, files. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import type { Message } from '@/data/types';
import { createBackoff } from '@/lib/backoff';
import { createE2ee, type KeysApi } from '@/lib/e2ee/client';
import { peersCanRead } from '@/lib/appUpdateCore';
import { MEDIA_SINGLE_BYTES, splitBlob } from '@/lib/e2ee/media';
import { parsePayload, UNKNOWN_KIND_TEXT, type Payload } from '@/lib/e2ee/protocol';
import { scheduleHooks } from '@/lib/scheduleHooks';
import { slowMode } from '@/lib/slowModeStore';
import { createDeviceKV, memoryKV, type SecretKV, type SecureStoreLike } from '@/lib/e2ee/store';
import type { PreKeyBundle } from '@/lib/e2ee/x3dh';
import { createCatalog, type SqlDb } from '@/lib/storage/catalog';
import { createMediaStore, type FileStore } from '@/lib/storage/mediaStore';
import { createMessageDb } from '@/lib/storage/messageDb';
import { withBatch } from '@/lib/storage/sqlBatch';
import { ApiError, type ApiClient } from '@/services/api/client';
import type { MessageDTO } from '@/services/api/mappers';
import { createSocketManager, heartbeatLost } from '@/services/socket/manager';
import { createLiveSync, type LiveDeps, type LiveSync } from '@/store/live';
import { createPersister } from '@/store/persist';
import { initialState, reducer, type Action, type AppState } from '@/store/reducer';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => unknown, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) if (await ok()) return;
  assert.fail(`never happened: ${what}`);
}

function sqlite(): SqlDb & { raw: DatabaseSync; fail?: (sql: string) => boolean } {
  const raw = new DatabaseSync(':memory:');
  const run = <T,>(sql: string, fn: () => T) => {
    if (db.fail?.(sql)) throw new Error('disk I/O error');
    return fn();
  };
  const db: SqlDb & { raw: DatabaseSync; fail?: (sql: string) => boolean } = {
    raw,
    execAsync: async (sql) => run(sql, () => { raw.exec(sql); }),
    runAsync: async (sql, p) => run(sql, () => { const r = raw.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; }),
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => run(sql, () => raw.prepare(sql).all(...p) as T[]),
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => run(sql, () => (raw.prepare(sql).get(...p) as T | undefined) ?? null),
  };
  return db;
}

/* ------------------------------ a small server ------------------------------ */
interface Envelope { id: string; messageId: string; senderId: string; chatId: string; type: 'prekey' | 'msg' | 'group'; body: string; createdAt: string; seq: number; checked?: true }
interface Room { id: string; type: 'direct' | 'group'; members: string[]; admins?: string[]; adminOnly?: boolean; timer?: number; slow?: number }
type Answer = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };

function world(opts: { bulkKeys?: boolean } = {}) {
  const rows = new Map<string, { registrationId: number; identityKey: string; signedPreKey: PreKeyBundle['signedPreKey']; otks: { keyId: number; publicKey: string }[] }>();
  const w = {
    rooms: [] as Room[],
    queue: new Map<string, Envelope[]>(),
    taken: new Set<string>(),
    phones: new Map<string, EventEmitter & { connected: boolean }>(),
    /** what relay:send really received */
    sent: [] as { from: string; messageId: string; control?: boolean; to: string[] }[],
    /** answer instead of the normal one (return undefined to let it through) */
    relay: undefined as ((from: string, p: { messageId: string; control?: boolean; notify?: unknown; everyone?: boolean }) => Answer | 'lost' | 'timeout' | undefined) | undefined,
    http: undefined as ((from: string, path: string, body: unknown) => unknown) | undefined,
    requests: [] as { from: string; path: string; body: unknown }[],
    notices: [] as MessageDTO[],
    events: [] as { from: string; event: string; p: Record<string, unknown> }[],
    call: null as { callId: string; state: string } | null,
    bundleCalls: 0,
    singleCalls: 0,
    /** a server that says which messages it checked against the group's settings */
    marks: false,
    drop: (id: string) => { rows.delete(id); },
  };
  let seq = 0;
  const bundleOf = (u: string) => {
    const r = rows.get(u);
    if (!r) throw new ApiError(404, 'not_found', 'Keys not found');
    return { userId: u, registrationId: r.registrationId, identityKey: r.identityKey, signedPreKey: r.signedPreKey, oneTimePreKey: r.otks.shift() };
  };
  const keys = (me: string): KeysApi => ({
    async uploadBundle(b) {
      const cur = rows.get(me);
      const replace = b.replace || !cur || cur.identityKey !== b.identityKey;
      const otks = replace ? [...b.oneTimePreKeys] : [...cur.otks, ...b.oneTimePreKeys];
      rows.set(me, { registrationId: b.registrationId, identityKey: b.identityKey, signedPreKey: b.signedPreKey, otks });
      return { count: otks.length };
    },
    async fetchBundle(u) { w.singleCalls++; return bundleOf(u); },
    async fetchBundles(ids) {
      w.bundleCalls++;
      if (opts.bulkKeys === false) throw new ApiError(404, 'route_not_found', 'Not found');
      assert.ok(ids.length <= 100);
      return { bundles: ids.filter((u) => rows.has(u)).map(bundleOf), missing: ids.filter((u) => !rows.has(u)) };
    },
    async count() { const r = rows.get(me); return { count: r?.otks.length ?? 0, identityKey: r?.identityKey ?? null, signedPreKeyId: r?.signedPreKey.keyId ?? null }; },
    async identities(ids) { return Object.fromEntries(ids.map((i) => [i, rows.get(i)?.identityKey ?? null])); },
  });
  const person = (id: string) => ({ id, name: id, username: id, about: '', avatarUrl: null });
  const chatDTO = (r: Room, me: string) => ({
    id: r.id, type: r.type, title: r.id, avatarUrl: null, description: null, peer: r.type === 'direct' ? person(r.members.find((m) => m !== me)!) : null,
    memberCount: r.members.length, role: 'member', left: false, pinned: false, muted: false, archived: false, markedUnread: false, favorite: false,
    unreadCount: 0, lastMessage: null, lastActivityAt: new Date(0).toISOString(), disappearingSeconds: r.timer ?? 0,
  });
  async function request(me: string, path: string, init: { method?: string; body?: unknown; query?: Record<string, unknown> } = {}): Promise<unknown> {
    w.requests.push({ from: me, path, body: init.body });
    const special = await w.http?.(me, path, init.body);
    if (special !== undefined) return special;
    if (path === '/users/me') return { ...person(me), settings: { readReceipts: true, keepArchived: true } };
    if (path === '/users/me/blocked') return { users: [] };
    if (path === '/chats') return { chats: w.rooms.filter((r) => r.members.includes(me)).map((r) => chatDTO(r, me)) };
    if (path === '/chats/actions') return { chats: (init.body as { chatIds: string[] }).chatIds.map((id) => chatDTO(w.rooms.find((r) => r.id === id)!, me)) };
    if (path === '/relay/pending') return { messages: w.queue.get(me) ?? [], hasMore: false };
    if (path === '/sync') return { messages: w.notices.filter((n) => n.createdAt > (init.query!.since as string)), serverTime: new Date().toISOString(), hasMore: false };
    if (path === '/calls') return { calls: [] };
    if (path === '/calls/current') return { direct: w.call, group: null };
    if (path === '/statuses') return init.body ? { id: 's1', kind: 'text', text: 'x', caption: null } : { mine: [], updates: [] };
    if (path.startsWith('/groups/')) {
      const r = w.rooms.find((x) => path === `/groups/${x.id}`)!;
      return {
        id: r.id, title: r.id, description: null, createdBy: null, createdAt: new Date(0).toISOString(), inviteCode: null, myRole: 'member', left: false,
        members: r.members.map((m) => ({ user: person(m), role: r.admins?.includes(m) ? 'admin' : 'member', joinedAt: new Date(0).toISOString() })), adminOnlyMessages: r.adminOnly,
        slowModeSeconds: r.slow,
      };
    }
    return {};
  }
  async function emit(me: string, event: string, p: Record<string, unknown>): Promise<Answer> {
    if (event === 'message:ack') {
      const ids = new Set(p.ids as string[]);
      w.queue.set(me, (w.queue.get(me) ?? []).filter((e) => !ids.has(e.id)));
      return { ok: true, data: {} };
    }
    w.events.push({ from: me, event, p });
    if (event !== 'relay:send') return { ok: true, data: {} };
    const messageId = p.messageId as string;
    const how = w.relay?.(me, { messageId, control: p.control as boolean, notify: p.notify });
    if (how === 'timeout') throw new Error('operation has timed out');
    if (how && how !== 'lost') return how;
    const list = p.envelopes as { to: string; type: Envelope['type']; body: string }[];
    w.sent.push({ from: me, messageId, control: p.control as boolean, to: list.map((e) => e.to) });
    let duplicates = 0;
    for (const e of list) {
      if (w.taken.has(`${messageId}|${e.to}`)) { duplicates++; continue; }
      w.taken.add(`${messageId}|${e.to}`);
      const body = p.group ? JSON.stringify({ ...(JSON.parse(e.body) as object), g: JSON.parse(p.group as string) as unknown }) : e.body;
      const env: Envelope = { id: `e${++seq}`, messageId, senderId: me, chatId: p.chatId as string, type: e.type, body, createdAt: new Date().toISOString(), seq, ...(w.marks && !p.control ? { checked: true as const } : {}) };
      w.queue.set(e.to, [...(w.queue.get(e.to) ?? []), env]);
      const s = w.phones.get(e.to);
      if (s?.connected) s.emit('relay:message', env);
    }
    if (how === 'lost') throw new Error('operation has timed out');
    return { ok: true, data: { accepted: list.length - duplicates, duplicates, rejected: [], at: new Date().toISOString() } };
  }
  return Object.assign(w, { keys, request, emit });
}
type World = ReturnType<typeof world>;

const open: { stop: () => void }[] = [];
after(() => { for (const p of open) p.stop(); });

function phone(w: World, id: string, keep?: { kv: SecretKV; sql: SqlDb & { fail?: (sql: string) => boolean } }, extra: Partial<LiveDeps> = {}) {
  const kv = keep?.kv ?? memoryKV();
  const sql = keep?.sql ?? sqlite();
  const db = createMessageDb(withBatch(sql));
  const persister = createPersister(db);
  let state: AppState = initialState({ live: true });
  const toasts: string[] = [];
  const incoming: { chatId: string; message: Message }[] = [];
  const socket = Object.assign(new EventEmitter(), { connected: false });
  w.phones.set(id, socket);
  const e2ee = createE2ee({ kv, keys: w.keys(id), myId: () => id });
  const dispatch = (a: Action) => {
    const prev = state;
    state = reducer(state, a);
    persister.apply(a, prev, state);
  };
  const api = { request: (path: string, init?: object) => (socket.connected ? w.request(id, path, init) : Promise.reject(new ApiError(0, 'network', 'offline'))), currentUserId: async () => id };
  let closed: (() => void) | undefined;
  const live: LiveSync = createLiveSync({
    api: api as unknown as ApiClient,
    sockets: {
      connect: () => socket as never, get: () => socket as never,
      emitWithAck: ((event: string, p: Record<string, unknown>) => (socket.connected ? w.emit(id, event, structuredClone(p)) : Promise.reject(new Error('offline')))) as never,
      onLifecycle: (created, end) => { created(socket as never); closed = end; return () => {}; },
    },
    dispatch, getState: () => state, toast: (t) => toasts.push(t), retryPause: { first: 15, max: 40 },
    onIncoming: (e) => incoming.push(e),
    secure: { open: async () => ({ e2ee, db }), files: { read: async () => new Uint8Array(10), writeTemp: async (_b, n) => `file:///${n}`, remove: async () => {} } },
    ...extra,
  });
  live.bind();
  let n = 0;
  const p = {
    id, live, db, kv, sql, e2ee, toasts, incoming, dispatch, socket, persister,
    get state() { return state; },
    async online() { socket.connected = true; socket.emit('connect'); await until(`${id} connected`, () => state.chats.length === w.rooms.filter((r) => r.members.includes(id)).length); await sleep(30); },
    offline() { socket.connected = false; socket.emit('disconnect', 'transport close'); },
    msgs: (chatId: string) => (state.messages[chatId] ?? []).filter((m) => m.kind !== 'system'),
    msg: (chatId: string, mid: string) => state.messages[chatId]?.find((m) => m.id === mid),
    send(chatId: string, text: string, over: Partial<Message> = {}) {
      const mid = `${id}-${Date.now().toString(36)}-${n++}`;
      const m: Message = { id: mid, clientId: mid, chatId, senderId: 'me', kind: 'text', text, createdAt: Date.now(), status: 'pending', local: true, ...over };
      dispatch({ type: 'ADD_MESSAGE', message: m });
      live.send(m);
      return m;
    },
    /** the app is killed (nothing more is written) */
    stop() { socket.connected = false; closed?.(); },
  };
  open.push(p);
  return p;
}
async function pair(room: Partial<Room> = {}, w = world()) {
  w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'], ...room });
  const a = phone(w, 'a');
  const b = phone(w, 'b');
  await a.online();
  await b.online();
  return { w, a, b };
}
const no = (code: string, message = code): Answer => ({ ok: false, error: { code, message } });

/* ------------------------------ sending ------------------------------ */
describe('Sending keeps trying and never loses text', () => {
  it('a server error or a timeout is tried again without a reconnect (9, 103)', async () => {
    const { w, a, b } = await pair();
    let n = 0;
    w.relay = (from) => (from === 'a' && n++ < 3 ? (n === 2 ? 'timeout' : no('internal')) : undefined);
    const m = a.send('ab', 'hello');
    await until('delivered', () => b.msgs('ab').some((x) => x.text === 'hello'));
    assert.equal(a.msg('ab', m.id)?.text, 'hello');
    assert.ok(n >= 4);
  });

  it('a real refusal keeps the message as failed, and Retry sends it (9)', async () => {
    const { w, a, b } = await pair();
    w.relay = () => no('you_blocked', 'Unblock this contact to send a message');
    const m = a.send('ab', 'long text I typed');
    await until('failed', () => a.msg('ab', m.id)?.failed);
    assert.equal(a.msg('ab', m.id)?.text, 'long text I typed');
    assert.ok(a.toasts.includes('Unblock this contact to send a message'));
    w.relay = undefined;
    a.live.retry(a.msg('ab', m.id)!);
    await until('delivered', () => b.msgs('ab').length === 1);
  });

  it('Manage storage: a message that isn’t loaded can be starred and deleted', async () => {
    const { a } = await pair();
    const old = (id: string): Message => ({ id, chatId: 'ab', senderId: 'b', kind: 'document', createdAt: 1000, status: 'read', server: true, media: { url: `https://x/${id}`, mimeType: 'application/pdf', size: 9 } });
    await a.db.upsert([old('o1'), old('o2')]);
    assert.equal(a.msg('ab', 'o1'), undefined);
    await a.live.starStored('ab', 'o1');
    await a.live.deleteStored('ab', 'o2');
    const left = await a.live.chatMedia('ab');
    assert.deepEqual(left.map((m) => [m.id, m.starred]), [['o1', true]]);
    await a.live.starStored('ab', 'o1');
    assert.equal((await a.live.chatMedia('ab'))[0].starred, false);
  });

  it('a message carries the chat’s disappearing timer (2)', async () => {
    const { a, b } = await pair({ timer: 86_400 });
    const m = a.send('ab', 'gone tomorrow');
    await until('delivered', () => b.msgs('ab').length === 1);
    assert.equal(b.msgs('ab')[0].expiresAt, m.createdAt + 86_400_000);
  });

  it('deleting a clock message whose answer was lost deletes it at the other side too (39)', async () => {
    const { w, a, b } = await pair();
    // the answer is lost, and b's "delivered" doesn't get through either
    w.relay = (from, p) => (from === 'b' ? no('internal') : p.control ? undefined : 'lost');
    const m = a.send('ab', 'oops');
    await until('arrived', () => b.msgs('ab').length === 1);
    const mine = a.msg('ab', m.id)!;
    assert.equal(mine.status, 'pending');
    void a.live.deleteMessage('ab', mine, false);
    a.dispatch({ type: 'DELETE', chatId: 'ab', id: m.id, forEveryone: false });
    await until('deleted there', () => b.msgs('ab')[0].deleted);
  });

  it('a vote on my own unsent poll follows the poll (127), an edit goes out as the new text', async () => {
    const { w, a, b } = await pair();
    a.offline();
    const poll = a.send('ab', '', { kind: 'poll', text: undefined, poll: { question: 'Tea?', options: [{ id: 'y', text: 'Yes', votes: 0, voters: [] }, { id: 'n', text: 'No', votes: 0, voters: [] }] } });
    void a.live.vote('ab', poll.id, 'y');
    const t = a.send('ab', 'frist');
    void a.live.edit('ab', t.id, 'first');
    a.dispatch({ type: 'EDIT', chatId: 'ab', id: t.id, text: 'first' });
    await a.online();
    await until('vote arrived', () => b.msg('ab', poll.id)?.poll?.options[0].voters.includes('a'));
    assert.equal(b.msg('ab', t.id)?.text, 'first');
    assert.ok(w.sent.findIndex((s) => s.messageId === poll.id) < w.sent.findIndex((s) => s.from === 'a' && s.control));
  });

  it('an edit that comes too late is undone here and says so (104)', async () => {
    const { a, b } = await pair();
    const m = a.send('ab', 'original', { createdAt: Date.now() - 20 * 60_000 });
    await until('sent', () => a.msg('ab', m.id)?.status !== 'pending');
    void a.live.edit('ab', m.id, 'changed');
    a.dispatch({ type: 'EDIT', chatId: 'ab', id: m.id, text: 'changed' });
    await until('put back', () => a.msg('ab', m.id)?.text === 'original');
    assert.equal(a.msg('ab', m.id)?.edited, undefined);
    assert.ok(a.toasts.some((t) => /edit/.test(t)));
    assert.equal(b.msg('ab', m.id)?.text, 'original');
  });

  it('a refused edit shows the old text again, without an "edited" mark or history', async () => {
    const { w, a } = await pair();
    const m = a.send('ab', 'original');
    await until('sent', () => a.msg('ab', m.id)?.server);
    w.relay = (_f, p) => (p.control ? no('not_a_participant', 'You’re no longer here') : undefined);
    void a.live.edit('ab', m.id, 'changed');
    a.dispatch({ type: 'EDIT', chatId: 'ab', id: m.id, text: 'changed', at: Date.now() });
    assert.equal(a.msg('ab', m.id)?.text, 'changed');
    await until('put back', () => a.msg('ab', m.id)?.text === 'original');
    const back = a.msg('ab', m.id)!;
    assert.deepEqual([back.edited, back.editedAt, back.editHistory], [undefined, undefined, undefined]);
    // the app must do it in this order too, or it remembers the edited text
    const app = readFileSync(new URL('../src/store/AppStore.tsx', import.meta.url), 'utf8');
    assert.ok(app.indexOf('live()?.edit(chatId, id, text)') < app.indexOf("type: 'EDIT', chatId, id, text"));
  });

  it('a refused "delete for everyone" brings the message back and keeps its file (43)', async () => {
    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    const removed: string[] = [];
    const media = { removeForMessages: async (r: { id: string }[]) => { removed.push(...r.map((x) => x.id)); return r.length; }, removeForMessage: async () => true, localUri: () => undefined } as unknown as LiveDeps['media'];
    const a = phone(w, 'a', undefined, { media });
    const b = phone(w, 'b');
    await a.online();
    await b.online();
    const m = a.send('ab', 'keep me');
    await until('sent', () => a.msg('ab', m.id)?.server);
    const del = () => {
      void a.live.deleteMessage('ab', a.msg('ab', m.id)!, true);
      a.dispatch({ type: 'DELETE', chatId: 'ab', id: m.id, forEveryone: true });
    };
    w.relay = (_f, p) => (p.control ? no('not_a_participant', 'You’re no longer here') : undefined);
    del();
    await until('back', () => a.msg('ab', m.id)?.text === 'keep me' && !a.msg('ab', m.id)?.deleted);
    assert.equal(removed.length, 0);
    w.relay = undefined;
    del();
    await until('gone there', () => b.msg('ab', m.id)?.deleted);
    await until('file removed', () => removed.includes(m.id));
  });

  it('the original photo never leaves while it is being resized (31)', async () => {
    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    const uploads: string[] = [];
    let finish!: () => void;
    const a = phone(w, 'a', undefined, {
      prepareMedia: async (m) => { await new Promise<void>((r) => { finish = r; }); return { ...m.media!, localUri: 'file:///small.jpg' }; },
      readFile: async (uri) => { uploads.push(uri); throw new Error('stop here'); },
      secure: undefined,
    });
    await a.online();
    a.offline();
    a.send('ab', '', { kind: 'image', prepare: 'standard', media: { localUri: 'file:///original.jpg', mimeType: 'image/jpeg' } });
    await a.online(); // the outbox is flushed while the photo is still being made smaller
    assert.deepEqual(uploads, []);
    finish();
    await until('uploading', () => uploads.length);
    assert.ok(uploads.every((u) => u === 'file:///small.jpg'), uploads.join());
  });

  it('clearing a chat stops what is still waiting in it (106)', async () => {
    const { w, a, b } = await pair();
    a.offline();
    const m = a.send('ab', 'never mind');
    a.live.emptyChat('ab', false);
    a.dispatch({ type: 'CLEAR_CHAT', chatId: 'ab', keepStarred: false });
    a.live.send(m); // a retry that was already planned
    await a.online();
    await sleep(60);
    assert.ok(!w.sent.some((s) => s.messageId === m.id));
    assert.equal(b.msgs('ab').length, 0);
  });

  it('the pause between tries doubles up to the limit, and starts over', async () => {
    let n = 0;
    const b = createBackoff(() => { n++; b.later(); }, { first: 10, max: 40 });
    b.later();
    b.later(); // one at a time
    await sleep(170);
    b.stop();
    assert.ok(n >= 2 && n <= 6, String(n));
    const was = n;
    await sleep(60);
    assert.equal(n, was);
  });

  it('a file the storage refuses for its size says so (45)', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = async () => new Response('{"error":{"message":"File size too large. Got 12. Maximum is 10."}}', { status: 400 });
    try {
      const w = world();
      w.http = (_f, path) => (path === '/media/upload-url' ? { method: 'PUT', uploadUrl: 'https://x.test/', headers: {}, key: 'k', publicUrl: 'https://x.test/k' } : undefined);
      const a = phone(w, 'a', undefined, { readFile: async () => new Blob(['x']) });
      a.socket.connected = true;
      await assert.rejects(() => a.live.uploadFile('file:///x', 'video/mp4', 'message'), (e: ApiError) => e.code === 'file_too_large' && e.message === 'This file is too large to send');
    } finally {
      globalThis.fetch = real;
    }
  });
});

/* ------------------------------ groups ------------------------------ */
describe('Group keys', () => {
  const group = { id: 'g', type: 'group' as const, members: ['a', 'b', 'c'] };

  it('a lost answer doesn’t lose the group key: the next message carries it again (8)', async () => {
    const w = world();
    w.rooms.push(group);
    const a = phone(w, 'a');
    const b = phone(w, 'b');
    const c = phone(w, 'c');
    for (const p of [a, b, c]) await p.online();
    let first = true;
    w.relay = (from, p) => { if (from !== 'a' || p.control || !first) return undefined; first = false; return no('internal'); };
    a.send('g', 'one');
    a.send('g', 'two');
    for (const p of [b, c]) await until(`${p.id} has both`, () => p.msgs('g').length === 2);
    assert.deepEqual(c.msgs('g').map((m) => m.text).sort(), ['one', 'two']);
  });

  for (const bulkKeys of [true, false]) {
    it(`someone without keys is skipped, the others get it (7, 14; bulk keys: ${bulkKeys})`, async () => {
      const w = world({ bulkKeys });
      w.rooms.push({ ...group, members: ['a', 'b', 'c', 'nokeys'] });
      const a = phone(w, 'a');
      const b = phone(w, 'b');
      const c = phone(w, 'c');
      for (const p of [a, b, c]) await p.online();
      const m = a.send('g', 'hello');
      for (const p of [b, c]) await until(`${p.id} has it`, () => p.msgs('g').length === 1);
      await until('sent', () => a.msg('g', m.id)?.status !== 'pending');
      assert.equal(w.singleCalls > 0, !bulkKeys);
      assert.ok(w.bundleCalls > 0);
    });
  }

  it('a big group that hits the key limit goes on where it stopped (14)', async () => {
    const w = world({ bulkKeys: false });
    const ids = Array.from({ length: 12 }, (_, i) => `m${i}`);
    for (const id of ids) await createE2ee({ kv: memoryKV(), keys: w.keys(id), myId: () => id }).ensureKeys();
    let left = 5;
    const limited: KeysApi = { ...w.keys('a'), fetchBundle: (u) => (left-- > 0 ? w.keys('a').fetchBundle(u) : Promise.reject(new ApiError(429, 'rate_limited', 'Slow down'))) };
    const a = createE2ee({ kv: memoryKV(), keys: limited, myId: () => 'a' });
    await a.ensureKeys();
    const p: Payload = { t: 'msg', chatId: 'g', id: 'm', kind: 'text', text: 'x', at: 1 };
    await assert.rejects(() => a.encryptGroup('g', ids, p), /Slow down/);
    left = 5;
    await assert.rejects(() => a.encryptGroup('g', ids, p), /Slow down/);
    left = 5;
    assert.equal((await a.encryptGroup('g', ids, p)).length, 12);
  });

  it('a group I left keeps its name and the people this phone knows', async () => {
    const w = world();
    w.rooms.push(group);
    const a = phone(w, 'a');
    await a.online();
    await until('members', () => a.state.chats[0].memberIds.length === 3);
    w.http = (_f, path) => (path === '/groups/g' ? { id: 'g', title: '', description: null, createdBy: null, createdAt: new Date(0).toISOString(), inviteCode: null, myRole: 'member', left: true, named: true, members: [] } : undefined);
    await a.live.reloadChats();
    await until('left', () => a.state.chats[0].left);
    assert.equal(a.state.chats[0].memberIds.length, 3);
    assert.equal(a.state.chats[0].title, 'g');
  });

  it('a new admin’s message isn’t dropped because my admin list is old (42)', async () => {
    const w = world();
    const g: Room = { ...group, admins: ['c'], adminOnly: true };
    w.rooms.push(g);
    const a = phone(w, 'a');
    const b = phone(w, 'b');
    await a.online();
    await b.online();
    await until('b knows the group', () => b.state.chats[0].adminOnlyMessages && b.state.chats[0].adminIds?.length);
    a.send('g', 'not an admin');
    await sleep(80);
    assert.equal(b.msgs('g').length, 0);
    g.admins = ['c', 'a'];
    a.send('g', 'I am one now');
    await until('shown', () => b.msgs('g').length === 1);
    assert.equal(b.msgs('g')[0].text, 'I am one now');
  });
});

/* ------------------------------ receiving ------------------------------ */
describe('Receiving survives crashes and reinstalls', () => {
  it('a failed save is not confirmed to the server, and the message opens on the next try (89)', async () => {
    const { w, a, b } = await pair();
    a.send('ab', 'first');
    await until('session', () => b.msgs('ab').length === 1);
    b.sql.fail = (sql) => /relay_inbox \(/.test(sql) && /INSERT/.test(sql);
    a.send('ab', 'during a full disk');
    await sleep(60);
    assert.equal(b.msgs('ab').length, 1);
    assert.ok((w.queue.get('b') ?? []).length > 0, 'the server still has it');
    b.sql.fail = undefined;
    await until('opened', () => b.msgs('ab').some((m) => m.text === 'during a full disk'));
    await until('confirmed', () => !(w.queue.get('b') ?? []).length);
    assert.ok(!b.state.messages.ab.some((m) => m.notice === 'undecryptable'));
  });

  it('the phone’s storage failing while a message is opened isn’t a bad message: it opens on the next try', async () => {
    const { w, a, b } = await pair();
    a.send('ab', 'first');
    await until('session', () => b.msgs('ab').length === 1);
    const get = b.kv.get;
    let broken = 0;
    b.kv.get = async () => { broken++; throw new Error('keystore busy'); };
    a.send('ab', 'while storage is busy');
    await until('tried', () => broken > 0);
    await sleep(40);
    assert.ok((w.queue.get('b') ?? []).length > 0, 'the server still has it');
    b.kv.get = get;
    await until('opened', () => b.msgs('ab').some((m) => m.text === 'while storage is busy'));
    assert.ok(!b.state.messages.ab.some((m) => m.notice === 'undecryptable'));
  });

  it('a database error before a message is opened is tried again without a reconnect', async () => {
    const { a, b } = await pair();
    a.send('ab', 'first');
    await until('session', () => b.msgs('ab').length === 1);
    let failed = 0;
    b.sql.fail = (sql) => /SELECT/.test(sql) && /seen/.test(sql) && failed++ === 0;
    a.send('ab', 'second');
    await until('shown', () => b.msgs('ab').some((m) => m.text === 'second'));
    assert.ok(failed > 0);
  });

  it('a crash after opening but before showing loses nothing (89)', async () => {
    const { w, a, b } = await pair();
    a.send('ab', 'first');
    await until('session', () => b.msgs('ab').length === 1);
    await b.persister.flush();
    b.sql.fail = (sql) => /INSERT INTO local_messages/.test(sql);
    a.send('ab', 'nearly lost');
    await sleep(60);
    b.stop();
    b.sql.fail = undefined;
    const again = phone(w, 'b', { kv: b.kv, sql: b.sql });
    await again.online();
    await until('recovered', async () => (await again.db.page('ab')).messages.some((m) => m.text === 'nearly lost'));
  });

  it('device keys and the message are saved in one transaction (89)', async () => {
    const secure = new Map<string, string>();
    const ss: SecureStoreLike = { getItemAsync: async (k) => secure.get(k) ?? null, setItemAsync: async (k, v) => { secure.set(k, v); }, deleteItemAsync: async (k) => { secure.delete(k); } };
    const raw = sqlite();
    const db = withBatch(raw);
    const w = world();
    const a = createE2ee({ kv: memoryKV(), keys: w.keys('a'), myId: () => 'a' });
    const kv = createDeviceKV({ secure: ss, db, owner: 'b' });
    const b = createE2ee({ kv, keys: w.keys('b'), myId: () => 'b' });
    const store = createMessageDb(db);
    store.setOwner('b');
    await a.ensureKeys();
    await b.ensureKeys();
    const p: Payload = { t: 'msg', chatId: 'ab', id: 'm1', kind: 'text', text: 'hi', at: 1 };
    const env = { ...(await a.encryptDirect('b', p)), senderId: 'a', chatId: 'ab' };
    const item = { id: 'e1', chatId: 'ab', senderId: 'a', createdAt: new Date().toISOString() };
    const open1 = () => b.decrypt(env, (got, state) => { assert.ok(state.length); return store.receive('e1', { env: item, payload: got! }, state); });
    raw.fail = (sql) => /INSERT INTO e2ee_kv/.test(sql); // the last statements fail: the first ones are undone too
    await assert.rejects(open1, /save_failed/);
    raw.fail = undefined;
    assert.equal(await store.isSeen('e1'), false);
    assert.equal((await store.inbox()).length, 0);
    assert.deepEqual(await open1(), p);
    assert.equal(await store.isSeen('e1'), true);
    assert.deepEqual((await store.inbox())[0].payload, p);
    await assert.rejects(() => b.decrypt(env), /duplicate_message/);
  });

  it('messages sent just before someone reinstalls still open, out of order too (88)', async () => {
    const w = world();
    const make = (id: string) => createE2ee({ kv: memoryKV(), keys: w.keys(id), myId: () => id });
    const a = make('a');
    const b = make('b');
    await a.ensureKeys();
    await b.ensureKeys();
    const p = (id: string): Payload => ({ t: 'msg', chatId: 'ab', id, kind: 'text', text: id, at: 1 });
    const read = async (to: typeof a, from: string, env: { type: 'prekey' | 'msg' | 'group'; body: string }) => {
      const r = await to.decrypt({ senderId: from, chatId: 'ab', type: env.type, body: env.body });
      return r?.t === 'msg' ? r.text : undefined;
    };
    assert.equal(await read(b, 'a', await a.encryptDirect('b', p('1'))), '1');
    assert.equal(await read(a, 'b', await b.encryptDirect('a', p('2'))), '2');
    const late = [await b.encryptDirect('a', p('old-1')), await b.encryptDirect('a', p('old-2'))];
    const b2 = make('b'); // reinstalled
    await b2.ensureKeys();
    assert.equal(await read(a, 'b', await b2.encryptDirect('a', p('new-1'))), 'new-1');
    assert.equal(await read(a, 'b', late[1]), 'old-2');
    assert.equal(await read(a, 'b', late[0]), 'old-1');
    // answers go to the new phone
    assert.equal(await read(b2, 'a', await a.encryptDirect('b', p('3'))), '3');
  });

  it('a waiting first message from before a reinstall opens, and the new phone stays trusted (88)', async () => {
    const w = world();
    const events: string[] = [];
    const make = (id: string) => createE2ee({ kv: memoryKV(), keys: w.keys(id), myId: () => id, onIdentityChanged: (e) => events.push(`${id}:${e.current}`) });
    const a = make('a');
    const b = make('b');
    await a.ensureKeys();
    await b.ensureKeys();
    const p = (id: string): Payload => ({ t: 'msg', chatId: 'ab', id, kind: 'text', text: id, at: 1 });
    await a.encryptDirect('b', p('hello')); // a knows b's first identity
    const waiting = await b.encryptDirect('a', p('before'));
    const b2 = make('b');
    await b2.ensureKeys();
    await a.checkIdentities(['b']);
    assert.equal(events.length, 1);
    const got = await a.decrypt({ senderId: 'b', chatId: 'ab', type: waiting.type, body: waiting.body });
    assert.equal(got?.t === 'msg' && got.text, 'before');
    assert.equal(events.length, 1, 'no second "security code changed"');
    const reply = await a.encryptDirect('b', p('after'));
    const read = await b2.decrypt({ senderId: 'a', chatId: 'ab', type: reply.type, body: reply.body });
    assert.equal(read?.t === 'msg' && read.text, 'after');
  });

  it('a message that can’t be opened changes nothing (88)', async () => {
    const w = world();
    const events: unknown[] = [];
    const kv = memoryKV();
    const a = createE2ee({ kv, keys: w.keys('a'), myId: () => 'a', onIdentityChanged: (e) => events.push(e) });
    const b = createE2ee({ kv: memoryKV(), keys: w.keys('b'), myId: () => 'b' });
    await a.ensureKeys();
    await b.ensureKeys();
    const p: Payload = { t: 'msg', chatId: 'ab', id: 'm', kind: 'text', text: 'x', at: 1 };
    await a.encryptDirect('b', p);
    const trust = await kv.get('trust:b');
    const fake = createE2ee({ kv: memoryKV(), keys: w.keys('evil'), myId: () => 'b' });
    await fake.ensureKeys();
    const env = await fake.encryptDirect('a', p);
    const body = JSON.parse(env.body) as { ct: string };
    body.ct = `${body.ct.slice(0, -8)}AAAAAAA=`;
    await assert.rejects(() => a.decrypt({ senderId: 'b', chatId: 'ab', type: env.type, body: JSON.stringify(body) }));
    assert.equal(await kv.get('trust:b'), trust);
    assert.equal(events.length, 0);
  });

  it('other statements never end up inside someone else’s transaction', async () => {
    const raw = sqlite();
    const db = withBatch(raw);
    await db.execAsync('CREATE TABLE t (v TEXT NOT NULL)');
    const bad = db.batch([{ sql: 'INSERT INTO t VALUES (?)', params: ['in'] }, { sql: 'INSERT INTO t VALUES (?)', params: [null] }]);
    const other = db.runAsync('INSERT INTO t VALUES (?)', ['out']);
    await assert.rejects(bad);
    await other;
    assert.deepEqual((await db.getAllAsync<{ v: string }>('SELECT v FROM t', [])).map((r) => r.v), ['out']);
  });
});

/* ------------------------------ chat list, unread, history ------------------------------ */
describe('Unread, history and calls', () => {
  it('the first message from someone new counts and is announced (35)', async () => {
    const w = world();
    const a = phone(w, 'a');
    const b = phone(w, 'b');
    await a.online();
    await b.online();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    await a.live.reloadChats();
    a.send('ab', 'hi, new here');
    await until('chat', () => b.state.chats.length === 1);
    await until('announced', () => b.incoming.length === 1);
    assert.equal(b.state.chats[0].unread, 1);
  });

  it('the first message is counted once, also while the chat list is loading (35)', async () => {
    const w = world();
    const a = phone(w, 'a');
    const b = phone(w, 'b');
    await a.online();
    await b.online();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    await a.live.reloadChats();
    let counted = 0;
    // the list is asked for again exactly when the message is being counted
    b.sql.fail = (sql) => { if (/INTO local_chats/.test(sql) && !counted++) void b.live.reloadChats(); return false; };
    const reads = b.sql.getAllAsync.bind(b.sql);
    b.sql.getAllAsync = (async (sql: string, p: (string | number | null)[]) => { const r = await reads(sql, p); if (/SELECT chat_id, unread/.test(sql)) await sleep(20); return r; }) as typeof b.sql.getAllAsync;
    const lists = setInterval(() => void b.live.reloadChats(), 3);
    a.send('ab', 'hi');
    await until('announced', () => b.incoming.length === 1).finally(() => clearInterval(lists));
    await sleep(60);
    assert.ok(counted);
    assert.equal(b.state.chats[0].unread, 1);
    await b.persister.flush();
    assert.equal((await b.db.unreadMap()).ab, 1);
  });

  it('pinning keeps the unread badge (36); opening a chat marked unread tells the server (37)', async () => {
    const { w, a, b } = await pair();
    a.send('ab', 'one');
    await until('unread', () => b.state.chats[0].unread === 1);
    await b.live.chatAction(['ab'], 'pin');
    assert.equal(b.state.chats[0].unread, 1);
    b.dispatch({ type: 'MARK_CHATS', ids: ['ab'], read: true });
    b.dispatch({ type: 'MARK_CHATS', ids: ['ab'], read: false });
    b.live.markRead('ab');
    await until('told', () => w.requests.some((r) => r.from === 'b' && r.path === '/chats/actions' && (r.body as { action: string }).action === 'read'));
  });

  it('every unread message gets its blue ticks: not loaded, out of order, more than 500 (38, 87)', async () => {
    const { a, b } = await pair();
    const mk = (i: number): Message => ({ id: `x${i}`, chatId: 'ab', senderId: 'a', kind: 'text', text: `t${i}`, createdAt: 1000 + i, server: true });
    await b.db.upsert(Array.from({ length: 620 }, (_, i) => mk(i)));
    b.live.markRead('ab');
    await until('all handled', async () => !(await b.db.withoutReadReceipt('ab')).length);
    await b.db.upsert([mk(-5)]); // arrives later, but is older
    assert.equal((await b.db.withoutReadReceipt('ab')).length, 1);
    assert.ok(a);
  });

  it('read while receipts are off: turning them on later sends nothing old (126)', async () => {
    const { a, b } = await pair();
    b.dispatch({ type: 'SET_SETTING', key: 'readReceipts', value: false });
    const quiet = a.send('ab', 'read in private');
    await until('arrived', () => b.msgs('ab').length === 1);
    await b.persister.flush();
    b.live.markRead('ab');
    await until('handled', async () => !(await b.db.withoutReadReceipt('ab')).length);
    b.dispatch({ type: 'SET_SETTING', key: 'readReceipts', value: true });
    const open1 = a.send('ab', 'read in the open');
    await until('arrived', () => b.msgs('ab').length === 2);
    b.live.markRead('ab');
    await until('blue ticks', () => a.msg('ab', open1.id)?.status === 'read');
    assert.notEqual(a.msg('ab', quiet.id)?.status, 'read');
  });

  it('a message that waited through a restart still gets its blue ticks (87)', async () => {
    const { w, a, b } = await pair();
    const m = a.send('ab', 'read me tomorrow');
    await until('arrived', () => b.msgs('ab').length === 1);
    await b.persister.flush();
    b.stop();
    const again = phone(w, 'b', { kv: b.kv, sql: b.sql });
    await again.online();
    again.live.markRead('ab');
    await until('blue ticks', () => a.msg('ab', m.id)?.status === 'read');
  });

  it('history from before the update isn’t reported as read again (126)', async () => {
    const raw = sqlite();
    raw.raw.exec(`CREATE TABLE local_messages (owner TEXT NOT NULL, chat_id TEXT NOT NULL, id TEXT NOT NULL, sender_id TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT,
      starred INTEGER NOT NULL DEFAULT 0, search TEXT, data TEXT NOT NULL, expires_at INTEGER, PRIMARY KEY (owner, chat_id, id));
      CREATE TABLE local_chats (owner TEXT NOT NULL, chat_id TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (owner, chat_id));
      INSERT INTO local_chats VALUES ('b', 'ab', 2, 0);`);
    for (let i = 0; i < 5; i++) raw.raw.prepare('INSERT INTO local_messages (owner, chat_id, id, sender_id, created_at, data) VALUES (?, ?, ?, ?, ?, ?)').run('b', 'ab', `m${i}`, 'a', i, '{}');
    const db = createMessageDb(raw);
    db.setOwner('b');
    assert.deepEqual((await db.withoutReadReceipt('ab')).map((m) => m.id), ['m4', 'm3']);
  });

  it('search, media and "load until" use the whole history on the phone', async () => {
    const { b } = await pair();
    const t = Date.now() - 1_000_000;
    const list = Array.from({ length: 300 }, (_, i): Message => ({ id: `h${i}`, chatId: 'ab', senderId: 'a', kind: 'text', text: i === 3 ? '100% mango' : i === 4 ? 'see https://x.test/a' : `line ${i}`, createdAt: t + Math.floor(i / 2), server: true }));
    list[5] = { ...list[5], kind: 'image', text: undefined, media: { mimeType: 'image/jpeg', localUri: 'file:///x.jpg' } };
    await b.db.upsert(list);
    await b.live.loadMessages('ab');
    assert.equal(b.msgs('ab').length, 100);
    assert.deepEqual((await b.live.searchChat('ab', '0% MANGO')).map((m) => m.id), ['h3']);
    assert.deepEqual((await b.live.chatMedia('ab')).map((m) => m.id), ['h5', 'h4']);
    assert.equal(await b.live.loadUntil('ab', 'h40'), true);
    assert.ok(b.msg('ab', 'h40'));
    assert.equal(b.msgs('ab').length, 290);
    await b.live.loadOlder('ab');
    assert.deepEqual(new Set(b.msgs('ab').map((m) => m.id)).size, 300);
    assert.equal(await b.live.loadUntil('ab', 'nope'), false);
  });

  it('a jump very far back is refused instead of loading thousands of messages', async () => {
    const { b } = await pair();
    const t = Date.now() - 1_000_000;
    await b.db.upsert(Array.from({ length: 1700 }, (_, i): Message => ({ id: `h${i}`, chatId: 'ab', senderId: 'a', kind: 'text', text: `line ${i}`, createdAt: t + i, server: true })));
    await b.live.loadMessages('ab');
    assert.equal(await b.live.loadUntil('ab', 'h10'), 'too_far');
    assert.equal(b.msgs('ab').length, 100);
    assert.equal(await b.live.loadUntil('ab', 'h300'), true);
    const ids = b.msgs('ab').map((m) => m.id);
    assert.deepEqual(ids, Array.from({ length: 1430 }, (_, i) => `h${i + 270}`), 'no gap up to the newest message');
  });

  it('one failed chat list doesn’t hold up waiting messages (41)', async () => {
    const { w, a, b } = await pair();
    b.offline();
    a.send('ab', 'while away');
    await sleep(40);
    let fails = 2;
    w.http = (from, path) => { if (from === 'b' && path === '/chats' && fails-- > 0) throw new ApiError(500, 'internal', 'Oops'); return undefined; };
    await b.online();
    await until('arrived', () => b.msgs('ab').some((m) => m.text === 'while away'));
    await until('list loaded in the end', () => fails < 0);
  });

  it('group notices that came while offline appear (107)', async () => {
    const { w, b } = await pair();
    b.offline();
    await sleep(5);
    w.notices.push({ id: 'n1', chatId: 'ab', senderId: 'a', clientMessageId: null, kind: 'system', text: 'added Priya', media: null, forwarded: false, createdAt: new Date().toISOString(), editedAt: null, deleted: false, expiresAt: null, replyTo: null, statusReply: null, reactions: [], starred: false });
    await b.online();
    await until('saved', async () => (await b.db.page('ab')).messages.some((m) => m.id === 'n1'));
  });

  it('a call that ended while offline leaves the screen; an answered one is connected (93)', async () => {
    const { w, a } = await pair();
    const call = { personId: 'b', media: 'voice' as const, startedAt: 1, callId: 'c1', phase: 'calling' as const, outgoing: true };
    a.dispatch({ type: 'SET_CALL', call });
    w.call = { callId: 'c1', state: 'ongoing' };
    a.offline();
    await a.online();
    await until('connected', () => a.state.activeCall?.phase === 'connected');
    a.dispatch({ type: 'SET_INCOMING_CALL', call: { callId: 'old', personId: 'b', chatId: 'ab', media: 'voice' } });
    w.call = null;
    a.offline();
    await a.online();
    await until('cleared', () => !a.state.activeCall && !a.state.incomingCall);
    // an older server doesn't know the question: nothing changes
    a.dispatch({ type: 'SET_CALL', call });
    w.http = (_f, path) => { if (path === '/calls/current') throw new ApiError(404, 'route_not_found', 'Not found'); return undefined; };
    a.offline();
    await a.online();
    assert.equal(a.state.activeCall?.callId, 'c1');
  });

  it('a status posted twice after a lost answer carries the same id (59); a refused delete says so (69)', async () => {
    const { w, a } = await pair();
    let lost = true;
    w.http = (_f, path, body) => {
      if (path === '/statuses' && body && lost) { lost = false; throw new ApiError(0, 'network', 'offline'); }
      if (path === '/statuses/s9') throw new ApiError(403, 'forbidden', 'Not yours');
      return undefined;
    };
    assert.equal(await a.live.postStatus({ kind: 'text', text: 'hey', background: 'x' }), true);
    const posts = () => w.requests.filter((r) => r.path === '/statuses' && r.body).map((r) => (r.body as { clientId: string }).clientId);
    await until('posted again', () => posts().length === 2);
    assert.ok(posts()[0]);
    assert.equal(posts()[0], posts()[1]);
    assert.equal(await a.live.deleteStatus('s9'), false);
    assert.equal(await a.live.deleteStatus('s1'), true);
  });
});

/* ------------------------------ connection ------------------------------ */
describe('The connection comes back by itself', () => {
  it('after the server itself refused it; the app coming to the front doesn’t wait (10)', async () => {
    type Next = (e?: Error & { data?: unknown }) => void;
    const { Server } = createRequire(import.meta.url)('../../backend/node_modules/socket.io') as { Server: new (s: unknown) => { use: (fn: (s: unknown, next: Next) => void) => void; close: () => void } };
    const http = createServer();
    const io = new Server(http);
    let tries = 0;
    let refuse = 1;
    let auth: unknown;
    io.use((s, next) => { auth = (s as { handshake: { auth: unknown } }).handshake.auth; tries++; next(refuse-- > 0 ? Object.assign(new Error('internal'), { data: { code: 'internal' } }) : undefined); });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    const m = createSocketManager(`http://127.0.0.1:${(http.address() as AddressInfo).port}`, { getAccessToken: async () => 't', refresh: async () => 't', endSession: async () => {} } as never);
    try {
      const s = m.connect();
      await until('connected after a refusal', () => s.connected, 15_000);
      assert.equal(tries, 2);
      assert.deepEqual(auth, { token: 't', caps: ['slow_mode'] });
      s.disconnect(); // switched off on purpose: stays off
      m.wake();
      await sleep(50);
      assert.equal(s.connected, false);
      refuse = 3;
      s.connect();
      await until('refused again', () => tries === 3, 15_000);
      await sleep(30);
      refuse = 0;
      m.wake();
      await until('woken', () => s.connected, 900); // the planned try is a second away
    } finally {
      m.close();
      io.close();
    }
  });
});

/* ------------------------------ files ------------------------------ */
describe('Files on the phone', () => {
  function store() {
    const files = new Map<string, number>();
    const fsx = {
      rootUri: 'file:///app/PingUp/', ensureFolders: async () => { folders++; }, uriOf: (r: string) => `file:///app/PingUp/${r}`,
      copyIn: async (_s: string, r: string) => { files.set(r, 1); return { size: 1 }; }, download: async (_u: string, r: string) => { files.set(r, 1); return { size: 1 }; },
      remove: async (r: string) => { files.delete(r); }, exists: (r: string) => files.has(r), list: () => [],
    } as unknown as FileStore;
    let folders = 0;
    return { files, media: createMediaStore({ files: fsx, catalog: createCatalog(sqlite()) }), get folders() { return folders; } };
  }

  it('clearing a chat removes its files, except starred ones and other chats’ (105)', async () => {
    const s = store();
    const get = (id: string, chatId: string) => s.media.ensureReceived({ messageId: id, chatId, url: `https://x.test/${id}`, mimeType: 'image/jpeg' });
    const first = await get('m1', 'c');
    await get('m2', 'c');
    await get('m3', 'other');
    // forwarded to another chat: that message has its own file
    const copy = await s.media.saveSent({ clientId: 'f1', chatId: 'other', localUri: first!, mimeType: 'image/jpeg' });
    assert.notEqual(copy, first);
    assert.equal(await s.media.removeForChat('c', [{ id: 'm2' }]), 1);
    assert.equal(s.media.localUri({ id: 'm1' }), undefined);
    for (const id of ['m2', 'm3']) assert.ok(s.media.localUri({ id }), id);
    assert.equal(s.files.size, 3);
  });

  it('after "log out and clear" the folders are back and nothing old is remembered (102)', async () => {
    const s = store();
    await s.media.ensureReceived({ messageId: 'm1', chatId: 'c', url: 'https://x.test/1', mimeType: 'image/jpeg' });
    const before = s.folders;
    await s.media.reset();
    assert.equal(s.folders, before + 1);
    assert.equal(s.media.localUri({ id: 'm1' }), undefined);
  });

  it('an opened view-once photo is never downloaded again (125)', async () => {
    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    const asked: string[] = [];
    const media = { ensureReceived: async (i: { messageId: string }) => { asked.push(i.messageId); return undefined; }, localUri: () => undefined } as unknown as LiveDeps['media'];
    const b = phone(w, 'b', undefined, { media });
    await b.online();
    const photo = (id: string, over: Partial<Message>): Message => ({ id, chatId: 'ab', senderId: 'a', kind: 'image', viewOnce: true, createdAt: 1, server: true, media: { mimeType: 'image/jpeg', url: 'https://x.test/1', enc: { key: 'k', iv: 'i', sha256: 's' } }, ...over });
    await b.db.upsert([photo('new', {}), photo('opened', { opened: true })]);
    await b.live.loadMessages('ab');
    assert.deepEqual(asked, ['new']);
  });
});

/* ------------------------------ edit history, keep in chat, @everyone, security notices ------------------------------ */
describe('Message features over E2EE', () => {
  it('an edit keeps the earlier version on both phones', async () => {
    const { a, b } = await pair();
    const m = a.send('ab', 'v1');
    await until('sent', () => a.msg('ab', m.id)?.server && b.msg('ab', m.id));
    a.dispatch({ type: 'EDIT', chatId: 'ab', id: m.id, text: 'v2', at: Date.now() });
    void a.live.edit('ab', m.id, 'v2');
    await until('edited there', () => b.msg('ab', m.id)?.text === 'v2');
    assert.deepEqual(b.msg('ab', m.id)?.editHistory?.map((v) => v.text), ['v1']);
    assert.deepEqual(a.msg('ab', m.id)?.editHistory?.map((v) => v.text), ['v1']);
    assert.deepEqual((await b.db.get('ab', m.id))?.editHistory?.map((v) => v.text), ['v1'], 'saved on the phone');
  });

  it('keep in chat syncs both ways; only the keeper may unkeep in a 1-to-1', async () => {
    const { a, b } = await pair({ timer: 86_400 });
    const m = a.send('ab', 'remember this');
    await until('arrived', () => b.msg('ab', m.id) && a.msg('ab', m.id)?.server);
    assert.equal(await b.live.keep('ab', m.id, true), true);
    await until('kept there', () => a.msg('ab', m.id)?.kept);
    assert.equal(a.msg('ab', m.id)?.kept?.by, 'b');
    assert.equal(a.msg('ab', m.id)?.expiresAt, undefined);
    assert.equal(await a.live.keep('ab', m.id, false), false, 'a didn’t keep it');
    assert.equal(await b.live.keep('ab', m.id, false), true);
    await until('unkept there', () => !a.msg('ab', m.id)?.kept);
    assert.equal(a.msg('ab', m.id)?.expiresAt, m.createdAt + 86_400_000);
  });

  it('@everyone counts only from an admin, checked on the receiving phone', async () => {
    const w = world();
    w.rooms.push({ id: 'g1', type: 'group', members: ['a', 'b', 'c'], admins: ['a'] });
    const [a, b, c] = [phone(w, 'a'), phone(w, 'b'), phone(w, 'c')];
    await a.online(); await b.online(); await c.online();
    a.dispatch({ type: 'UPDATE_CHAT', chatId: 'g1', patch: { adminIds: ['me'], memberIds: ['me', 'b', 'c'] } });
    const fromAdmin = a.send('g1', 'hey @everyone', { everyone: true });
    await until('admin’s arrived', () => c.msg('g1', fromAdmin.id));
    assert.equal(c.msg('g1', fromAdmin.id)?.everyone, true);
    await until('announced', () => c.incoming.some((e) => e.message.id === fromAdmin.id));
    // b's app wrongly believes it's an admin: c asks the server and ignores the flag
    b.dispatch({ type: 'UPDATE_CHAT', chatId: 'g1', patch: { adminIds: ['me'], memberIds: ['me', 'a', 'c'] } });
    const fake = b.send('g1', '@everyone look', { everyone: true });
    await until('fake arrived', () => c.msg('g1', fake.id));
    assert.equal(c.msg('g1', fake.id)?.everyone, undefined);
  });

  it('a security code change shows one notice per key change, however often it is reported', async () => {
    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    let hooks: { onIdentityChanged: (e: { userId: string; previous: string; current: string }) => void } | undefined;
    const db = createMessageDb(withBatch(sqlite()));
    const e2ee = createE2ee({ kv: memoryKV(), keys: w.keys('a'), myId: () => 'a' });
    const a = phone(w, 'a', undefined, { secure: { open: async (_id, h) => { hooks = h; return { e2ee, db }; }, files: { read: async () => new Uint8Array(1), writeTemp: async (_b, n) => n, remove: async () => {} } } });
    await a.online();
    const notices = () => (a.state.messages.ab ?? []).filter((m) => m.notice === 'security_code_changed');
    hooks!.onIdentityChanged({ userId: 'b', previous: 'K0', current: 'K1+/=' });
    hooks!.onIdentityChanged({ userId: 'b', previous: 'K0', current: 'K1+/=' });
    await until('notice', () => notices().length === 1);
    await sleep(40);
    assert.equal(notices().length, 1);
    assert.match(notices()[0].text ?? '', /b’s security code changed\. Tap to verify\./);
    assert.equal(notices()[0].noticeFor, 'b');
    hooks!.onIdentityChanged({ userId: 'b', previous: 'K1+/=', current: 'K2' });
    await until('second key', () => notices().length === 2);
  });
});

/* ------------------------------ final review ------------------------------ */
describe('Final review: older apps and servers, sign-out, waiting work', () => {
  const contact = { name: 'Asha', phones: [{ number: '+919876543210' }] };
  const file = { localUri: 'file:///x.pdf', mimeType: 'application/pdf', fileName: 'x.pdf' };
  const uploading = (w: World, over: Partial<LiveDeps> = {}) => {
    const real = globalThis.fetch;
    const tickets: unknown[] = [];
    w.http = (_f, path, body) => {
      if (path !== '/media/upload-url') return undefined;
      tickets.push(body);
      return { provider: 'local', method: 'PUT', uploadUrl: 'http://up.test/x', headers: {}, key: `k${tickets.length}`, publicUrl: `https://x.test/${tickets.length}` };
    };
    globalThis.fetch = (async () => new Response('')) as typeof fetch;
    return { tickets, extra: { readFile: async () => new Blob(['x']), ...over }, done: () => { globalThis.fetch = real; } };
  };

  it('contacts and locations are cards only once every app can read them (1)', async () => {
    for (const minimum of [null, undefined, '1.0.9', 'soon', '']) assert.equal(peersCanRead({ minimum: minimum as string | null }), false, String(minimum));
    assert.equal(peersCanRead(null), false);
    for (const minimum of ['1.1.0', '1.2.0', '2.0.0']) assert.equal(peersCanRead({ minimum }), true, minimum);

    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    let can = false;
    const a = phone(w, 'a', undefined, { peersCanRead: () => can });
    const b = phone(w, 'b');
    await a.online(); await b.online();
    const m = a.send('ab', '', { kind: 'contact', text: undefined, contact });
    const l = a.send('ab', '', { kind: 'location', text: undefined, location: { lat: 1, lng: 2 } });
    await until('both arrived', () => b.msg('ab', m.id) && b.msg('ab', l.id) && a.msg('ab', l.id)?.server);
    for (const p of [a, b]) {
      assert.equal(p.msg('ab', m.id)?.kind, 'text');
      assert.equal(p.msg('ab', m.id)?.text, 'Contact: Asha\n+919876543210');
      assert.equal(p.msg('ab', m.id)?.contact, undefined);
      assert.match(p.msg('ab', l.id)?.text ?? '', /^Location: https/);
    }
    await until('saved as sent', async () => (await a.db.get('ab', m.id))?.kind === 'text');
    can = true;
    const card = a.send('ab', '', { kind: 'contact', text: undefined, contact });
    await until('card arrived', () => b.msg('ab', card.id));
    assert.deepEqual(b.msg('ab', card.id)?.contact, contact);
  });

  it('a file up to the storage limit is one file, so older apps can open it (1)', () => {
    assert.equal(splitBlob(new Uint8Array(MEDIA_SINGLE_BYTES)).length, 1);
    assert.equal(splitBlob(new Uint8Array(MEDIA_SINGLE_BYTES + 1)).length, 2);
  });

  it('a kind from a newer app shows a line instead of being lost; a broken one is still dropped (1)', async () => {
    const base = { t: 'msg', chatId: 'ab', id: 'x1', at: Date.now() };
    assert.equal(parsePayload(JSON.stringify({ ...base, kind: 'sticker<' })), null);
    assert.equal(parsePayload(JSON.stringify({ ...base, kind: 7 })), null);
    assert.equal(parsePayload(JSON.stringify({ ...base, id: 'no good', kind: 'sticker' })), null);
    const { w, a, b } = await pair();
    const env = await a.e2ee.encryptDirect('b', { ...base, kind: 'sticker', ttl: 86_400 } as unknown as Payload);
    await w.emit('a', 'relay:send', { chatId: 'ab', messageId: 'x1', envelopes: [env] });
    await until('shown', () => b.msg('ab', 'x1'));
    assert.equal(b.msg('ab', 'x1')?.text, UNKNOWN_KIND_TEXT);
    assert.equal(b.msg('ab', 'x1')?.expiresAt, base.at + 86_400_000);
    assert.equal(b.state.chats[0].unread, 1);
  });

  it('slow mode: the file is uploaded once, the message goes once, and a deleted one not at all (2)', async () => {
    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    const up = uploading(w);
    try {
      const a = phone(w, 'a', undefined, up.extra);
      const b = phone(w, 'b');
      await a.online(); await b.online();
      let refuse = true;
      let tries = 0;
      const wait: Answer = { ok: false, error: { code: 'slow_mode', message: 'wait', details: { retryAfter: 0.05 } } as never };
      w.relay = (from, p) => { if (from !== 'a' || p.control) return undefined; tries++; return refuse ? wait : undefined; };
      const m = a.send('ab', '', { kind: 'document', text: undefined, media: file });
      await until('refused', () => tries === 1);
      await until('refused again by itself', () => tries === 2);
      assert.equal(up.tickets.length, 1);
      a.live.flushOutbox();
      await until('and by a flush', () => tries === 3);
      refuse = false;
      await until('arrived', () => b.msg('ab', m.id));
      await sleep(500);
      assert.equal(up.tickets.length, 1);
      assert.equal(tries, 4);
      refuse = true;
      const gone = a.send('ab', 'never mind');
      await until('refused', () => tries === 5);
      a.dispatch({ type: 'DELETE', chatId: 'ab', id: gone.id, forEveryone: false });
      refuse = false;
      await sleep(500);
      assert.equal(tries, 5);
      assert.notEqual(slowMode.lastSent('ab'), undefined);
      a.stop();
      assert.equal(slowMode.lastSent('ab'), undefined, 'the next account has no countdown (8)');
    } finally { up.done(); }
  });

  /** one app in which a signs out and c signs in */
  function shared(w: World, extra: Partial<LiveDeps> = {}) {
    let who = 'a';
    let socket = Object.assign(new EventEmitter(), { connected: true });
    let created!: (s: never) => void;
    let closed!: () => void;
    const dbs: Record<string, ReturnType<typeof createMessageDb>> = {};
    const p = phone(w, 'a', undefined, {
      api: { request: (path: string, init?: object) => w.request(who, path, init), currentUserId: async () => who } as unknown as ApiClient,
      sockets: {
        connect: () => socket as never, get: () => socket as never,
        emitWithAck: ((event: string, x: Record<string, unknown>) => w.emit(who, event, structuredClone(x))) as never,
        onLifecycle: (c, e) => { created = c as never; closed = e; w.phones.set(who, socket); c(socket as never); return () => {}; },
      },
      secure: {
        open: async (id) => ({ e2ee: createE2ee({ kv: memoryKV(), keys: w.keys(id), myId: () => id }), db: (dbs[id] ??= createMessageDb(withBatch(sqlite()))) }),
        files: { read: async () => new Uint8Array(10), writeTemp: async (_b, n) => n, remove: async () => {} },
      },
      ...extra,
    });
    return Object.assign(p, {
      dbs,
      switchTo(next: string) {
        socket.connected = false;
        closed();
        who = next;
        socket = Object.assign(new EventEmitter(), { connected: true });
        w.phones.set(next, socket);
        created(socket as never);
      },
    });
  }
  const rooms = (w: World) => w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] }, { id: 'cb', type: 'direct', members: ['c', 'b'] });

  it('a message on its way at sign-out is never sent as the next account (3)', async () => {
    const w = world();
    rooms(w);
    let release!: () => void;
    const up = uploading(w, { readFile: async () => { await new Promise<void>((r) => { release = r; }); return new Blob(['x']); } });
    try {
      const p = shared(w, up.extra);
      const b = phone(w, 'b');
      await b.online();
      await until('a is in', () => p.state.chats.some((c) => c.id === 'ab'));
      p.send('ab', '', { kind: 'document', text: undefined, media: file });
      await until('reading the file', () => release);
      p.switchTo('c');
      await until('c is in', () => p.state.chats.some((c) => c.id === 'cb'));
      release();
      await sleep(120);
      assert.equal(up.tickets.length, 0);
      assert.equal(w.sent.filter((s) => s.from !== 'b').length, 0);
      assert.deepEqual(p.state.chats.map((c) => c.id), ['cb']);
      assert.deepEqual(p.toasts, []);
      const m = p.send('cb', 'hello from c');
      await until('c can send', () => b.msg('cb', m.id));
      assert.equal(b.msg('cb', m.id)?.senderId, 'c');
    } finally { up.done(); }
  });

  it('a text being encrypted at sign-out is never sent as the next account (3)', async () => {
    const w = world();
    rooms(w);
    let release: (() => void) | undefined;
    const real = w.keys;
    w.keys = (id) => ({ ...real(id), fetchBundle: async (u) => { if (id === 'a') await new Promise<void>((r) => { release = r; }); return real(id).fetchBundle(u); } });
    const p = shared(w);
    const b = phone(w, 'b');
    await b.online();
    await until('a is in', () => p.state.chats.some((c) => c.id === 'ab'));
    p.send('ab', 'secret of a');
    await until('fetching keys', () => release);
    p.switchTo('c');
    await until('c is in', () => p.state.chats.some((c) => c.id === 'cb'));
    release!();
    await sleep(120);
    assert.equal(w.sent.filter((s) => s.from !== 'b').length, 0);
  });

  it('an answer for the previous account is not shown, saved or acted on (3)', async () => {
    const w = world();
    rooms(w);
    let release: (() => void) | undefined;
    let hold = false;
    w.http = async (from, path) => {
      if (from !== 'a' || path !== '/chats' || !hold) return undefined;
      await new Promise<void>((r) => { release = r; });
      return undefined;
    };
    const p = shared(w);
    await until('a is in', () => p.state.chats.some((c) => c.id === 'ab'));
    hold = true;
    void Promise.resolve(p.live.reloadChats()).catch(() => {});
    await until('asked', () => release);
    p.switchTo('c');
    await until('c is in', () => p.state.chats.some((c) => c.id === 'cb'));
    release!();
    await sleep(80);
    assert.deepEqual(p.state.chats.map((c) => c.id), ['cb']);
    const saved = JSON.parse((await p.dbs.c.loadSnapshot('chats'))!.data) as { id: string }[];
    assert.deepEqual(saved.map((c) => c.id), ['cb']);
  });

  it('a reaction made while another one is being saved stays, and so does the other (6)', async () => {
    const { a, b } = await pair();
    const m = a.send('ab', 'hi');
    await until('there', () => b.msg('ab', m.id) && a.msg('ab', m.id)?.server);
    await sleep(50);
    const names = (x: Message | null | undefined) => (x?.reactions ?? []).flatMap((r) => r.userIds).sort();
    let armed = true;
    a.sql.fail = (sql) => {
      if (armed && /INSERT INTO local_messages/.test(sql)) {
        armed = false;
        a.dispatch({ type: 'REACT', chatId: 'ab', id: m.id, emoji: '👍' });
      }
      return false;
    };
    void b.live.react('ab', m.id, '👍', undefined);
    await until('both', () => names(a.msg('ab', m.id)).length === 2);
    assert.equal(armed, false);
    await sleep(30);
    assert.deepEqual(names(a.msg('ab', m.id)), ['b', 'me']);
    assert.deepEqual(names(await a.db.get('ab', m.id)), ['b', 'me']);
  });

  it('a message whose group check failed is applied later, with its edit after it (5)', async () => {
    const w = world();
    w.rooms.push({ id: 'g1', type: 'group', members: ['a', 'b'], admins: ['a'], adminOnly: true });
    const [a, b] = [phone(w, 'a'), phone(w, 'b')];
    await a.online(); await b.online();
    a.dispatch({ type: 'UPDATE_CHAT', chatId: 'g1', patch: { memberIds: ['me', 'b'], adminIds: ['me'] } });
    await sleep(50);
    b.dispatch({ type: 'UPDATE_CHAT', chatId: 'g1', patch: { adminOnlyMessages: true, adminIds: [] } });
    let down = true;
    w.http = (from, path) => { if (from === 'b' && path === '/groups/g1' && down) throw new ApiError(503, 'internal', 'down'); return undefined; };
    const m = a.send('g1', 'v1');
    await until('sent', () => a.msg('g1', m.id)?.server);
    void a.live.edit('g1', m.id, 'v2');
    await until('both opened there', async () => (await b.db.inbox()).length === 2);
    assert.equal(b.msg('g1', m.id), undefined);
    down = false;
    await until('applied without a reconnect', () => b.msg('g1', m.id)?.text === 'v2');
    assert.equal((await b.db.inbox()).length, 0);
  });

  it('a live notice does not hide the ones still to be fetched (7)', async () => {
    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    const b = phone(w, 'b');
    await b.online();
    await until('marker', () => b.db.loadSnapshot('sync'));
    const since = () => b.db.loadSnapshot('sync').then((r) => (JSON.parse(r!.data) as { since: string }).since);
    b.offline();
    const before = await since();
    let failing = true;
    w.http = (_f, path) => { if (path === '/sync' && failing) throw new ApiError(503, 'internal', 'down'); return undefined; };
    const note = (id: string) => ({ id, chatId: 'ab', senderId: 'a', clientMessageId: null, kind: 'system', text: id, media: null, forwarded: false, createdAt: new Date().toISOString(), editedAt: null, deleted: false, expiresAt: null, replyTo: null, statusReply: null, reactions: [], starred: false }) as unknown as MessageDTO;
    w.notices.push(note('missed'));
    await sleep(5);
    await b.online();
    const live = note('live');
    w.notices.push(live);
    b.socket.emit('message:new', live);
    await sleep(60);
    assert.equal(await since(), before);
    failing = false;
    await until('the missed one is here', async () => (await b.db.get('ab', 'missed')) ?? b.msg('ab', 'missed'));
  });

  it('a file deleted while it downloads does not come back (4)', async () => {
    let release!: () => void;
    let asked = false;
    const files = new Set<string>();
    const fsx = {
      rootUri: 'file:///PingUp/', ensureFolders: async () => {}, uriOf: (r: string) => `file:///PingUp/${r}`, copyIn: async () => ({ size: 1 }), moveIn: async () => ({ size: 1 }),
      download: async (_u: string, r: string) => { asked = true; await new Promise<void>((x) => { release = x; }); files.add(r); return { size: 1 }; },
      remove: async (r: string) => { files.delete(r); }, rename: async () => {}, exists: (r: string) => files.has(r), list: () => [],
    } as unknown as FileStore;
    const acked: string[] = [];
    const media = createMediaStore({ files: fsx, catalog: createCatalog(sqlite()), ack: (id) => acked.push(id) });
    for (const remove of [() => media.removeForMessages([{ id: 'm1' }]), () => media.removeForMessage('m1')]) {
      asked = false;
      const got = media.ensureReceived({ messageId: 'm1', chatId: 'c', url: 'https://x.test/1', mimeType: 'image/jpeg' });
      await until('started', () => asked);
      await remove();
      release();
      assert.equal(await got, undefined);
      assert.equal(files.size, 0);
    }
    assert.deepEqual(acked, []);
  });

  it('a received photo deleted meanwhile is not copied to the gallery (4)', async () => {
    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    const up = uploading(w);
    try {
      let release: (() => void) | undefined;
      const gallery: string[] = [];
      const removed: string[] = [];
      const media = {
        ensureReceived: () => new Promise<string>((r) => { release = () => r('file:///got.jpg'); }), localUri: () => undefined, cancelReceive: () => {},
        removeForMessage: async () => true, removeForMessages: async (r: { id: string }[]) => { removed.push(...r.map((x) => x.id)); return 1; },
      } as unknown as LiveDeps['media'];
      const a = phone(w, 'a', undefined, up.extra);
      const b = phone(w, 'b', undefined, { media, onMediaReceived: (m) => gallery.push(m.id) });
      await a.online(); await b.online();
      const m = a.send('ab', '', { kind: 'image', text: undefined, media: { localUri: 'file:///p.jpg', mimeType: 'image/jpeg' } });
      await until('downloading', () => release);
      void a.live.deleteMessage('ab', a.msg('ab', m.id)!, true);
      await until('deleted there', () => b.msg('ab', m.id)?.deleted);
      removed.length = 0;
      release!();
      await until('thrown away', () => removed.includes(m.id));
      assert.deepEqual(gallery, []);
    } finally { up.done(); }
  });

  it('today’s server: @everyone goes out without the notification, a new font in the usual one, scheduling says why not (9)', async () => {
    const w = world();
    w.rooms.push({ id: 'g1', type: 'group', members: ['a', 'b'], admins: ['a'] });
    const [a, b] = [phone(w, 'a'), phone(w, 'b')];
    await a.online(); await b.online();
    a.dispatch({ type: 'UPDATE_CHAT', chatId: 'g1', patch: { adminIds: ['me'], memberIds: ['me', 'b'] } });
    let asked = 0;
    w.relay = (_f, p) => { if ((p.notify as { kind?: string } | undefined)?.kind !== 'everyone') return undefined; asked++; return no('validation_failed', 'Some fields are invalid'); };
    const m = a.send('g1', 'hey @everyone', { everyone: true });
    await until('arrived', () => b.msg('g1', m.id));
    assert.equal(asked, 1);
    assert.equal(a.msg('g1', m.id)?.failed, undefined);

    const fonts: unknown[] = [];
    w.http = (_f, path, body) => {
      if (path === '/statuses/scheduled') throw new ApiError(404, 'route_not_found', 'No route');
      if (path === '/statuses' && body) {
        const { font } = body as { font?: string };
        fonts.push(font);
        if (font === 'script') throw new ApiError(400, 'validation_failed', 'Some fields are invalid');
      }
      return undefined;
    };
    assert.equal(await a.live.postStatus({ kind: 'text', text: 'hi', background: '#112233', font: 'script' }), true);
    assert.deepEqual(fonts, ['script', undefined]);
    assert.equal(await a.live.postStatus({ kind: 'text', text: 'later', background: '#112233', scheduleAt: Date.now() + 3_600_000 }), false);
    assert.match(a.toasts.at(-1)!, /Scheduled statuses aren’t available yet/);
  });

  it('after a restart the call this phone was in is ended, one on another device is not (11)', async () => {
    const w = world();
    w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
    const a = phone(w, 'a');
    await a.online();
    const ended = () => w.events.filter((e) => e.event === 'call:end').map((e) => e.p.callId);
    w.call = { callId: 'other', state: 'ongoing' };
    a.offline(); await a.online();
    await sleep(40);
    assert.deepEqual(ended(), []);
    a.dispatch({ type: 'SET_INCOMING_CALL', call: { callId: 'mine', personId: 'b', media: 'voice' } } as never);
    await a.live.acceptCall('mine');
    w.call = { callId: 'mine', state: 'ongoing' };
    await until('remembered', async () => (await a.db.loadSnapshot('call'))?.data.includes('mine'));
    a.offline(); await a.online();
    await sleep(40);
    assert.deepEqual(ended(), [], 'still on screen here');
    a.stop();
    const again = phone(w, 'a', { kv: a.kv, sql: a.sql });
    await again.online();
    await until('ended', () => ended().includes('mine'));
    assert.equal(ended().length, 1);
    // answered here once, but the call going on now is another device's
    again.dispatch({ type: 'SET_INCOMING_CALL', call: { callId: 'mine2', personId: 'b', media: 'voice' } } as never);
    await again.live.acceptCall('mine2');
    await until('remembered', async () => (await a.db.loadSnapshot('call'))?.data.includes('mine2'));
    again.stop();
    w.call = { callId: 'elsewhere', state: 'ongoing' };
    await phone(w, 'a', { kv: a.kv, sql: a.sql }).online();
    await sleep(60);
    assert.equal(ended().length, 1);
  });
});

/* ------------------------------ receiver-side group rules (bug hunt 2026-12-24) ------------------------------ */
describe('Group rules are checked on every phone', () => {
  const groupPhones = async (room: Room) => {
    const w = world();
    w.rooms.push(room);
    const [a, b, c] = [phone(w, 'a'), phone(w, 'b'), phone(w, 'c')];
    await a.online(); await b.online(); await c.online();
    for (const p of [a, b, c]) {
      p.dispatch({ type: 'UPDATE_CHAT', chatId: room.id, patch: { memberIds: room.members.map((m) => (m === p.id ? 'me' : m)) } });
    }
    await sleep(30);
    return { w, a, b, c };
  };

  it('an announcement group drops a member’s message even when my copy says anyone may write', async () => {
    const room: Room = { id: 'ann', type: 'group', members: ['a', 'b', 'c'], admins: ['c'], adminOnly: true };
    const { a, b } = await groupPhones(room);
    b.dispatch({ type: 'UPDATE_CHAT', chatId: 'ann', patch: { announcement: true, adminOnlyMessages: false, adminIds: [] } });
    a.send('ann', 'members can’t post here');
    await sleep(150);
    assert.equal(b.msgs('ann').length, 0);
  });

  it('slow mode: a member’s second message inside the wait is dropped; an admin’s is not', async () => {
    const room: Room = { id: 'slow', type: 'group', members: ['a', 'b', 'c'], admins: ['c'], slow: 60 };
    const { a, b, c } = await groupPhones(room);
    b.dispatch({ type: 'UPDATE_CHAT', chatId: 'slow', patch: { slowModeSeconds: 60, adminIds: ['c'] } });
    a.send('slow', 'first');
    await until('first shown', () => b.msgs('slow').length === 1);
    a.send('slow', 'too soon');
    c.send('slow', 'admin 1');
    c.send('slow', 'admin 2');
    await until('admin messages shown', () => b.msgs('slow').filter((m) => m.senderId === 'c').length === 2);
    await sleep(80);
    assert.deepEqual(b.msgs('slow').filter((m) => m.senderId === 'a').map((m) => m.text), ['first']);
  });

  it('slow mode lowered meanwhile: a fresh look at the group lets the message in', async () => {
    const room: Room = { id: 'slow2', type: 'group', members: ['a', 'b', 'c'], admins: ['c'], slow: 0 };
    const { a, b } = await groupPhones(room);
    b.dispatch({ type: 'UPDATE_CHAT', chatId: 'slow2', patch: { slowModeSeconds: 60, adminIds: ['c'] } });
    a.send('slow2', 'one');
    await until('one', () => b.msgs('slow2').length === 1);
    b.dispatch({ type: 'UPDATE_CHAT', chatId: 'slow2', patch: { slowModeSeconds: 60 } });
    a.send('slow2', 'two');
    await until('two shown after the refresh', () => b.msgs('slow2').length === 2);
  });

  it('messages the server checked when they were sent show, whatever the group’s settings are now', async () => {
    const room: Room = { id: 'later', type: 'group', members: ['a', 'b', 'c'], admins: ['c'] };
    const { w, a, b } = await groupPhones(room);
    w.marks = true;
    b.offline();
    a.send('later', 'one');
    a.send('later', 'two');
    await until('both on the server', () => w.queue.get('b')?.length === 2);
    // only then: admins only, with slow mode
    room.adminOnly = true;
    room.slow = 60;
    b.dispatch({ type: 'UPDATE_CHAT', chatId: 'later', patch: { adminOnlyMessages: true, slowModeSeconds: 60, adminIds: ['c'] } });
    await b.online();
    await until('both shown', () => b.msgs('later').length === 2);
  });

  it('moderator deletes compare server time with server time (a phone clock 10 minutes fast keeps no stale role)', async () => {
    const realNow = Date.now;
    Date.now = () => realNow() + 10 * 60_000; // every phone's clock runs fast; the server stamps real time
    try {
      const room: Room = { id: 'mod', type: 'group', members: ['a', 'b', 'c'], admins: ['a'] };
      const { a, b, c } = await groupPhones(room);
      const m1 = c.send('mod', 'one');
      await until('b has one', () => b.msg('mod', m1.id));
      await until('a has one', () => a.msg('mod', m1.id));
      void a.live.deleteMessage('mod', a.msg('mod', m1.id)!, true);
      await until('admin delete applied', () => b.msg('mod', m1.id)?.deleted);
      // a is no longer an admin; b's role copy was fetched "in the future" by its own clock
      room.admins = [];
      const m2 = c.send('mod', 'two');
      await until('b has two', () => b.msg('mod', m2.id));
      await until('a has two', () => a.msg('mod', m2.id));
      void a.live.deleteMessage('mod', a.msg('mod', m2.id)!, true);
      await sleep(200);
      assert.equal(b.msg('mod', m2.id)?.deleted, undefined);
    } finally {
      Date.now = realNow;
    }
  });
});

/* ------------------------------ deleted offline / scheduled ------------------------------ */
describe('A chat deleted offline keeps what came later', () => {
  /** what the app does on "Delete chat" */
  const remove = (p: ReturnType<typeof phone>, id: string) => {
    p.live.emptyChat(id, false);
    p.dispatch({ type: 'DELETE_CHATS', ids: [id] });
    return p.live.deleteChats([id]);
  };

  it('a message sent after the delete stays, on screen and on the phone', async () => {
    const { w, a, b } = await pair();
    b.send('ab', 'old');
    await until('old one', () => a.msgs('ab').length === 1);
    a.offline();
    await remove(a, 'ab');
    b.send('ab', 'new');
    await until('waiting', () => w.queue.get('a')?.length === 1);
    await sleep(1050);
    let ago = 0;
    w.http = async (from, path) => {
      if (from !== 'a' || path !== '/chats/ab') return undefined;
      ago = 1;
      await sleep(60); // the message is in before the server answers, with its echo
      a.socket.emit('chat:deleted', { chatId: 'ab' });
      return {};
    };
    await a.online();
    await until('the delete was sent', () => ago);
    await sleep(150);
    assert.deepEqual(a.msgs('ab').map((m) => m.text), ['new']);
    assert.deepEqual((await a.db.latestPerChat()).map((m) => m.text), ['new']);
  });

  it('one sent before the delete but not received yet brings the chat back', async () => {
    const { w, a, b } = await pair();
    a.offline();
    b.send('ab', 'did you see this?');
    await until('waiting', () => w.queue.get('a')?.length === 1);
    await remove(a, 'ab');
    let hidden = false;
    let opened = 0;
    const list = (await b.db.loadSnapshot('chats'))!;
    const dto = (JSON.parse(list.data) as { id: string }[]).find((c) => c.id === 'ab')!;
    w.http = (from, path) => {
      if (from !== 'a') return undefined;
      if (path === '/chats/ab') { hidden = true; return {}; }
      if (path === '/chats/direct') { hidden = false; opened++; return { ...dto, peer: { id: 'b', name: 'b', username: 'b', about: '', avatarUrl: null } }; }
      return path === '/chats' && hidden ? { chats: [] } : undefined;
    };
    a.socket.connected = true;
    a.socket.emit('connect');
    await until('the chat is back with its message', () => a.state.chats.some((c) => c.id === 'ab') && a.msgs('ab').some((m) => m.text === 'did you see this?'));
    assert.equal(opened, 1);
  });

  it('nothing newer: it stays deleted', async () => {
    const { w, a, b } = await pair();
    b.send('ab', 'old');
    await until('old one', () => a.msgs('ab').length === 1);
    a.offline();
    await remove(a, 'ab');
    let gone = false;
    w.http = (from, path) => {
      if (from === 'a' && path === '/chats/ab') { gone = true; return {}; }
      return from === 'a' && path === '/chats' && gone ? { chats: [] } : undefined;
    };
    a.socket.connected = true;
    a.socket.emit('connect');
    await until('sent', () => gone);
    await sleep(100);
    assert.equal(a.state.chats.length, 0);
    assert.equal((await a.db.latestPerChat()).length, 0);
  });
});

it('scheduled messages are compared with the server only once this account’s database is open', async () => {
  const owners: (string | undefined)[] = [];
  const w = world();
  w.rooms.push({ id: 'ab', type: 'direct', members: ['a', 'b'] });
  const a = phone(w, 'a');
  scheduleHooks.setStore({ sync: async () => { owners.push(a.db.owner); }, sent: async () => {}, failed: async () => {}, dropChat: () => {} });
  await a.online();
  await until('synced', () => owners.length);
  assert.deepEqual([...new Set(owners)], ['a']);
});

/* ------------------------------ opening the app ------------------------------ */
describe('Opening the app shows new messages quickly', () => {
  it('queued messages are fetched while the chat list is still loading', async () => {
    const { w, a, b } = await pair();
    a.offline();
    b.send('ab', 'while you were away');
    await until('queued', () => (w.queue.get('a') ?? []).length === 1);
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    w.http = async (_from, path) => { if (path === '/chats') await held; return undefined; };
    try {
      a.socket.connected = true;
      a.socket.emit('connect');
      await until('arrived before the chat list', () => a.msgs('ab').some((m) => m.text === 'while you were away'));
    } finally {
      release();
      w.http = undefined;
    }
  });

  it('the chat list shows the newest message on this phone, even next to an older unsent one', async () => {
    const { a } = await pair();
    const t = Date.now();
    await a.db.upsert([{ id: 'new1', chatId: 'ab', senderId: 'b', kind: 'text', text: 'newest', createdAt: t, server: true }]);
    a.dispatch({ type: 'PREPEND_MESSAGES', chatId: 'ab', messages: [{ id: 'old1', chatId: 'ab', senderId: 'me', kind: 'text', text: 'old', createdAt: t - 60_000, status: 'pending' }], now: t });
    await a.live.reloadChats();
    assert.deepEqual(a.msgs('ab').map((m) => m.id), ['old1', 'new1']);
  });

  it('a connection that only looks open after the phone slept is opened again at once', async () => {
    const { Server } = createRequire(import.meta.url)('../../backend/node_modules/socket.io') as { Server: new (s: unknown) => { on: (e: string, fn: () => void) => void; close: () => void } };
    const http = createServer();
    const io = new Server(http);
    let conns = 0;
    io.on('connection', () => { conns++; });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    const m = createSocketManager(`http://127.0.0.1:${(http.address() as AddressInfo).port}`, { getAccessToken: async () => 't', refresh: async () => 't', endSession: async () => {} } as never);
    try {
      const s = m.connect();
      await until('connected', () => s.connected && conns === 1, 5_000);
      assert.equal(heartbeatLost(s), false);
      m.wake(); // healthy: left alone
      await sleep(50);
      assert.equal(conns, 1);
      (s.io as unknown as { engine: { _pingTimeoutTime: number } }).engine._pingTimeoutTime = Date.now() - 1;
      assert.equal(heartbeatLost(s), true);
      m.wake();
      await until('opened again without a backoff', () => conns === 2 && s.connected, 900);
    } finally {
      m.close();
      io.close();
    }
  });
});
