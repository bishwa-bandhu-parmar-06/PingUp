/// <reference types="node" />
/** Home-screen app shortcuts: which chats get one, and which links they may open. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toSafeRoute } from '@/lib/deepLinks';
import { keepableChatIds, pickChatShortcuts, type ShortcutChat } from '@/lib/shortcutsCore';

const chats: ShortcutChat[] = [
  { id: 'fav1', title: 'Favourite One', favorite: true },
  { id: 'pin1', title: 'Pinned One', pinned: true },
  { id: 'plain', title: 'Just a chat' },
  { id: 'pinLocked', title: 'Secret', pinned: true },
  { id: 'pinArchived', title: 'Old', pinned: true, archived: true },
  { id: 'favLeft', title: 'Left group', favorite: true, left: true },
  { id: 'pin2', title: 'A very long group name that goes on and on', pinned: true },
  { id: 'fav2', title: '  ', favorite: true },
];
const locked = new Set(['pinLocked']);
const on = { locked, appLockOn: false, signedIn: true };

describe('app shortcuts', () => {
  it('pinned first, then favourites, at most 3', () => {
    assert.deepEqual(pickChatShortcuts(chats, on).map((s) => s.id), ['pin1', 'pin2', 'fav1']);
    assert.deepEqual(pickChatShortcuts(chats, { ...on, max: 10 }).map((s) => s.id), ['pin1', 'pin2', 'fav1', 'fav2']);
  });

  it('never a locked, archived or left chat', () => {
    const ids = pickChatShortcuts(chats, { ...on, max: 10 }).map((s) => s.id);
    for (const bad of ['pinLocked', 'pinArchived', 'favLeft', 'plain']) assert.ok(!ids.includes(bad), bad);
  });

  it('none with App lock on or signed out', () => {
    assert.deepEqual(pickChatShortcuts(chats, { ...on, appLockOn: true }), []);
    assert.deepEqual(pickChatShortcuts(chats, { ...on, signedIn: false }), []);
  });

  it('labels are trimmed and capped; links are allow-listed chat routes', () => {
    const all = pickChatShortcuts(chats, { ...on, max: 10 });
    assert.equal(all.find((s) => s.id === 'pin2')!.label.length, 25);
    assert.equal(all.find((s) => s.id === 'fav2')!.label, 'Chat');
    for (const s of all) assert.equal(toSafeRoute(s.uri), `/chat/${s.id}`);
  });

  it('an unsafe id never becomes a shortcut', () => {
    assert.deepEqual(pickChatShortcuts([{ id: '../settings', title: 'x', pinned: true }], on), []);
  });

  it('keepable: everything allowed (pinned home-screen copies of the rest are disabled)', () => {
    assert.deepEqual(keepableChatIds(chats, { locked, signedIn: true }), ['fav1', 'pin1', 'plain', 'pin2', 'fav2']);
    assert.deepEqual(keepableChatIds(chats, { locked, signedIn: false }), []);
  });

  it('static shortcut links pass the deep-link allow-list', () => {
    assert.equal(toSafeRoute('pingup://new-chat'), '/new-chat');
    assert.equal(toSafeRoute('pingup://camera'), '/camera');
    assert.equal(toSafeRoute('pingup://new-call'), '/new-call');
    assert.equal(toSafeRoute('pingup://camera/extra'), '/');
  });
});
