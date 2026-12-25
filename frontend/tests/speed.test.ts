/// <reference types="node" />
/** Batched message writes, the save step skipping untouched messages, and bubbles skipping redraws. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { Message } from '@/data/types';
import { clearLivePeople, getPerson, namesVersion, registerPeople, setPresence, setSavedNames } from '@/data/people';
import { sameBubble, sameRow } from '@/lib/bubbleMemo';
import { lastShown } from '@/lib/disappearing';
import type { SqlDb } from '@/lib/storage/catalog';
import { createMessageDb } from '@/lib/storage/messageDb';
import { createPersister } from '@/store/persist';
import { createRenderBatcher } from '@/store/renderBatch';
import { initialState, type Action, type AppState } from '@/store/reducer';

function sqlite() {
  const raw = new DatabaseSync(':memory:');
  const writes: string[] = [];
  const db: SqlDb = {
    execAsync: async (sql) => { raw.exec(sql); },
    runAsync: async (sql, p) => { writes.push(sql); const r = raw.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => raw.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (raw.prepare(sql).get(...p) as T | undefined) ?? null,
  };
  return { db, writes };
}
const msg = (i: number, over: Partial<Message> = {}): Message => ({ id: `m${i}`, chatId: 'c1', senderId: 'u1', kind: 'text', text: `hello ${i}`, createdAt: 1_000 + i, ...over });
const many = (n: number) => Array.from({ length: n }, (_, i) => msg(i));
function open() {
  const s = sqlite();
  const store = createMessageDb(s.db);
  store.setOwner('me');
  return { store, writes: s.writes };
}

describe('batched message writes', () => {
  it('saves every message in a few statements, in order', async () => {
    const { store, writes } = open();
    await store.upsert(many(120));
    assert.equal(writes.length, 3);
    const { messages, hasMore } = await store.page('c1', { limit: 200 });
    assert.deepEqual(messages, many(120));
    assert.equal(hasMore, false);
  });
  it('an empty list writes nothing', async () => {
    const { store, writes } = open();
    await store.upsert([]);
    await store.remove('c1', []);
    assert.equal(writes.length, 0);
  });
  it('updates existing rows, and the last copy wins when a message appears twice', async () => {
    const { store } = open();
    await store.upsert(many(3));
    await store.upsert([msg(1, { text: 'first edit' }), msg(1, { text: 'second edit', starred: true }), msg(2, { expiresAt: 1 })]);
    const { messages } = await store.page('c1');
    assert.deepEqual(messages.map((m) => m.text), ['hello 0', 'second edit']); // m2 has disappeared
    assert.equal(messages[1].starred, true);
  });
  it('a row that can’t be saved is reported, and the messages before it are kept', async () => {
    const { store } = open();
    const list = many(10);
    list[7] = msg(7, { senderId: null as unknown as string });
    await assert.rejects(store.upsert(list));
    assert.equal((await store.page('c1')).messages.length, 7);
  });
  it('removes exactly the given messages, across batches', async () => {
    const { store } = open();
    await store.upsert([...many(130), msg(0, { chatId: 'c2' })]);
    await store.remove('c1', many(125).map((m) => m.id));
    assert.deepEqual((await store.page('c1')).messages.map((m) => m.id), ['m125', 'm126', 'm127', 'm128', 'm129']);
    assert.equal((await store.page('c2')).messages.length, 1);
  });
  it('restoring a backup adds what’s missing, never overwrites, and counts only what was added', async () => {
    const { store } = open();
    await store.upsert([msg(5, { text: 'newer on this phone' })]);
    const junk = [null, { id: 7 }, msg(200, { expiresAt: 1 })] as unknown as Message[];
    const data = { messages: [...junk, ...many(110)], unread: { c1: 2 } };
    assert.equal(await store.importOwner('me', data), 109);
    assert.equal((await store.get('c1', 'm5'))?.text, 'newer on this phone');
    assert.equal(await store.importOwner('me', data), 0);
  });
});

describe('saving only what changed', () => {
  it('a new message in a long chat writes just that one; edits and copies are still noticed', () => {
    const saved: Message[][] = [];
    const p = createPersister({ upsert: async (l) => { saved.push(l); }, remove: async () => {}, clearChat: async () => {}, setUnread: async () => {} });
    const list = many(300);
    const state = (l: Message[]): AppState => ({ ...initialState(), messages: { c1: l } });
    const act = { type: 'UPSERT_MESSAGE' } as unknown as Action;
    p.apply({ type: 'SET_MESSAGES', chatId: 'c1', messages: list } as unknown as Action, initialState(), state(list));
    const added = [...list, msg(300)];
    p.apply(act, state(list), state(added));
    const edited = added.map((m) => (m.id === 'm4' ? { ...m, text: 'edited' } : m));
    p.apply(act, state(added), state(edited));
    p.apply(act, state(edited), state(edited.map((m) => ({ ...m })))); // new objects, same content
    return new Promise<void>((done) => setImmediate(() => {
      assert.deepEqual(saved.map((l) => l.map((m) => m.id)), [['m300'], ['m4']]);
      done();
    }));
  });
  it('a message never saved before is written even if the list already held it', async () => {
    const saved: string[] = [];
    const p = createPersister({ upsert: async (l) => { saved.push(...l.map((m) => m.id)); }, remove: async () => {}, clearChat: async () => {}, setUnread: async () => {} });
    const [a, b] = many(2);
    p.apply({ type: 'UPSERT_MESSAGE' } as unknown as Action, { ...initialState(), messages: { c1: [a] } }, { ...initialState(), messages: { c1: [a, b] } });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(saved, ['m0', 'm1']);
  });
});

describe('chat bubbles skip redraws', () => {
  const a = msg(1), b = msg(2), tap = () => {};
  const props = { message: a, album: [a, b], selected: false, highlight: 0, onPress: tap, names: 1 };
  it('the same content skips, even when the album list was rebuilt', () => {
    assert.ok(sameBubble(props, { ...props, album: [a, b] }));
  });
  it('anything visible that changed redraws', () => {
    for (const change of [
      { message: { ...a, status: 'read' } }, { album: [a, { ...b, starred: true }] }, { album: [a] }, { album: undefined },
      { selected: true }, { highlight: 1 }, { onPress: undefined }, { names: 2 }, { selectedIds: ['m1'] },
    ]) assert.ok(!sameBubble(props, { ...props, ...change }), JSON.stringify(change));
  });
  it('a changed name counts; going online doesn’t', () => {
    registerPeople([{ id: 'u9', name: 'Asha' }]);
    const v = namesVersion();
    registerPeople([{ id: 'u9', name: 'Asha', about: 'hi' }]);
    setPresence('u9', true);
    assert.equal(namesVersion(), v);
    registerPeople([{ id: 'u9', name: 'Asha Rao' }]);
    assert.ok(namesVersion() > v);
    const w = namesVersion();
    setSavedNames({ u9: 'Asha (work)' });
    assert.ok(namesVersion() > w);
    assert.equal(getPerson('u9').name, 'Asha (work)');
    clearLivePeople();
  });
});

describe('chat list rows', () => {
  it('the preview is the newest message that can be shown', () => {
    const now = 10_000;
    const old = (list: Message[]) => list.filter((m) => m.kind !== 'system' && !(m.expiresAt && m.expiresAt <= now)).at(-1);
    const system = msg(8, { kind: 'system' }), gone = msg(9, { expiresAt: now }), later = msg(7, { expiresAt: now + 1 });
    for (const list of [[], [system], [gone], [msg(1), msg(2)], [msg(1), system, gone], [msg(1), later, gone, system], [gone, msg(3)]]) {
      assert.equal(lastShown(list, now), old(list));
    }
    assert.equal(lastShown(undefined, now), undefined);
  });
  it('a long chat reads only its end', () => {
    let reads = 0;
    const list = new Proxy(many(5000), { get: (t, k, r) => { if (typeof k === 'string' && /^\d+$/.test(k)) reads++; return Reflect.get(t, k, r) as unknown; } });
    assert.equal(lastShown(list, 0)?.id, 'm4999');
    assert.equal(reads, 1);
  });
  const chat = { id: 'c1', unread: 0 }, tap = () => {};
  const row = { chat, preview: { text: 'hi', time: '10:42 pm', status: 'sent', sender: undefined }, online: false, names: 1, selected: false, onPress: tap };
  it('skips when the preview was only rebuilt', () => {
    assert.ok(sameRow(row, { ...row, preview: { ...row.preview } }));
  });
  it('redraws for anything it shows', () => {
    for (const change of [
      { chat: { ...chat, unread: 1 } }, { online: true }, { names: 2 }, { selected: true }, { onPress: () => {} },
      ...[{ text: 'yo' }, { time: 'Yesterday' }, { status: 'read' }, { sender: 'Asha' }].map((p) => ({ preview: { ...row.preview, ...p } })),
    ]) assert.ok(!sameRow(row, { ...row, ...change } as typeof row), JSON.stringify(change));
  });
  it('ticks and bubbles don’t read the whole app state (it would redraw them on every event)', () => {
    for (const f of ['TickIcon', 'MessageBubble', 'MediaBits', 'ChatListItem', 'PollCard', 'Avatar', 'AppText']) {
      assert.ok(!/\buseApp\(/.test(readFileSync(`src/components/${f}.tsx`, 'utf8')), f);
    }
  });
});

describe('chat list previews', () => {
  it('the newest message of each chat; notices, expired ones and chats with only notices are skipped', async () => {
    const { store } = open();
    await store.upsert([
      msg(1), msg(2), msg(3, { senderId: 'system', kind: 'system' }),
      msg(4, { chatId: 'c2' }), msg(5, { chatId: 'c2', expiresAt: 1 }),
      msg(6, { chatId: 'c3', senderId: 'system', kind: 'system' }),
      msg(7, { chatId: 'c4', createdAt: 5_000 }), msg(8, { chatId: 'c4', createdAt: 5_000 }),
    ]);
    const latest = (await store.latestPerChat()).map((m) => `${m.chatId}:${m.id}`).sort();
    assert.deepEqual(latest, ['c1:m2', 'c2:m4', 'c4:m8']);
  });
});

describe('drawing the store', () => {
  function fake() {
    let due: (() => void) | undefined;
    const timers = { set: ((fn: () => void) => { due = fn; return 1; }) as unknown as typeof setTimeout, clear: (() => { due = undefined; }) as typeof clearTimeout };
    return { timers, tick: () => { const f = due; due = undefined; f?.(); } };
  }
  it('a burst of incoming messages is drawn once, with the newest state', () => {
    const shown: number[] = [];
    const t = fake();
    const r = createRenderBatcher<number>((s) => shown.push(s), 16, t.timers);
    for (let i = 1; i <= 50; i++) r.push('UPSERT_MESSAGE', i);
    assert.deepEqual(shown, []);
    t.tick();
    assert.deepEqual(shown, [50]);
    t.tick();
    assert.deepEqual(shown, [50]);
  });
  it('something the user did is drawn at once, with every waiting change before it', () => {
    const shown: number[] = [];
    const t = fake();
    const r = createRenderBatcher<number>((s) => shown.push(s), 16, t.timers);
    r.push('UPSERT_MESSAGE', 1);
    r.push('ADD_MESSAGE', 2);
    assert.deepEqual(shown, [2]);
    t.tick();
    assert.deepEqual(shown, [2]);
  });
  it('nothing is drawn after cancel', () => {
    const shown: number[] = [];
    const t = fake();
    const r = createRenderBatcher<number>((s) => shown.push(s), 16, t.timers);
    r.push('UPSERT_MESSAGE', 1);
    r.cancel();
    t.tick();
    assert.deepEqual(shown, []);
  });
});
