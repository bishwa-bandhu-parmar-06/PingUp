/// <reference types="node" />
/** Chat lock (WhatsApp-style) + the removal of "Restricted chats". */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { Chat, Message } from '@/data/types';
import { decodeBackup, deriveBackupKey, encodeBackup, newKdf } from '@/lib/backup/format';
import { createBackupManager, type BackupFs } from '@/lib/backup/manager';
import {
  BACKGROUND_GRACE_MS, createLockSession, LOCKED_TITLE, lockedRowVisible, makeSecret, notificationFor, onlyLocked, parseSecret,
  secretMatches, secretProblem, withoutLocked,
} from '@/lib/chatLockCore';
import { filterMessages } from '@/lib/globalSearch';
import type { SqlDb } from '@/lib/storage/catalog';
import { createMessageDb } from '@/lib/storage/messageDb';
import { archivedSummary, filterChats } from '@/store/reducer';

const ALICE = 'u_alice';
const PASS = 'correct horse battery';
const TINY = { N: 16, r: 8, p: 1 };

function rawDb() { return new DatabaseSync(':memory:'); }
function sqlite(db = rawDb()): SqlDb {
  return {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}
const chat = (id: string, over: Partial<Chat> = {}): Chat => ({
  id, type: 'direct', title: `Chat ${id}`, preview: '', avatarId: `u_${id}`, unread: 0, ...over,
} as Chat);
let n = 0;
const msg = (chatId: string, text: string): Message => ({ id: `m${++n}`, chatId, senderId: 'u_x', kind: 'text', text, createdAt: 1_000 + n, status: 'read' } as Message);
const sha = async (s: string) => createHash('sha256').update(s).digest('hex');

describe('Chat lock hides chats from the normal Chats list and search', () => {
  const chats = [chat('a'), chat('b', { title: 'Secret project' }), chat('c', { archived: true }), chat('d', { archived: true, title: 'Secret archive' })];
  const locked = new Set(['b', 'd']);

  it('the Chats list, the archive and their counts skip locked chats', () => {
    const visible = withoutLocked(chats, locked);
    assert.deepEqual(filterChats(visible).map((c) => c.id), ['a']);
    assert.equal(archivedSummary(visible).total, 1, 'a locked archived chat isn’t counted under Archived');
    assert.deepEqual(onlyLocked(chats, locked).map((c) => c.id), ['b', 'd'], 'the Locked chats screen shows exactly them');
  });

  it('search finds neither the locked chat nor its messages', () => {
    const visible = withoutLocked(chats, locked);
    assert.deepEqual([...filterChats(visible, { term: 'secret' }), ...filterChats(visible, { term: 'secret', archived: true })], []);
    // message hits are shown only for a chat that's searchable (search.tsx maps hits → chat)
    const hits = filterMessages({ a: [msg('a', 'nothing here')], b: [msg('b', 'the secret plan')] }, { term: 'secret', filter: null });
    const byId = new Map(visible.map((c) => [c.id, c]));
    assert.equal(hits.length, 1);
    assert.deepEqual(hits.filter((m) => byId.has(m.chatId)), [], 'the locked chat’s message is dropped');
  });

  it('unlocking puts the chat back', () => {
    const visible = withoutLocked(chats, new Set(['d']));
    assert.deepEqual(filterChats(visible).map((c) => c.id), ['a', 'b']);
    assert.deepEqual(filterChats(visible, { term: 'secret' }).map((c) => c.id), ['b']);
  });

  it('the "Locked chats (n)" row shows only with locked chats, unless a secret code hides it', () => {
    assert.equal(lockedRowVisible(0, { hasSecretCode: false, hideRow: false }), false);
    assert.equal(lockedRowVisible(2, { hasSecretCode: false, hideRow: false }), true);
    assert.equal(lockedRowVisible(2, { hasSecretCode: true, hideRow: true }), false);
    assert.equal(lockedRowVisible(2, { hasSecretCode: false, hideRow: true }), true, 'hiding needs a secret code');
  });
});

describe('Chat lock storage (SQLite, per account)', () => {
  it('stores 0/1 per chat per owner, default 0', async () => {
    const raw = rawDb();
    const alice = createMessageDb(sqlite(raw));
    alice.setOwner(ALICE);
    await alice.setUnread('c1', 3);
    assert.deepEqual(await alice.lockedChats(), [], 'default: not locked');
    await alice.setLocked('c1', true);
    await alice.setLocked('c2', true);
    assert.deepEqual((await alice.lockedChats()).sort(), ['c1', 'c2']);
    assert.deepEqual(await alice.unreadMap(), { c1: 3, c2: 0 }, 'locking keeps the unread count');
    await alice.setLocked('c2', false);
    assert.deepEqual(await alice.lockedChats(), ['c1']);

    const bob = createMessageDb(sqlite(raw));
    bob.setOwner('u_bob');
    assert.deepEqual(await bob.lockedChats(), [], 'another account on the phone sees none of Alice’s locks');
  });

  it('upgrades an install from before Chat lock without losing anything', async () => {
    const raw = rawDb();
    raw.exec('CREATE TABLE local_chats (owner TEXT NOT NULL, chat_id TEXT NOT NULL, unread INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (owner, chat_id))');
    raw.exec(`INSERT INTO local_chats (owner, chat_id, unread) VALUES ('${ALICE}', 'old', 5)`);
    const db = createMessageDb(sqlite(raw));
    db.setOwner(ALICE);
    assert.deepEqual(await db.unreadMap(), { old: 5 });
    assert.deepEqual(await db.lockedChats(), []);
    await db.setLocked('old', true);
    assert.deepEqual(await db.lockedChats(), ['old']);
  });
});

describe('PingUpBackup keeps Chat lock', () => {
  function memFs(): BackupFs {
    const files = new Map<string, Uint8Array>();
    return { list: async () => [...files.keys()], read: async (f) => files.get(f)!, write: async (f, b) => void files.set(f, b), remove: async (f) => void files.delete(f), size: async (f) => files.get(f)?.length };
  }
  const kv = () => {
    const m = new Map<string, string>();
    return { m, prefs: { get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: string) => void m.set(k, v) },
      secrets: { getItemAsync: async (k: string) => m.get(k) ?? null, setItemAsync: async (k: string, v: string) => void m.set(k, v), deleteItemAsync: async (k: string) => void m.delete(k) } };
  };

  it('a restore brings back which chats are locked — and only ids, no code', async () => {
    const fs = memFs();
    const prefs = kv();
    const keystore = kv();
    const db = createMessageDb(sqlite());
    db.setOwner(ALICE);
    await db.upsert([msg('c1', 'hi'), msg('c2', 'private')]);
    await db.setLocked('c2', true);
    const mgr = createBackupManager({ fs, prefs: prefs.prefs, secrets: keystore.secrets, data: db, now: () => 1_700_000_000_000, kdfCost: TINY });
    await mgr.enable(ALICE, PASS);

    const fresh = createMessageDb(sqlite());
    const mgr2 = createBackupManager({ fs, prefs: prefs.prefs, secrets: keystore.secrets, data: fresh, now: () => 1_700_000_000_000, kdfCost: TINY });
    assert.equal((await mgr2.onSignedIn(ALICE)).own, 'restored');
    fresh.setOwner(ALICE);
    assert.deepEqual(await fresh.lockedChats(), ['c2']);
  });

  it('the payload holds lock ids only; an old backup without them restores fine; restore never unlocks', async () => {
    const db = createMessageDb(sqlite());
    db.setOwner(ALICE);
    await db.upsert([msg('c1', 'x')]);
    await db.setLocked('c1', true);
    const out = await db.exportOwner(ALICE);
    assert.deepEqual(out.locked, ['c1']);
    const kdf = newKdf(TINY);
    const key = await deriveBackupKey(PASS, kdf);
    const payload = decodeBackup(encodeBackup(key, kdf, { v: 1, ownerId: ALICE, createdAt: 1, ...out }), key, ALICE);
    assert.deepEqual(Object.keys(payload).sort(), ['createdAt', 'extras', 'locked', 'messages', 'ownerId', 'unread', 'v']);
    // extras are broadcast lists and sticker packs only, never lock data
    assert.ok(Object.keys(payload.extras ?? {}).every((k) => /^(broadcasts|stickers)/.test(k)));
    assert.ok(!/secret|salt|hash|biometric|pin/i.test(JSON.stringify(Object.keys(payload))));

    // old backup (no `locked`) into a phone that has c1 locked: still locked
    const n2 = await db.importOwner(ALICE, { messages: [msg('c1', 'y')], unread: {} });
    assert.equal(n2, 1);
    assert.deepEqual(await db.lockedChats(), ['c1']);
    // junk in `locked` is ignored
    await db.importOwner(ALICE, { messages: [], unread: {}, locked: [42 as unknown as string, '', 'c9'] });
    assert.deepEqual((await db.lockedChats()).sort(), ['c1', 'c9']);
  });
});

describe('notifications for a locked chat hide who and what', () => {
  const isLocked = (id: string) => id === 'locked';
  it('masks the sender, the preview, the photo and the deep link', () => {
    const n = notificationFor({ chatId: 'locked', personId: 'u_ravi', title: 'Ravi', body: 'Meet at 6?', href: '/chat/locked' }, isLocked);
    assert.equal(n.title, LOCKED_TITLE);
    assert.equal(n.body, '1 new message');
    assert.equal(n.href, '/chats', 'tapping opens Chats, not the locked chat');
    assert.notEqual(n.personId, 'u_ravi');
    assert.ok(!JSON.stringify(n).includes('Ravi') && !JSON.stringify(n).includes('Meet'));
    assert.equal(notificationFor({ chatId: 'locked', title: 'Ravi', body: 'x' }, isLocked, 3).body, '3 new messages');
  });
  it('leaves other notifications alone', () => {
    const plain = { chatId: 'open', personId: 'u_a', title: 'Asha', body: 'Hello', href: '/chat/open' };
    assert.deepEqual(notificationFor(plain, isLocked), plain);
    const noChat = { personId: 'u_a', title: 'Asha', body: 'Missed voice call' };
    assert.deepEqual(notificationFor(noChat, isLocked), noChat);
  });
});

describe('unlock session: auto-relock', () => {
  it('relocks when the last locked screen is left', () => {
    const s = createLockSession();
    s.markUnlocked();
    const lockedList = s.hold();
    const lockedChat = s.hold(); // opened a chat from Locked chats
    lockedChat();
    assert.equal(s.isUnlocked(), true, 'back on Locked chats: still open');
    lockedList();
    assert.equal(s.isUnlocked(), false, 'back on Chats: locked again');
  });
  it('relocks after the app was in the background (not for a quick picker / the system prompt)', () => {
    let t = 0;
    const s = createLockSession(() => t);
    s.markUnlocked();
    s.onAppState('background'); t += 1_000; s.onAppState('active');
    assert.equal(s.isUnlocked(), true, 'a camera / file picker round trip');
    s.setAuthenticating(true);
    s.onAppState('background'); t += 20_000; s.onAppState('active');
    s.setAuthenticating(false);
    assert.equal(s.isUnlocked(), true, 'Android’s own PIN screen');
    s.onAppState('background'); t += BACKGROUND_GRACE_MS; s.onAppState('active');
    assert.equal(s.isUnlocked(), false);
  });
  it('a check that only locked / unlocked a chat doesn’t leave locked chats open', () => {
    const s = createLockSession();
    s.markUnlocked(); // "Lock chat" from the Chats list or a contact's page: nothing locked shows
    s.relockIfIdle();
    assert.equal(s.isUnlocked(), false, 'another locked chat must ask again');
    s.markUnlocked(); // locked from inside the chat: that chat screen holds the session
    const chatScreen = s.hold();
    s.relockIfIdle();
    assert.equal(s.isUnlocked(), true, 'the open chat stays open');
    chatScreen();
    assert.equal(s.isUnlocked(), false);
  });
});

describe('secret code', () => {
  it('is stored only as a salted hash and matches exactly (spaces around it ignored)', async () => {
    const s = await makeSecret('blue tiger 🐯', 'salt1', sha);
    assert.ok(!JSON.stringify(s).includes('tiger'));
    assert.notEqual((await makeSecret('blue tiger 🐯', 'salt2', sha)).hash, s.hash, 'salted');
    assert.equal(await secretMatches(s, '  blue tiger 🐯 ', sha), true);
    assert.equal(await secretMatches(s, 'Blue tiger 🐯', sha), false);
    assert.equal(await secretMatches(s, 'blue', sha), false);
    assert.equal(await secretMatches(null, 'blue tiger 🐯', sha), false);
    assert.deepEqual(parseSecret(JSON.stringify(s)), s);
    assert.equal(parseSecret('{oops'), null);
  });
  it('needs 4+ characters and a matching confirmation', () => {
    assert.match(secretProblem('abc'), /at least 4/);
    assert.match(secretProblem('abcd', 'abce'), /don’t match/);
    assert.equal(secretProblem('abcd', 'abcd'), '');
  });
});

describe('"Restricted chats" is gone', () => {
  const root = join(__dirname, '..', 'src');
  const files: string[] = [];
  const walk = (d: string) => readdirSync(d).forEach((f) => { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); });
  walk(root);
  it('no screen, toggle, pref or helper mentions it', () => {
    const left = files
      .filter((f) => !f.endsWith('legalDocs.generated.ts'))
      .filter((f) => !/backgroundHelp/.test(f)) // Android's background-restricted battery state // legal text: "we may restrict accounts" (moderation, unrelated)
      .flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => [f, i + 1, l] as const))
      .filter(([, , l]) => /restricted|setRestricted|Restrict this chat|Message preview hidden/i.test(l))
      // Android's own "background restricted" battery state (Settings › Notifications help card) is unrelated
      .filter(([, , l]) => !/background|bgRestricted|Unrestricted/i.test(l));
    assert.deepEqual(left.map(([f, i]) => `${f}:${i}`), []);
  });
  it('the old chat-lock entry points are replaced (no App lock "chat" mode, no prefs-based lock API)', () => {
    const src = files.map((f) => readFileSync(f, 'utf8')).join('\n');
    assert.ok(!/mode: 'chat'/.test(src));
    assert.ok(!/chatPrefs\.(isLocked|isUnlocked|markUnlocked|setLocked)/.test(src));
    assert.ok(!/useChatPrefs\(\)\.locked|prefs\.locked/.test(src));
  });
});

describe('secret code from search: its own hourly budget', () => {
  it('allows SEARCH_CHECKS_PER_HOUR checks an hour, then nothing until the oldest expires', async () => {
    const { takeSearchCheck, parseSearchChecks, SEARCH_CHECKS_PER_HOUR } = await import('../src/lib/chatLockCore');
    let log: number[] = [];
    const t0 = 1_000_000_000;
    for (let i = 0; i < SEARCH_CHECKS_PER_HOUR; i++) {
      const r = takeSearchCheck(log, t0 + i);
      assert.equal(r.allowed, true);
      log = r.next;
    }
    assert.equal(takeSearchCheck(log, t0 + 100).allowed, false);
    assert.equal(takeSearchCheck(log, t0 + 3_600_001).allowed, true, 'the oldest check aged out');
    // persisted form survives a restart; junk never means unlimited
    assert.deepEqual(parseSearchChecks(JSON.stringify(log)), log);
    assert.equal(takeSearchCheck(parseSearchChecks('{broken'), Date.now()).allowed, false);
    assert.deepEqual(parseSearchChecks(null), []);
  });
});
