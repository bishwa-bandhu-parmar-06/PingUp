/** Fixes for the High findings of the QA audit (Dec 2026): deep links behind the session check, the offline
 *  cold-start cache (snapshots + expired statuses dropped), and composer drafts. */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { chatDrafts } from '@/lib/chatExtras';
import { gateRoute, takePendingLink } from '@/lib/deepLinks';
import type { SqlDb } from '@/lib/storage/catalog';
import { createMessageDb } from '@/lib/storage/messageDb';
import { freshFeed, type StatusFeedDTO } from '@/services/api/mappers';

function sqlite(db = new DatabaseSync(':memory:')): SqlDb {
  return {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}

describe('deep links wait for the session check', () => {
  it('signed out: every link lands on the splash screen (→ Log in)', () => {
    assert.equal(gateRoute('/chat/abc', { initial: true, signedIn: false }), '/');
    assert.equal(gateRoute('/settings', { initial: false, signedIn: false }), '/');
    assert.equal(takePendingLink(), null, 'nothing remembered for later');
  });
  it('signed in, cold start: splash first, then the linked screen once', () => {
    assert.equal(gateRoute('/chat/abc', { initial: true, signedIn: true }), '/');
    assert.equal(takePendingLink(), '/chat/abc');
    assert.equal(takePendingLink(), null);
  });
  it('signed in, app already open: straight to the screen', () => {
    assert.equal(gateRoute('/status/xyz', { initial: false, signedIn: true }), '/status/xyz');
    assert.equal(takePendingLink(), null);
  });
  it('Chats itself is not pushed again on top of Chats', () => {
    gateRoute('/chats', { initial: true, signedIn: true });
    assert.equal(takePendingLink(), null);
  });
});

describe('offline cold start: home screens from this phone', () => {
  it('snapshots are kept per account and overwritten on refresh', async () => {
    const db = createMessageDb(sqlite(), () => 1_000);
    db.setOwner('alice');
    assert.equal(await db.loadSnapshot('chats'), null);
    await db.saveSnapshot('chats', '[{"id":"c1"}]');
    await db.saveSnapshot('chats', '[{"id":"c2"}]');
    assert.deepEqual(await db.loadSnapshot('chats'), { data: '[{"id":"c2"}]', savedAt: 1_000 });
    db.setOwner('bob');
    assert.equal(await db.loadSnapshot('chats'), null, 'another account never sees it');
  });

  it('a cached status feed drops what expired while the phone was offline', () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 22, h)).toISOString();
    const st = (id: string, expiresAt: string, viewed = false) => ({ id, expiresAt, viewed } as unknown as StatusFeedDTO['updates'][number]['statuses'][number]);
    const feed = {
      mine: [{ ...st('m1', at(5)) }, { ...st('m2', at(20)) }],
      updates: [
        { user: { id: 'u1' }, muted: false, allViewed: false, lastAt: at(1), statuses: [st('a', at(5)), st('b', at(20), true)] },
        { user: { id: 'u2' }, muted: false, allViewed: false, lastAt: at(1), statuses: [st('c', at(5))] },
      ],
    } as unknown as StatusFeedDTO;
    const f = freshFeed(feed, Date.UTC(2026, 11, 22, 10));
    assert.deepEqual(f.mine.map((s) => s.id), ['m2']);
    assert.deepEqual(f.updates.map((u) => u.user.id), ['u1'], 'someone with nothing left disappears');
    assert.deepEqual(f.updates[0].statuses.map((s) => s.id), ['b']);
    assert.equal(f.updates[0].allViewed, true, 'only viewed ones are left');
  });
});

describe('composer drafts', () => {
  it('kept per chat, emptied text forgets it, cleared on sign-out', () => {
    chatDrafts.set('c1', 'half a sentence');
    chatDrafts.set('c2', 'other');
    assert.equal(chatDrafts.get('c1'), 'half a sentence');
    chatDrafts.set('c2', '');
    assert.equal(chatDrafts.get('c2'), '');
    chatDrafts.clear();
    assert.equal(chatDrafts.get('c1'), '');
  });
});
