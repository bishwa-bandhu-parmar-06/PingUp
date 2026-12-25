import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addOp, blockedOverlay, chatOverlay, deletedStatuses, meOverlay, mutedOverlay, parseOps, type PendingOp } from '../src/store/pendingOps';

test('pin then unpin offline → only the unpin is replayed', () => {
  let q: PendingOp[] = [];
  q = addOp(q, { kind: 'chat', ids: ['a', 'b'], action: 'pin' });
  q = addOp(q, { kind: 'chat', ids: ['a'], action: 'unpin' });
  assert.deepEqual(q, [{ kind: 'chat', ids: ['b'], action: 'pin' }, { kind: 'chat', ids: ['a'], action: 'unpin' }]);
});

test('other flag families are kept; deleting a chat drops its queued flags', () => {
  let q: PendingOp[] = [];
  q = addOp(q, { kind: 'chat', ids: ['a'], action: 'mute', muteSeconds: 3600 });
  q = addOp(q, { kind: 'chat', ids: ['a'], action: 'archive' });
  q = addOp(q, { kind: 'deleteChat', chatId: 'a' });
  assert.deepEqual(q, [{ kind: 'deleteChat', chatId: 'a' }]);
});

test('a chat deleted offline is not deleted again once something new came in', () => {
  const ops: PendingOp[] = [{ kind: 'deleteChat', chatId: 'a', at: 5 }, { kind: 'deleteChat', chatId: 'b', at: 5 }];
  assert.deepEqual(chatOverlay(ops, (id) => id === 'a'), [{ type: 'DELETE_CHATS', ids: ['b'] }]);
});

test('the op being sent is never changed under the sender', () => {
  const busy: PendingOp = { kind: 'chat', ids: ['a'], action: 'pin' };
  const q = addOp([busy], { kind: 'chat', ids: ['a'], action: 'unpin' }, busy);
  assert.equal(q[0], busy);
  assert.equal(q.length, 2);
});

test('settings and profile edits merge; block keeps the latest per person', () => {
  let q: PendingOp[] = [];
  q = addOp(q, { kind: 'settings', patch: { readReceipts: false } });
  q = addOp(q, { kind: 'settings', patch: { keepArchived: true } });
  q = addOp(q, { kind: 'profile', name: 'Ana' });
  q = addOp(q, { kind: 'profile', about: 'Busy' });
  q = addOp(q, { kind: 'block', userId: 'u1', block: true });
  q = addOp(q, { kind: 'block', userId: 'u1', block: false });
  assert.deepEqual(q, [
    { kind: 'settings', patch: { readReceipts: false, keepArchived: true } },
    { kind: 'profile', name: 'Ana', about: 'Busy' },
    { kind: 'block', userId: 'u1', block: false },
  ]);
});

test('overlays re-apply queued changes over fresh server data', () => {
  const q: PendingOp[] = [
    { kind: 'chat', ids: ['c1'], action: 'pin' },
    { kind: 'deleteChat', chatId: 'c2' },
    { kind: 'exitGroup', chatId: 'g1' },
    { kind: 'block', userId: 'u2', block: true },
    { kind: 'block', userId: 'u3', block: false },
    { kind: 'statusMute', userId: 'u4', muted: true },
    { kind: 'deleteStatus', id: 's1' },
    { kind: 'profile', name: 'New' },
    { kind: 'settings', patch: { readReceipts: false } },
  ];
  assert.deepEqual(chatOverlay(q), [
    { type: 'PIN_CHATS', ids: ['c1'], pinned: true },
    { type: 'DELETE_CHATS', ids: ['c2'] },
    { type: 'UPDATE_CHAT', chatId: 'g1', patch: { left: true, pinned: false } },
  ]);
  assert.deepEqual(blockedOverlay(['u3'], q).sort(), ['u2']);
  assert.deepEqual(mutedOverlay([], q), ['u4']);
  assert.deepEqual(deletedStatuses(q), ['s1']);
  const me = meOverlay({ id: 'x', name: 'Old', about: 'Hi', settings: { readReceipts: true, keepArchived: false } }, q);
  assert.equal(me.name, 'New');
  assert.equal(me.about, 'Hi');
  assert.equal(me.settings.readReceipts, false);
});

test('a damaged saved queue is ignored', () => {
  assert.deepEqual(parseOps('not json'), []);
  assert.deepEqual(parseOps('[{"kind":"deleteChat","chatId":"a"},3,null]'), [{ kind: 'deleteChat', chatId: 'a' }]);
});
