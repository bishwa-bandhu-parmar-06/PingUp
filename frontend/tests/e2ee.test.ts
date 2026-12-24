/// <reference types="node" />
/** E2EE unit tests: X3DH, Double Ratchet, Sender Keys, encrypted media, safety numbers and the key store. */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { Message } from '@/data/types';
import { fromUtf8, toB64, utf8 } from '@/lib/e2ee/bytes';
import { createE2ee, OTK_BATCH, OTK_LOW_WATER, type E2ee, type IdentityEvent, type KeysApi } from '@/lib/e2ee/client';
import { decryptMedia, encryptMedia } from '@/lib/e2ee/media';
import type { Payload } from '@/lib/e2ee/protocol';
import { initAlice, initBob, ratchetDecrypt, ratchetEncrypt, type RatchetState } from '@/lib/e2ee/ratchet';
import { formatSafetyNumber, safetyNumber } from '@/lib/e2ee/safetyNumber';
import { createSenderKey, distributionOf, fromDistribution, groupDecrypt, groupEncrypt } from '@/lib/e2ee/senderKeys';
import { createDeviceKV, memoryKV, type SecureStoreLike } from '@/lib/e2ee/store';
import { generateIdentity, generateOneTimePreKeys, generateSignedPreKey, initiate, publicBundle, respond, type PreKeyBundle } from '@/lib/e2ee/x3dh';
import type { SqlDb } from '@/lib/storage/catalog';
import { createMessageDb } from '@/lib/storage/messageDb';
import { createPersister } from '@/store/persist';
import { initialState, reducer, type Action, type AppState } from '@/store/reducer';

/* ------------------------------ helpers ------------------------------ */
function sqlite(): SqlDb & { raw: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  return {
    raw: db,
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}

/** In-memory key directory with the backend's semantics (fetch pops one one-time key). */
function keyServer() {
  type Row = { registrationId: number; identityKey: string; signedPreKey: PreKeyBundle['signedPreKey']; otks: { keyId: number; publicKey: string }[] };
  const users = new Map<string, Row>();
  let fetches = 0;
  const api = (me: string): KeysApi => ({
    async uploadBundle(b) {
      const cur = users.get(me);
      const replace = b.replace || !cur || cur.identityKey !== b.identityKey;
      const otks = replace ? [...b.oneTimePreKeys] : [...cur.otks, ...b.oneTimePreKeys.filter((k) => !cur.otks.some((x) => x.keyId === k.keyId))];
      users.set(me, { registrationId: b.registrationId, identityKey: b.identityKey, signedPreKey: b.signedPreKey, otks });
      return { count: otks.length };
    },
    async fetchBundle(u) {
      fetches++;
      const r = users.get(u);
      if (!r) throw new Error('no_keys');
      const otk = r.otks.shift();
      return { userId: u, registrationId: r.registrationId, identityKey: r.identityKey, signedPreKey: r.signedPreKey, oneTimePreKey: otk };
    },
    async count() {
      const r = users.get(me);
      return { count: r?.otks.length ?? 0, identityKey: r?.identityKey ?? null, signedPreKeyId: r?.signedPreKey.keyId ?? null };
    },
    async identities(ids) { return Object.fromEntries(ids.map((i) => [i, users.get(i)?.identityKey ?? null])); },
  });
  return { api, users, get fetches() { return fetches; } };
}

function device(server: ReturnType<typeof keyServer>, id: string) {
  const events: IdentityEvent[] = [];
  const kv = memoryKV();
  const e2ee = createE2ee({ kv, keys: server.api(id), myId: () => id, onIdentityChanged: (e) => events.push(e) });
  return { id, e2ee, kv, events };
}
const text = (chatId: string, id: string, t: string): Payload => ({ t: 'msg', chatId, id, kind: 'text', text: t, at: 1 });
async function deliver(to: { e2ee: E2ee }, from: string, chatId: string, env: { type: 'prekey' | 'msg' | 'group'; body: string }) {
  return to.e2ee.decrypt({ senderId: from, chatId, type: env.type, body: env.body });
}
const textOf = (p: Payload | null) => (p && p.t === 'msg' ? p.text : undefined);

/* ------------------------------ X3DH ------------------------------ */
describe('X3DH', () => {
  it('both sides derive the same secret; a forged signed pre-key is refused', () => {
    const alice = generateIdentity();
    const bob = generateIdentity();
    const spk = generateSignedPreKey(bob, 1);
    const [otk] = generateOneTimePreKeys(1, 1);
    const pub = publicBundle(bob, spk, [otk]);
    const bundle: PreKeyBundle = { userId: 'bob', registrationId: pub.registrationId, identityKey: pub.identityKey, signedPreKey: pub.signedPreKey, oneTimePreKey: pub.oneTimePreKeys[0] };
    const a = initiate(alice, bundle);
    const b = respond(bob, spk.pair, otk.pair, a.header);
    assert.equal(toB64(a.sk), toB64(b.sk));
    assert.equal(toB64(a.ad), toB64(b.ad));
    // swap in an attacker's pre-key: the identity signature no longer matches
    const evil = generateSignedPreKey(generateIdentity(), 1);
    assert.throws(() => initiate(alice, { ...bundle, signedPreKey: { ...bundle.signedPreKey, publicKey: toB64(evil.pair.pub) } }), /bad_signed_prekey/);
  });

  it('bundle upload: 100 one-time keys; each new chat pops exactly one; replenished below 20', async () => {
    const server = keyServer();
    const bob = device(server, 'bob');
    await bob.e2ee.ensureKeys();
    assert.equal(server.users.get('bob')!.otks.length, OTK_BATCH);
    // the public bundle holds no private material
    const priv = JSON.parse((await bob.kv.get('identity'))!).priv as string;
    assert.ok(!JSON.stringify(server.users.get('bob')).includes(priv));
    for (let i = 0; i < OTK_BATCH - OTK_LOW_WATER + 1; i++) {
      const s = device(server, `s${i}`);
      await s.e2ee.ensureKeys();
      await s.e2ee.encryptDirect('bob', text('c', `m${i}`, 'hi'));
    }
    assert.equal(server.users.get('bob')!.otks.length, OTK_LOW_WATER - 1);
    await bob.e2ee.ensureKeys(); // what the phone does on connect / on keys:low
    assert.equal(server.users.get('bob')!.otks.length, OTK_LOW_WATER - 1 + OTK_BATCH);
  });
});

/* ------------------------------ Double Ratchet ------------------------------ */
describe('Double Ratchet', () => {
  function pair() {
    const sk = new Uint8Array(32).fill(7);
    const ad = utf8('ad');
    const bobSpk = generateSignedPreKey(generateIdentity(), 1).pair;
    return { a: initAlice(sk, bobSpk.pub, ad), b: initBob(sk, bobSpk, ad) };
  }
  const enc = (s: RatchetState, t: string) => ratchetEncrypt(s, utf8(t));

  it('round trips both ways; every message uses a new key (forward secrecy)', () => {
    let { a, b } = pair();
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const m = enc(a, `a${i}`);
      a = m.state;
      assert.ok(!seen.has(toB64(m.ciphertext)));
      seen.add(toB64(m.ciphertext));
      const d = ratchetDecrypt(b, m.header, m.ciphertext);
      b = d.state;
      assert.equal(fromUtf8(d.plaintext), `a${i}`);
      const r = enc(b, `b${i}`);
      b = r.state;
      a = ratchetDecrypt(a, r.header, r.ciphertext).state;
    }
    // forward secrecy: an old state snapshot can't decrypt a later message (its keys are gone)
    const snapshot = structuredClone(b);
    const later = enc(a, 'later');
    a = later.state;
    b = ratchetDecrypt(b, later.header, later.ciphertext).state;
    const after = enc(a, 'after reply');
    const reply = enc(b, 'reply');
    a = ratchetDecrypt(a, reply.header, reply.ciphertext).state;
    const newer = enc(a, 'newer');
    assert.throws(() => ratchetDecrypt(snapshot, newer.header, newer.ciphertext));
    assert.ok(after);
    // and the root key moved on: nothing in the current state equals the snapshot's chain keys
    assert.notEqual(b.rk, snapshot.rk);
  });

  it('out-of-order delivery decrypts every message; duplicates are refused', () => {
    let { a, b } = pair();
    const msgs = ['one', 'two', 'three', 'four'].map((t) => {
      const m = enc(a, t);
      a = m.state;
      return m;
    });
    for (const i of [2, 0, 3, 1]) {
      const d = ratchetDecrypt(b, msgs[i].header, msgs[i].ciphertext);
      b = d.state;
      assert.equal(fromUtf8(d.plaintext), ['one', 'two', 'three', 'four'][i]);
    }
    assert.equal(b.skipped.length, 0, 'skipped keys are used up');
    assert.throws(() => ratchetDecrypt(b, msgs[1].header, msgs[1].ciphertext), /duplicate_message|decrypt_failed/);
  });

  it('tampered ciphertext or header is rejected and the state is unchanged', () => {
    let { a, b } = pair();
    const m = enc(a, 'secret');
    a = m.state;
    const bad = m.ciphertext.slice();
    bad[3] ^= 1;
    assert.throws(() => ratchetDecrypt(b, m.header, bad), /decrypt_failed/);
    assert.throws(() => ratchetDecrypt(b, { ...m.header, n: m.header.n + 1 }, m.ciphertext));
    b = ratchetDecrypt(b, m.header, m.ciphertext).state; // the real one still works
    assert.equal(b.nr, 1);
  });
});

/* ------------------------------ full client ------------------------------ */
describe('E2EE client', () => {
  it('first message carries X3DH (prekey), then plain ratchet messages; works offline-style out of order', async () => {
    const server = keyServer();
    const alice = device(server, 'alice');
    const bob = device(server, 'bob');
    await alice.e2ee.ensureKeys();
    await bob.e2ee.ensureKeys();
    const e1 = await alice.e2ee.encryptDirect('bob', text('c', 'm1', 'hello'));
    const e2 = await alice.e2ee.encryptDirect('bob', text('c', 'm2', 'again'));
    assert.equal(e1.type, 'prekey');
    assert.equal(e2.type, 'prekey', 'until bob replies, every message can start the session');
    assert.ok(!e1.body.includes('hello'));
    assert.equal(textOf(await deliver(bob, 'alice', 'c', e2)), 'again');
    assert.equal(textOf(await deliver(bob, 'alice', 'c', e1)), 'hello');
    const r = await bob.e2ee.encryptDirect('alice', text('c', 'm3', 'hi back'));
    assert.equal(r.type, 'msg');
    assert.equal(textOf(await deliver(alice, 'bob', 'c', r)), 'hi back');
    const e3 = await alice.e2ee.encryptDirect('bob', text('c', 'm4', 'ratcheted'));
    assert.equal(e3.type, 'msg');
    assert.equal(textOf(await deliver(bob, 'alice', 'c', e3)), 'ratcheted');
    // a replayed envelope (duplicate delivery) never yields the message twice
    await assert.rejects(() => deliver(bob, 'alice', 'c', e3));
    assert.equal(await alice.e2ee.hasSession('bob'), true);
  });

  it('identity change (reinstall): detected, old session reset, notice raised, new session works', async () => {
    const server = keyServer();
    const alice = device(server, 'alice');
    const bob = device(server, 'bob');
    await alice.e2ee.ensureKeys();
    await bob.e2ee.ensureKeys();
    await deliver(bob, 'alice', 'c', await alice.e2ee.encryptDirect('bob', text('c', 'm1', 'hi')));
    const before = await alice.e2ee.safetyNumberWith('bob');
    await alice.e2ee.setVerified('bob', true);

    const bob2 = device(server, 'bob'); // cleared data: new keys
    await bob2.e2ee.ensureKeys();
    const changed = await alice.e2ee.checkIdentities(['bob']);
    assert.deepEqual(changed, ['bob']);
    assert.equal(alice.events.length, 1);
    assert.equal(alice.events[0].userId, 'bob');
    assert.equal(await alice.e2ee.hasSession('bob'), false, 'stale session dropped');
    assert.equal(await alice.e2ee.isVerified('bob'), false, 'verification must be redone');
    assert.notEqual(await alice.e2ee.safetyNumberWith('bob'), before);
    const e = await alice.e2ee.encryptDirect('bob', text('c', 'm2', 'welcome back'));
    assert.equal(e.type, 'prekey');
    assert.equal(textOf(await deliver(bob2, 'alice', 'c', e)), 'welcome back');
    // the old install can't read it
    await assert.rejects(() => deliver(bob, 'alice', 'c', e));
  });

  it('safety numbers: 60 digits, identical on both phones, formatted in 12 groups', async () => {
    const server = keyServer();
    const a = device(server, 'a');
    const b = device(server, 'b');
    await a.e2ee.ensureKeys();
    await b.e2ee.ensureKeys();
    const x = await a.e2ee.safetyNumberWith('b');
    const y = await b.e2ee.safetyNumberWith('a');
    assert.match(x!, /^\d{60}$/);
    assert.equal(x, y);
    assert.equal(formatSafetyNumber(x!).split(' ').length, 12);
    // order-independent, key-dependent
    const k1 = utf8('k1'.padEnd(32, '1'));
    const k2 = utf8('k2'.padEnd(32, '2'));
    const u1 = { userId: 'u1', identityKey: k1 };
    const u2 = { userId: 'u2', identityKey: k2 };
    assert.equal(safetyNumber(u1, u2), safetyNumber(u2, u1));
    assert.notEqual(safetyNumber(u1, u2), safetyNumber(u1, { userId: 'u2', identityKey: utf8('k3'.padEnd(32, '3')) }));
  });
});

/* ------------------------------ groups ------------------------------ */
describe('Sender Keys', () => {
  it('signed group messages; out of order; forged signature refused', () => {
    const mine = createSenderKey();
    const theirs = fromDistribution(distributionOf('g', mine));
    let s = mine;
    const ms = ['a', 'b', 'c'].map((t) => {
      const r = groupEncrypt(s, 'g', 'alice', utf8(t));
      s = r.state;
      return r.message;
    });
    let r = theirs;
    for (const i of [1, 0, 2]) {
      const d = groupDecrypt(r, 'g', 'alice', ms[i]);
      r = d.state;
      assert.equal(fromUtf8(d.plaintext), ['a', 'b', 'c'][i]);
    }
    assert.throws(() => groupDecrypt(r, 'g', 'alice', ms[0]), /duplicate_message/);
    const forged = groupEncrypt(createSenderKey(), 'g', 'alice', utf8('evil')).message;
    assert.throws(() => groupDecrypt(theirs, 'g', 'alice', { ...forged, kid: ms[0].kid }), /bad_signature|unknown_sender_key/);
  });

  it('removing a member rotates the key: they can’t read anything sent after', async () => {
    const server = keyServer();
    const [a, b, c] = ['a', 'b', 'c'].map((id) => device(server, id));
    for (const d of [a, b, c]) await d.e2ee.ensureKeys();
    const m1 = await a.e2ee.encryptGroup('g', ['b', 'c'], text('g', 'm1', 'hello all'));
    for (const env of m1) {
      const to = env.to === 'b' ? b : c;
      assert.equal(textOf(await deliver(to, 'a', 'g', env)), 'hello all');
    }
    await a.e2ee.distributed('g', m1); // the server took them
    const m2 = await a.e2ee.encryptGroup('g', ['b', 'c'], text('g', 'm2', 'second'));
    assert.ok(m2.every((e) => !JSON.parse(e.body).d), 'key already shared: no re-distribution');

    await a.e2ee.membersChanged('g', ['b']); // c removed
    const m3 = await a.e2ee.encryptGroup('g', ['b'], text('g', 'm3', 'c must not see'));
    assert.deepEqual(m3.map((e) => e.to), ['b']);
    assert.ok(JSON.parse(m3[0].body).d, 'b gets the NEW key (pairwise encrypted)');
    assert.equal(textOf(await deliver(b, 'a', 'g', m3[0])), 'c must not see');
    // c holds the old key; even given the ciphertext (server breach) it can't open it
    const { g } = JSON.parse(m3[0].body) as { g: unknown };
    await assert.rejects(() => c.e2ee.decrypt({ senderId: 'a', chatId: 'g', type: 'group', body: JSON.stringify({ v: 1, g }) }), /unknown_sender_key/);
  });
});

/* ------------------------------ media ------------------------------ */
describe('Encrypted media', () => {
  it('fresh key per file; hash checked before decrypting', () => {
    const file = new Uint8Array(5000).map((_, i) => i % 251);
    const x = encryptMedia(file);
    const y = encryptMedia(file);
    assert.notEqual(x.key, y.key);
    assert.notDeepEqual(x.blob, y.blob);
    assert.equal(x.blob.length, file.length + 16);
    assert.deepEqual(decryptMedia(x.blob, x), file);
    const bad = x.blob.slice();
    bad[100] ^= 0xff;
    assert.throws(() => decryptMedia(bad, x), /media_hash_mismatch/);
    assert.throws(() => decryptMedia(x.blob, { ...x, key: y.key }), /decrypt_failed/);
  });
});

/* ------------------------------ storage on the phone ------------------------------ */
describe('Key store + message database', () => {
  it('device key store: identity in secure storage, everything else sealed (no plaintext in SQLite)', async () => {
    const secure = new Map<string, string>();
    const ss: SecureStoreLike = {
      getItemAsync: async (k) => secure.get(k) ?? null,
      setItemAsync: async (k, v) => { assert.match(k, /^[A-Za-z0-9._-]+$/); secure.set(k, v); },
      deleteItemAsync: async (k) => { secure.delete(k); },
    };
    const db = sqlite();
    const kv = createDeviceKV({ secure: ss, db, owner: 'user-1' });
    await kv.set('identity', '{"priv":"TOP-SECRET-IDENTITY"}');
    await kv.set('session:bob', '{"rk":"TOP-SECRET-ROOT"}');
    assert.equal(await kv.get('session:bob'), '{"rk":"TOP-SECRET-ROOT"}');
    const dump = JSON.stringify(db.raw.prepare('SELECT * FROM e2ee_kv').all());
    assert.ok(!dump.includes('TOP-SECRET'));
    assert.deepEqual(await kv.list('session:'), ['session:bob']);
    // another account on the same phone can't read (or swap in) these rows
    const other = createDeviceKV({ secure: ss, db, owner: 'user-2' });
    assert.equal(await other.get('session:bob'), null);
    db.raw.prepare("UPDATE e2ee_kv SET owner = 'user-2'").run();
    await assert.rejects(() => other.get('session:bob'));
  });

  it('message db: pages newest-first, search, unread, seen envelopes, control outbox', async () => {
    const mdb = createMessageDb(sqlite());
    mdb.setOwner('me-1');
    const msgs: Message[] = Array.from({ length: 150 }, (_, i) => ({ id: `m${i}`, chatId: 'c', senderId: i % 2 ? 'me' : 'u', kind: 'text', text: i === 42 ? 'find the banyan tree' : `msg ${i}`, createdAt: 1000 + i, server: true }));
    await mdb.upsert(msgs);
    const p1 = await mdb.page('c', { limit: 100 });
    assert.equal(p1.messages.length, 100);
    assert.equal(p1.hasMore, true);
    assert.equal(p1.messages[99].id, 'm149');
    const p2 = await mdb.page('c', { before: p1.messages[0].createdAt, limit: 100 });
    assert.equal(p2.messages.length, 50);
    assert.equal(p2.hasMore, false);
    assert.deepEqual((await mdb.search('banyan')).map((m) => m.id), ['m42']);
    await mdb.setUnread('c', 3);
    assert.deepEqual(await mdb.unreadMap(), { c: 3 });
    assert.equal(await mdb.isSeen('env-1'), false);
    await mdb.markSeen('env-1');
    assert.equal(await mdb.isSeen('env-1'), true);
    await mdb.queueControl({ id: 'k1', chatId: 'c', target: 'chat', payload: { t: 'reaction', chatId: 'c', id: 'm1', emoji: '❤️' }, createdAt: 1 });
    assert.equal((await mdb.controls()).length, 1);
    await mdb.dropControl('k1');
    assert.equal((await mdb.controls()).length, 0);
    await mdb.clearChat('c', false);
    assert.equal(await mdb.count('c'), 0);
  });

  it('persister mirrors reducer changes into the database (send, status, delete)', async () => {
    const mdb = createMessageDb(sqlite());
    mdb.setOwner('me-1');
    const persister = createPersister(mdb);
    let state: AppState = initialState({ live: true });
    const dispatch = (a: Action) => {
      const prev = state;
      state = reducer(state, a);
      persister.apply(a, prev, state);
    };
    dispatch({ type: 'HYDRATE_CHATS', chats: [{ id: 'c', type: 'direct', title: 'Bob', avatarId: 'bob', memberIds: ['me', 'bob'], unread: 0 } as never] });
    const m: Message = { id: 'x1', clientId: 'x1', chatId: 'c', senderId: 'me', kind: 'text', text: 'saved locally', createdAt: 5, status: 'pending', local: true };
    dispatch({ type: 'ADD_MESSAGE', message: m });
    dispatch({ type: 'SET_STATUS', chatId: 'c', id: 'x1', status: 'sent' });
    await persister.flush();
    const row = await mdb.get('c', 'x1');
    assert.equal(row?.text, 'saved locally');
    assert.equal(row?.status, 'sent');
    assert.equal((row as Message & { local?: boolean }).local, undefined, 'view-only flags are not stored');
    dispatch({ type: 'DELETE', chatId: 'c', id: 'x1', forEveryone: false });
    await persister.flush();
    assert.equal(await mdb.get('c', 'x1'), null);
  });
});

/* ------------------------------ self-healing + hygiene ------------------------------ */
describe('Recovery and hygiene', () => {
  it('a broken session heals: receiver resets + sends a resync (fresh X3DH), sender keeps talking', async () => {
    const server = keyServer();
    const alice = device(server, 'alice');
    const bob = device(server, 'bob');
    await alice.e2ee.ensureKeys();
    await bob.e2ee.ensureKeys();
    await deliver(bob, 'alice', 'c', await alice.e2ee.encryptDirect('bob', text('c', 'm1', 'hi')));
    await deliver(alice, 'bob', 'c', await bob.e2ee.encryptDirect('alice', text('c', 'm2', 'hey')));
    // bob's session state is lost (e.g. storage glitch) — alice doesn't know
    await bob.kv.delete('session:alice');
    const lost = await alice.e2ee.encryptDirect('bob', text('c', 'm3', 'lost'));
    assert.equal(lost.type, 'msg');
    await assert.rejects(() => deliver(bob, 'alice', 'c', lost));
    // what the app does on a failure: reset + "resync" (goes out as a pre-key message)
    await bob.e2ee.resetSession('alice');
    const resync = await bob.e2ee.encryptDirect('alice', { t: 'resync', chatId: 'c' });
    assert.equal(resync.type, 'prekey');
    assert.deepEqual(await deliver(alice, 'bob', 'c', resync), { t: 'resync', chatId: 'c' });
    const after = await alice.e2ee.encryptDirect('bob', text('c', 'm4', 'back on track'));
    assert.equal(textOf(await deliver(bob, 'alice', 'c', after)), 'back on track');
  });

  it('a member who reinstalls gets the group key again (no permanent "can’t decrypt")', async () => {
    const server = keyServer();
    const a = device(server, 'a');
    const b = device(server, 'b');
    await a.e2ee.ensureKeys();
    await b.e2ee.ensureKeys();
    const [first] = await a.e2ee.encryptGroup('g', ['b'], text('g', 'm1', 'one'));
    await deliver(b, 'a', 'g', first);
    const b2 = device(server, 'b'); // reinstall: new identity, no keys
    await b2.e2ee.ensureKeys();
    await a.e2ee.checkIdentities(['b']);
    const [next] = await a.e2ee.encryptGroup('g', ['b'], text('g', 'm2', 'two'));
    assert.ok(JSON.parse(next.body).d, 'the group key is handed over again');
    assert.equal(textOf(await deliver(b2, 'a', 'g', next)), 'two');
  });

  it('a member who asks (resync) gets the group key again', async () => {
    const server = keyServer();
    const a = device(server, 'a');
    const b = device(server, 'b');
    await a.e2ee.ensureKeys();
    await b.e2ee.ensureKeys();
    const m1 = await a.e2ee.encryptGroup('g', ['b'], text('g', 'm1', 'one'));
    await deliver(b, 'a', 'g', m1[0]);
    await a.e2ee.distributed('g', m1);
    for (const k of await b.kv.list('skin:')) await b.kv.delete(k); // lost it
    const [lost] = await a.e2ee.encryptGroup('g', ['b'], text('g', 'm2', 'two'));
    await assert.rejects(() => deliver(b, 'a', 'g', lost), /unknown_sender_key/);
    await a.e2ee.resendGroupKey('g', 'b');
    const [again] = await a.e2ee.encryptGroup('g', ['b'], text('g', 'm3', 'three'));
    assert.equal(textOf(await deliver(b, 'a', 'g', again)), 'three');
  });

  it('diagnostic logs never contain key material, ciphertext or message text', async () => {
    const { formatLine } = await import('@/lib/logger');
    const key = toB64(new Uint8Array(32).fill(200));
    const line = formatLine('warn', 'e2ee_test', {
      errorCode: 'decrypt_failed', priv: key, iv: 'AAAAAAAAAAAAAAAA', ciphertext: key, text: 'my secret', detail: `failed with ${key} and ${key.slice(0, 30)}`,
    } as never, new Date(0));
    assert.ok(!line.includes(key) && !line.includes(key.slice(0, 30)), line);
    assert.ok(!line.includes('my secret'));
    assert.ok(line.includes('decrypt_failed'));
  });
});

describe('Verify security code · scanning', () => {
  it('a scanned QR matches only the same 60-digit code', async () => {
    const { safetyQrCheck, safetyQrPayload } = await import('@/lib/e2ee/safetyNumber');
    const n = '1'.repeat(60);
    assert.equal(safetyQrCheck(safetyQrPayload(n).toUpperCase(), n), 'match');
    assert.equal(safetyQrCheck(safetyQrPayload('2'.repeat(60)), n), 'mismatch');
    assert.equal(safetyQrCheck('https://example.com', n), 'not-a-code');
  });
});
