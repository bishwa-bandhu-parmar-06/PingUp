/// <reference types="node" />
/**
 * Disappearing messages: per-chat timer state + notice, expiry stamped only on messages sent while it's
 * on (exact for 24 h / 7 d / 90 d), carried in the encrypted payload, expired messages hidden at once
 * and purged from the phone's database with their media files, backups never including them.
 * Real SQLite (node:sqlite) and a real temp-folder file store.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Chat, Message } from '@/data/types';
import {
  defaultToSeconds, isExpired, isTimerNotice, nextExpiry, secondsToDefault, stampExpiry, timerLabel, timerNotice, timerNoticeText, ttlOf, visibleMessages,
} from '@/lib/disappearing';
import { parsePayload } from '@/lib/e2ee/protocol';
import { createCatalog, type SqlDb } from '@/lib/storage/catalog';
import { createMediaStore, type FileStore } from '@/lib/storage/mediaStore';
import { createMessageDb } from '@/lib/storage/messageDb';
import { createBackupManager } from '@/lib/backup/manager';
import { toChat, toMessage, type ChatDTO, type MessageDTO } from '@/services/api/mappers';
import { initialState, reducer } from '@/store/reducer';

const H24 = 86_400;
const D7 = 604_800;
const D90 = 7_776_000;
const T0 = 1_700_000_000_000;

function sqlite(raw = new DatabaseSync(':memory:')): SqlDb & { raw: DatabaseSync } {
  return {
    raw,
    execAsync: async (sql) => { raw.exec(sql); },
    runAsync: async (sql, p) => { const r = raw.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => raw.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (raw.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}

const tmpRoots: string[] = [];
after(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });
function tempFiles(remote: Map<string, Buffer>): FileStore & { dir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-dm-'));
  tmpRoots.push(base);
  const dir = path.join(base, 'PingUp');
  const abs = (rel: string) => path.join(dir, ...rel.split('/'));
  const rootUri = pathToFileURL(dir).href + '/';
  const fromUri = (uri: string) => (uri.startsWith('file:') ? new URL(uri).pathname.replace(/^\/([A-Za-z]:)/, '$1') : uri);
  return {
    dir,
    rootUri,
    ensureFolders: async () => { for (const f of ['Media/Sent', 'Media/Received', 'Recordings', 'Logs']) fs.mkdirSync(abs(f), { recursive: true }); },
    uriOf: (rel) => rootUri + rel,
    copyIn: async (src, rel) => { fs.copyFileSync(fromUri(src), abs(rel)); return { size: fs.statSync(abs(rel)).size }; },
    moveIn: async (src, rel) => { fs.renameSync(fromUri(src), abs(rel)); return { size: fs.statSync(abs(rel)).size }; },
    download: async (url, rel) => {
      const body = remote.get(url);
      if (!body) throw new Error('404');
      fs.writeFileSync(abs(rel), body);
      return { size: body.length };
    },
    remove: async (rel) => { fs.rmSync(abs(rel), { force: true }); },
    rename: async (rel, to) => { fs.renameSync(abs(rel), abs(to)); },
    exists: (rel) => fs.existsSync(abs(rel)),
    list: (rel) => (fs.existsSync(abs(rel)) ? fs.readdirSync(abs(rel)).map((name) => ({ name, size: fs.statSync(path.join(abs(rel), name)).size })) : []),
  };
}

let n = 0;
const msg = (over: Partial<Message> = {}): Message => ({ id: `m${++n}`, chatId: 'c1', senderId: 'me', kind: 'text', text: `hello ${n}`, createdAt: T0 + n, status: 'read', server: true, ...over });
const chatDto = (over: Partial<ChatDTO> = {}): ChatDTO => ({
  id: 'c1', type: 'direct', title: 'Rahul', description: null, avatarUrl: null, isSelf: false, peer: { id: 'u_rahul', name: 'Rahul', username: 'rahul', about: '', avatarUrl: null },
  pinned: false, muted: false, archived: false, markedUnread: false, favorite: false, left: false, role: 'member', unreadCount: 0, lastMessage: null,
  lastActivityAt: new Date(T0).toISOString(), disappearingSeconds: 0, ...over,
} as unknown as ChatDTO);

/* ------------------------------------------------------------------ */
describe('timer rules', () => {
  it('labels, the Privacy default ↔ seconds, and the notice wording', () => {
    assert.equal(timerLabel(H24), '24 hours');
    assert.equal(timerLabel(D7), '7 days');
    assert.equal(timerLabel(D90), '90 days');
    assert.equal(timerLabel(0), 'Off');
    assert.equal(timerLabel(undefined), 'Off');
    for (const v of ['off', '24h', '7d', '90d'] as const) assert.equal(secondsToDefault(defaultToSeconds(v)), v);
    assert.equal(secondsToDefault(123), 'off');
    assert.equal(timerNotice('You', H24), 'You turned on disappearing messages. New messages will disappear from this chat after 24 hours.');
    assert.equal(timerNotice('Rahul', 0), 'Rahul turned off disappearing messages.');
    assert.ok(isTimerNotice(timerNoticeText(D7)));
    assert.ok(isTimerNotice('turned on disappearing messages (24 hours)'), 'older wording still recognised');
    assert.equal(isTimerNotice('added Priya'), false);
  });
});

describe('a timer change', () => {
  it('updates the chat and adds the centred notice (demo / this phone)', () => {
    let s = initialState();
    const chat = s.chats[0];
    const notice: Message = { id: 't1', chatId: chat.id, senderId: 'system', kind: 'system', createdAt: T0, text: timerNoticeText(H24), actorId: 'me', notice: 'timer' };
    s = reducer(s, { type: 'SET_CHAT_TIMER', chatId: chat.id, seconds: H24, notice });
    assert.equal(s.chats.find((c) => c.id === chat.id)!.disappearingSeconds, H24);
    const last = s.messages[chat.id]!.at(-1)!;
    assert.equal(last.notice, 'timer');
    assert.equal(last.kind, 'system');
    assert.equal(last.expiresAt, undefined, 'notices never disappear');
    // idempotent
    assert.equal(reducer(s, { type: 'SET_CHAT_TIMER', chatId: chat.id, seconds: H24, notice }).messages[chat.id]!.length, s.messages[chat.id]!.length);
  });
  it('from the other side: the server notice maps to a timer notice with its actor, and the chat carries the timer', () => {
    const dto = { id: 'sys1', chatId: 'c1', senderId: 'u_rahul', kind: 'system', text: timerNoticeText(0), createdAt: new Date(T0).toISOString() } as unknown as MessageDTO;
    const m = toMessage(dto, 'u_me');
    assert.equal(m.notice, 'timer');
    assert.equal(m.actorId, 'u_rahul');
    assert.equal(m.text, 'turned off disappearing messages.');
    assert.equal(toChat(chatDto({ disappearingSeconds: D7 }), 'u_me', T0).disappearingSeconds, D7);
    assert.equal(toChat(chatDto({ disappearingSeconds: 0 }), 'u_me', T0).disappearingSeconds, 0);
  });
});

describe('expiry is stamped only while the timer is on', () => {
  const chatWith = (seconds: number) => {
    const s0 = initialState();
    const chat = s0.chats[0];
    return { s: reducer(s0, { type: 'UPDATE_CHAT', chatId: chat.id, patch: { disappearingSeconds: seconds } as Partial<Chat> }), chatId: chat.id };
  };
  it('messages sent before the timer have no expiresAt and never expire', () => {
    const { s, chatId } = chatWith(0);
    const before = msg({ chatId, createdAt: T0 });
    const next = reducer(s, { type: 'ADD_MESSAGE', message: before });
    const saved = next.messages[chatId]!.find((m) => m.id === before.id)!;
    assert.equal(saved.expiresAt, undefined);
    assert.equal(isExpired(saved, T0 + 1000 * D90 * 10), false);
    // turning the timer on later doesn't touch it
    const on = reducer(next, { type: 'UPDATE_CHAT', chatId, patch: { disappearingSeconds: H24 } });
    assert.equal(on.messages[chatId]!.find((m) => m.id === before.id)!.expiresAt, undefined);
  });
  for (const [seconds, label] of [[H24, '24 hours'], [D7, '7 days'], [D90, '90 days']] as const) {
    it(`messages sent with ${label} get exactly sentAt + ${label}`, () => {
      const { s, chatId } = chatWith(seconds);
      const m = msg({ chatId, createdAt: T0, kind: 'image', media: { localUri: 'file:///x.jpg', mimeType: 'image/jpeg' } });
      const saved = reducer(s, { type: 'ADD_MESSAGE', message: m }).messages[chatId]!.find((x) => x.id === m.id)!;
      assert.equal(saved.expiresAt, T0 + seconds * 1000);
      assert.equal(ttlOf(saved), seconds, 'the encrypted payload carries the same duration');
    });
  }
  it('received messages and system notices are not stamped by my timer', () => {
    assert.equal(stampExpiry(msg({ kind: 'system', senderId: 'system' }), H24).expiresAt, undefined);
    const { s, chatId } = chatWith(H24);
    const theirs = msg({ chatId, senderId: 'u_rahul' });
    assert.equal(reducer(s, { type: 'ADD_MESSAGE', message: theirs }).messages[chatId]!.find((x) => x.id === theirs.id)!.expiresAt, undefined);
  });
});

describe('encrypted payload', () => {
  const base = { t: 'msg', chatId: 'c1', id: 'm1', kind: 'text', at: T0, text: 'hi' };
  it('accepts only the allowed timers', () => {
    assert.ok(parsePayload(JSON.stringify(base)));
    for (const ttl of [H24, D7, D90]) assert.equal((parsePayload(JSON.stringify({ ...base, ttl })) as { ttl?: number }).ttl, ttl);
    assert.equal(parsePayload(JSON.stringify({ ...base, ttl: 5 })), null);
    assert.equal(parsePayload(JSON.stringify({ ...base, ttl: '86400' })), null);
  });
  it('the server DTO expiry maps onto the message (server mode)', () => {
    const exp = new Date(T0 + H24 * 1000).toISOString();
    const m = toMessage({ id: 'x', chatId: 'c1', senderId: 'u_rahul', kind: 'text', text: 'hi', createdAt: new Date(T0).toISOString(), expiresAt: exp, reactions: [] } as unknown as MessageDTO, 'u_me');
    assert.equal(m.expiresAt, T0 + H24 * 1000);
  });
});

describe('expired messages are hidden', () => {
  it('in memory: EXPIRE drops them, the preview falls back, the next expiry is known', () => {
    let s = initialState();
    const chat = { id: 'dm-test' };
    const keep = msg({ chatId: chat.id, text: 'stays', createdAt: T0 });
    const gone = msg({ chatId: chat.id, text: 'poof', createdAt: T0 + 5, expiresAt: T0 + 10_000 });
    s = reducer(s, { type: 'UPSERT_MESSAGE', message: keep, now: T0 });
    s = reducer(s, { type: 'UPSERT_MESSAGE', message: gone, now: T0 });
    assert.equal(nextExpiry(Object.values(s.messages), T0), T0 + 10_000);
    assert.equal(visibleMessages(s.messages[chat.id]!, T0 + 9_999).length, s.messages[chat.id]!.length);
    const after = reducer(s, { type: 'EXPIRE', now: T0 + 10_000 });
    assert.ok(!after.messages[chat.id]!.some((m) => m.id === gone.id));
    assert.ok(after.messages[chat.id]!.some((m) => m.id === keep.id));
    assert.equal(after.messages[chat.id]!.at(-1)!.text, 'stays', 'the preview falls back to what is left');
    assert.equal(reducer(after, { type: 'EXPIRE', now: T0 + 10_000 }), after, 'nothing more to drop → same state');
  });

  it('in the phone database: history, previews, search, browse, starred and counts skip them', async () => {
    const clock = { t: T0 };
    const db = createMessageDb(sqlite(), () => clock.t);
    db.setOwner('u_me');
    await db.upsert([
      msg({ id: 'old', text: 'before the timer', createdAt: T0 - 10 }),
      msg({ id: 'exp', text: 'secret plan', createdAt: T0, expiresAt: T0 + 1_000, starred: true }),
    ]);
    assert.equal((await db.page('c1')).messages.length, 2);
    clock.t = T0 + 1_000;
    assert.deepEqual((await db.page('c1')).messages.map((m) => m.id), ['old']);
    assert.equal((await db.latestPerChat())[0].id, 'old', 'the preview falls back to the newest message still here');
    assert.equal((await db.search('secret')).length, 0);
    assert.equal((await db.browse({ term: 'secret' })).length, 0);
    assert.equal((await db.starred()).length, 0, 'starred messages disappear too (no keep)');
    assert.equal(await db.count('c1'), 1);
    assert.equal(await db.get('c1', 'exp'), null);
  });

  it('migrates an older install: adds the nullable expires_at column and keeps its rows', async () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec(`CREATE TABLE local_messages (owner TEXT NOT NULL, chat_id TEXT NOT NULL, id TEXT NOT NULL, sender_id TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT,
      starred INTEGER NOT NULL DEFAULT 0, search TEXT, data TEXT NOT NULL, PRIMARY KEY (owner, chat_id, id))`);
    raw.prepare('INSERT INTO local_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('u_me', 'c1', 'legacy', 'me', T0, 'read', 0, 'hi', JSON.stringify(msg({ id: 'legacy' })));
    const db = createMessageDb(sqlite(raw), () => T0);
    db.setOwner('u_me');
    assert.equal((await db.page('c1')).messages.length, 1);
    const cols = raw.prepare('PRAGMA table_info(local_messages)').all() as { name: string; notnull: number }[];
    const col = cols.find((c) => c.name === 'expires_at');
    assert.ok(col);
    assert.equal(col.notnull, 0);
    // opening it again is a no-op
    const again = createMessageDb(sqlite(raw), () => T0);
    again.setOwner('u_me');
    assert.equal(await again.count(), 1);
  });
});

describe('expired messages are purged with their media', () => {
  it('purgeExpired deletes the rows; the media store deletes their files (sent and received)', async () => {
    const remote = new Map([['https://cdn.example/m/in.jpg', Buffer.alloc(900, 5)]]);
    const files = tempFiles(remote);
    const catalog = createCatalog(sqlite());
    const store = createMediaStore({ files, catalog, ack: () => {}, now: () => T0 });
    await store.hydrate();
    // a photo I sent (kept by client id) and one I received (kept by message id)
    const pick = path.join(os.tmpdir(), `dm-pick-${Date.now()}.jpg`);
    fs.writeFileSync(pick, Buffer.alloc(400, 1));
    const sentUri = await store.saveSent({ clientId: 'mine1', chatId: 'c1', localUri: pathToFileURL(pick).href, mimeType: 'image/jpeg' });
    fs.rmSync(pick);
    const gotUri = await store.ensureReceived({ messageId: 'theirs1', chatId: 'c1', url: 'https://cdn.example/m/in.jpg', mimeType: 'image/jpeg' });
    assert.ok(sentUri && gotUri);

    const clock = { t: T0 };
    const db = createMessageDb(sqlite(), () => clock.t);
    db.setOwner('u_me');
    await db.upsert([
      msg({ id: 'mine1', clientId: 'mine1', kind: 'image', media: { mimeType: 'image/jpeg', localUri: sentUri }, createdAt: T0, expiresAt: T0 + H24 * 1000 }),
      msg({ id: 'theirs1', senderId: 'u_rahul', kind: 'image', media: { url: 'https://cdn.example/m/in.jpg', mimeType: 'image/jpeg' }, createdAt: T0, expiresAt: T0 + H24 * 1000 }),
      msg({ id: 'keep', text: 'no timer', createdAt: T0 }),
    ]);
    assert.equal(await db.nextExpiry(), T0 + H24 * 1000);
    assert.deepEqual(await db.purgeExpired(), [], 'nothing expired yet');

    clock.t = T0 + H24 * 1000;
    const gone = await db.purgeExpired();
    assert.deepEqual(gone.map((g) => g.id).sort(), ['mine1', 'theirs1']);
    assert.ok(gone.every((g) => g.hadMedia));
    assert.equal(await store.removeForMessages(gone), 2);
    assert.equal(store.localUri({ clientId: 'mine1' }), undefined);
    assert.equal(store.localUri({ id: 'theirs1' }), undefined);
    assert.equal(files.list('Media/Sent').length, 0);
    assert.equal(files.list('Media/Received').length, 0);
    assert.equal((await catalog.listMedia('sent')).length + (await catalog.listMedia('received')).length, 0);
    // the rows are really gone (not just hidden) and the rest stays
    assert.equal(await db.count(), 1);
    assert.equal(await db.nextExpiry(), undefined);
  });
});

describe('backups skip expired messages', () => {
  it('export leaves them out, and a restore never brings back one that expired since', async () => {
    const clock = { t: T0 };
    const db = createMessageDb(sqlite(), () => clock.t);
    db.setOwner('u_me');
    await db.upsert([
      msg({ id: 'plain', createdAt: T0 }),
      msg({ id: 'soon', createdAt: T0, expiresAt: T0 + 1_000 }),
      msg({ id: 'later', createdAt: T0, expiresAt: T0 + 60_000 }),
    ]);
    clock.t = T0 + 1_000;
    const exported = await db.exportOwner('u_me');
    assert.deepEqual(exported.messages.map((m) => m.id).sort(), ['later', 'plain']);

    // through the real backup manager: the file holds 2 messages; restored later, 'later' has expired too
    const files = new Map<string, Uint8Array>();
    const kv = new Map<string, string>();
    const backupFs = { list: async () => [...files.keys()], read: async (k: string) => files.get(k)!, write: async (k: string, b: Uint8Array) => void files.set(k, b), remove: async (k: string) => void files.delete(k), size: async (k: string) => files.get(k)?.length };
    const prefs = { get: async (k: string) => kv.get(k) ?? null, set: async (k: string, v: string) => void kv.set(k, v) };
    const secrets = { getItemAsync: async (k: string) => kv.get(k) ?? null, setItemAsync: async (k: string, v: string) => void kv.set(k, v), deleteItemAsync: async (k: string) => void kv.delete(k) };
    const mgr = createBackupManager({ fs: backupFs, prefs, secrets, data: db, now: () => clock.t, kdfCost: { N: 16, r: 8, p: 1 } });
    assert.equal((await mgr.enable('u_me', 'correct horse battery')).messages, 2);

    clock.t = T0 + 60_000;
    const fresh = createMessageDb(sqlite(), () => clock.t);
    const mgr2 = createBackupManager({ fs: backupFs, prefs, secrets, data: fresh, now: () => clock.t, kdfCost: { N: 16, r: 8, p: 1 } });
    const r = await mgr2.onSignedIn('u_me');
    assert.equal(r.own, 'restored');
    fresh.setOwner('u_me');
    assert.deepEqual((await fresh.page('c1')).messages.map((m) => m.id), ['plain']);
  });
});
