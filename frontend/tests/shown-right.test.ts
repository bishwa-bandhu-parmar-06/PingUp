/// <reference types="node" />
/** Things that worked but were shown wrong: ticks, unread counts, previews, status viewers. */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { Chat, Message } from '@/data/types';
import { quoteText } from '@/components/screenLogic';
import type { SqlDb } from '@/lib/storage/catalog';
import { createMessageDb } from '@/lib/storage/messageDb';
import { addOp, chatOverlay, type PendingOp } from '@/store/pendingOps';
import { initialState, reducer } from '@/store/reducer';
import { groupTick } from '@/store/ticks';

const T0 = 1_700_000_000_000;
function sqlite(raw = new DatabaseSync(':memory:')): SqlDb {
  return {
    execAsync: async (sql) => { raw.exec(sql); },
    runAsync: async (sql, p) => { const r = raw.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => raw.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (raw.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}
const msg = (m: Partial<Message> & { id: string }): Message => ({ chatId: 'g', senderId: 'me', kind: 'text', text: 'hi', createdAt: T0, time: '', status: 'sent', ...m } as Message);

describe('group ticks', () => {
  const chat = { memberIds: ['me', 'a', 'b'] };
  it('need everyone in the group', () => {
    assert.equal(groupTick({ createdAt: T0, receipts: { delivered: ['a'], read: [] } }, chat), null);
    assert.equal(groupTick({ createdAt: T0, receipts: { delivered: ['a'], read: ['b'] } }, chat), 'delivered');
    assert.equal(groupTick({ createdAt: T0, receipts: { delivered: [], read: ['a', 'b'] } }, chat), 'read');
    assert.equal(groupTick({ createdAt: T0 }, { memberIds: ['me'] }), null, 'the member list is not loaded');
  });
  it('do not wait for someone who joined after the message', () => {
    const receipts = { delivered: [], read: ['a'] };
    assert.equal(groupTick({ createdAt: T0, receipts }, { ...chat, memberJoinedAt: { a: T0 - 1, b: T0 + 3_600_000 } }), 'read');
    assert.equal(groupTick({ createdAt: T0, receipts }, { ...chat, memberJoinedAt: { a: T0 - 1, b: T0 + 5_000 } }), null, 'clocks differ a little');
  });
  it('messages to look at again: mine, not finished, with a receipt', async () => {
    const db = createMessageDb(sqlite(), () => T0);
    db.setOwner('u');
    const receipts = { delivered: ['a'], read: [] };
    await db.upsert([
      msg({ id: 'm1', receipts }), msg({ id: 'm2' }), msg({ id: 'm3', status: 'read', receipts }), msg({ id: 'm4', senderId: 'a', receipts }), msg({ id: 'm5', chatId: 'other', receipts }),
    ]);
    assert.deepEqual((await db.withReceipts('g')).map((m) => m.id), ['m1']);
  });
});

it('expired messages say whether they were unread', async () => {
  let now = T0;
  const db = createMessageDb(sqlite(), () => now);
  db.setOwner('u');
  await db.upsert([
    msg({ id: 'new', senderId: 'a', expiresAt: T0 + 10 }), msg({ id: 'mine', expiresAt: T0 + 10 }), msg({ id: 'stays', senderId: 'a' }),
  ]);
  assert.equal(await db.unreadLeft('g'), 2);
  now = T0 + 10;
  assert.deepEqual(Object.fromEntries((await db.purgeExpired()).map((g) => [g.id, g.unread])), { new: true, mine: false });
  assert.equal(await db.unreadLeft('g'), 1);
});

it('a reaction to one status does not appear on another', () => {
  let s = reducer(initialState(), { type: 'SET_MY_VIEWERS', statusId: 's1', viewers: [{ personId: 'priya', time: 'now' }] });
  s = reducer(s, { type: 'INCOMING_STATUS_REACTION', statusId: 's2', personId: 'priya', emoji: '🔥', time: 'now' });
  assert.equal(s.myViewers[0].reaction, undefined);
  assert.equal(s.unseenReactions, 1);
  s = reducer(s, { type: 'INCOMING_STATUS_REACTION', statusId: 's1', personId: 'priya', emoji: '🔥', time: 'now' });
  assert.equal(s.myViewers[0].reaction, '🔥');
});

it('offline: a seen status and an accepted request wait once each', () => {
  let q: PendingOp[] = [];
  for (const op of [{ kind: 'viewStatus', id: 's' }, { kind: 'viewStatus', id: 's' }, { kind: 'acceptChat', chatId: 'c' }, { kind: 'acceptChat', chatId: 'c' }, { kind: 'viewStatus', id: 's2' }] as PendingOp[]) q = addOp(q, op);
  assert.equal(q.length, 3);
  assert.deepEqual(chatOverlay(q), [{ type: 'UPDATE_CHAT', chatId: 'c', patch: { accepted: true } }]);
});

it('an unnamed group keeps the title made from my own contacts', () => {
  const base = initialState();
  const g: Chat = { ...base.chats.find((c) => c.type === 'group')!, id: 'gx', named: false, title: 'Asha, Ravi' };
  const s = reducer({ ...base, chats: [g] }, { type: 'MERGE_CHATS', chats: [{ ...g, named: undefined, title: '+91 900' }] });
  assert.equal(s.chats.find((c) => c.id === 'gx')!.title, 'Asha, Ravi');
});

it('quotes show no formatting marks and keep spoilers hidden', () => {
  assert.equal(quoteText({ kind: 'text', text: '*hello*' } as never), 'hello');
  assert.doesNotMatch(quoteText({ kind: 'text', text: 'it was ||the butler||' } as never), /butler/);
});
