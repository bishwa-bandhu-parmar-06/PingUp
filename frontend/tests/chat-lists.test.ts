import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanListName, listFilter, listIdOf, listNameProblem, MAX_LISTS, parseLists, serializeLists, upsertList, type ChatList } from '../src/lib/chatLists';

const work = { id: 'l1', name: 'Work', chatIds: ['c1', 'c2'] };

describe('chat lists', () => {
  test('names are trimmed, collapsed and capped at 30 characters', () => {
    assert.equal(cleanListName('  Close   friends  '), 'Close friends');
    assert.equal(cleanListName('x'.repeat(40)).length, 30);
  });
  test('a name must be set, new, and not a built-in filter', () => {
    assert.equal(listNameProblem('   ', []), 'Give the list a name');
    assert.match(listNameProblem('Unread', []), /already a filter/);
    assert.match(listNameProblem('work', [work]), /already have a list/);
    assert.equal(listNameProblem('Work', [work], 'l1'), '');
    assert.equal(listNameProblem('Family 👨‍👩‍👧', [work]), '');
  });
  test('saved lists survive a round trip; junk is dropped', () => {
    const lists = upsertList([work], { id: 'l2', name: 'Family', chatIds: ['c3', 'c3'] });
    assert.deepEqual(parseLists(serializeLists(lists)), [work, { id: 'l2', name: 'Family', chatIds: ['c3'] }]);
    assert.deepEqual(parseLists('not json'), []);
    assert.deepEqual(parseLists(JSON.stringify([{ id: '../x', name: 'a', chatIds: [] }, { id: 'ok', name: '', chatIds: [] }, { id: 'l1', name: 'A', chatIds: [1, 'c1'] }, { id: 'l1', name: 'B', chatIds: [] }])), [{ id: 'l1', name: 'A', chatIds: ['c1'] }]);
  });
  test('editing replaces in place; at most 20 lists', () => {
    assert.deepEqual(upsertList([work], { ...work, name: 'Office' }), [{ ...work, name: 'Office' }]);
    const many: ChatList[] = Array.from({ length: 25 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, chatIds: [] }));
    assert.equal(many.reduce((acc, l) => upsertList(acc, l), [] as ChatList[]).length, MAX_LISTS);
  });
  test('filter keys', () => {
    assert.equal(listFilter('l1'), 'list:l1');
    assert.equal(listIdOf('list:l1'), 'l1');
    assert.equal(listIdOf('groups'), null);
  });
});

describe('filter order and presets', async () => {
  const { filterOrder, moveItem, parsePrefs, removeFilter, restorePreset, serializePrefs } = await import('../src/lib/chatLists');
  const prefs = { lists: [work], order: [] as string[], hidden: [] as ('unread' | 'favorites' | 'groups')[] };
  test('default order: presets, then lists', () => {
    assert.deepEqual(filterOrder(prefs), ['unread', 'favorites', 'groups', 'list:l1']);
  });
  test('saved order wins; new items are appended; stale keys dropped', () => {
    assert.deepEqual(filterOrder({ ...prefs, order: ['list:l1', 'groups', 'list:gone'] }), ['list:l1', 'groups', 'unread', 'favorites']);
  });
  test('Unread and Groups can be removed and added back; Favorites cannot be removed', () => {
    const p = removeFilter(prefs, 'unread');
    assert.deepEqual(p.hidden, ['unread']);
    assert.deepEqual(filterOrder(p), ['favorites', 'groups', 'list:l1']);
    assert.deepEqual(removeFilter(prefs, 'favorites'), prefs);
    assert.deepEqual(filterOrder(restorePreset(p, 'unread')), ['favorites', 'groups', 'list:l1', 'unread']);
  });
  test('deleting a custom list removes it from the order', () => {
    const p = removeFilter({ ...prefs, order: ['list:l1', 'unread'] }, 'list:l1');
    assert.deepEqual(p.lists, []);
    assert.deepEqual(p.order, ['unread']);
  });
  test('drag moves an item', () => {
    assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
    assert.deepEqual(moveItem(['a', 'b', 'c'], 2, -5), ['c', 'a', 'b']);
  });
  test('prefs round trip; old plain-array saves still load', () => {
    const p = { lists: [work], order: ['list:l1'], hidden: ['groups' as const] };
    assert.deepEqual(parsePrefs(serializePrefs(p)), p);
    assert.deepEqual(parsePrefs(JSON.stringify([work])), { lists: [work], order: [], hidden: [] });
    assert.deepEqual(parsePrefs(JSON.stringify({ lists: [], order: [5], hidden: ['favorites', 'evil'] })), { lists: [], order: [], hidden: [] });
  });
});

describe('list pages: edit order, remove, add, mute', async () => {
  const { chatsToMuteOnAdd, dragStep, listMuteState, orderFavorites, parsePrefs, serializePrefs, upsertList } = await import('../src/lib/chatLists');
  const { initialState, reducer } = await import('../src/store/reducer');
  const ROW = 68;

  test('drag ≡ down two rows and back: swaps at half a row, carries the offset', () => {
    let keys = ['a', 'b', 'c', 'd'];
    let shift = 0;
    // finger moves 30px: under half a row → no swap, row follows the finger
    let s = dragStep(keys, 'a', 30, shift, ROW);
    assert.deepEqual(s.keys, keys);
    assert.equal(s.offset, 30);
    // 40px: past half → a swaps below b and is drawn 28px under its new place
    s = dragStep(keys, 'a', 40, shift, ROW);
    assert.deepEqual(s.keys, ['b', 'a', 'c', 'd']);
    assert.equal(s.offset, 40 - ROW);
    keys = s.keys; shift = s.shift;
    s = dragStep(keys, 'a', 110, shift, ROW);
    assert.deepEqual(s.keys, ['b', 'c', 'a', 'd']);
    keys = s.keys; shift = s.shift;
    // back up past half a row → one place up again
    s = dragStep(keys, 'a', 40, shift, ROW);
    assert.deepEqual(s.keys, ['b', 'a', 'c', 'd']);
    // the edges never move further
    assert.deepEqual(dragStep(['a', 'b'], 'a', -200, 0, ROW).keys, ['a', 'b']);
    assert.deepEqual(dragStep(['a', 'b'], 'b', 200, 0, ROW).keys, ['a', 'b']);
  });

  test('a custom list saves the edited order and removals', () => {
    const lists = upsertList([], { id: 'l1', name: 'Work', chatIds: ['a', 'b', 'c'] });
    const edited = upsertList(lists, { id: 'l1', name: 'Work', chatIds: ['c', 'a'] }); // b removed, c moved up
    assert.deepEqual(edited[0].chatIds, ['c', 'a']);
  });

  test('Favorites keep the order set in Edit; new favourites follow', () => {
    const chats = [{ id: 'x' }, { id: 'y' }, { id: 'z' }, { id: 'new' }];
    assert.deepEqual(orderFavorites(chats, ['z', 'x', 'y']).map((c) => c.id), ['z', 'x', 'y', 'new']);
    assert.deepEqual(orderFavorites(chats, ['gone', 'y']).map((c) => c.id), ['y', 'x', 'z', 'new']);
    assert.deepEqual(orderFavorites(chats).map((c) => c.id), ['x', 'y', 'z', 'new']);
    // saved with the other list prefs, and old saves without it still load the same
    const p = { lists: [], order: [], hidden: [], favOrder: ['z', 'x'] };
    assert.deepEqual(parsePrefs(serializePrefs(p)), p);
    assert.equal('favOrder' in parsePrefs(serializePrefs({ lists: [], order: [], hidden: [] })), false);
  });

  test('Mute switch: on only when all are muted; label counts them', () => {
    assert.deepEqual(listMuteState([]), { on: false, muted: 0, label: 'No chats in this list yet' });
    assert.equal(listMuteState([{ muted: false }, { muted: false }]).label, 'For all 2 chats in this list');
    const some = listMuteState([{ muted: true }, { muted: false }, {}]);
    assert.equal(some.on, false);
    assert.equal(some.label, '1 of 3 chats muted · turn on to mute them all');
    const all = listMuteState([{ muted: true }]);
    assert.equal(all.on, true);
    assert.equal(all.label, 'All 1 chat in this list are muted');
  });

  test('muting a list mutes exactly its chats; unmuting brings them back; other chats untouched', () => {
    let s = initialState();
    const [a, b, other] = s.chats;
    const inList = [a.id, b.id];
    s = reducer(s, { type: 'MUTE_CHATS', ids: inList, muted: true });
    assert.ok(s.chats.filter((c) => inList.includes(c.id)).every((c) => c.muted));
    assert.equal(s.chats.find((c) => c.id === other.id)!.muted, other.muted);
    assert.equal(listMuteState(s.chats.filter((c) => inList.includes(c.id))).on, true);
    s = reducer(s, { type: 'MUTE_CHATS', ids: inList, muted: false });
    assert.ok(s.chats.filter((c) => inList.includes(c.id)).every((c) => !c.muted));
  });

  test('chats added to a muted list are muted too (only then)', () => {
    assert.deepEqual(chatsToMuteOnAdd([{ id: 'a', muted: true }, { id: 'b', muted: true }], ['a', 'b', 'c']), ['c']);
    assert.deepEqual(chatsToMuteOnAdd([{ id: 'a', muted: true }, { id: 'b', muted: false }], ['a', 'b', 'c']), []);
    assert.deepEqual(chatsToMuteOnAdd([], ['c']), [], 'an empty list is not "muted"');
    assert.deepEqual(chatsToMuteOnAdd([{ id: 'a', muted: true }], ['a']), []);
  });
});

describe('chat lists · name length & Add to list', () => {
  test('a name over 30 characters is flagged, not cut silently', () => {
    assert.match(listNameProblem('x'.repeat(31), []), /up to 30 characters/);
    assert.equal(listNameProblem('x'.repeat(30), []), '');
    assert.equal(listNameProblem(`  ${'x'.repeat(30)}  `, []), '');
  });
  test('Add to list appends only new chats, up to the cap', async () => {
    const { addChatsToList, MAX_LIST_CHATS } = await import('../src/lib/chatLists');
    const r = addChatsToList(work, ['c2', 'c3', 'c3']);
    assert.deepEqual(r.list.chatIds, ['c1', 'c2', 'c3']);
    assert.deepEqual(r.added, ['c3']);
    const full = { ...work, chatIds: Array.from({ length: MAX_LIST_CHATS }, (_, i) => `x${i}`) };
    assert.equal(addChatsToList(full, ['new']).added.length, 0);
  });
});
