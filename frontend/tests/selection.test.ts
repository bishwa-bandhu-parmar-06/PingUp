/// <reference types="node" />
/** WhatsApp-style multi-select: toggling, which top-bar actions show, multi-copy format. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Message } from '../src/data/types';
import { copyText, DELETE_FOR_EVERYONE_MS, EDIT_WINDOW_MS, isSelectable, MAX_FORWARD, selectedInOrder, selectionActions, toggleSelection } from '../src/lib/selection';

const NOW = new Date(2026, 11, 20, 15, 0).getTime();
const msg = (id: string, extra: Partial<Message> = {}): Message =>
  ({ id, chatId: 'c', senderId: 'me', kind: 'text', text: `text ${id}`, createdAt: NOW - 60_000, status: 'read', ...extra }) as Message;

describe('toggleSelection', () => {
  test('add, remove, and the last one removed ends selection', () => {
    let s = toggleSelection(null, ['a']);
    assert.deepEqual(s, ['a']);
    s = toggleSelection(s, ['b']);
    assert.deepEqual(s, ['a', 'b']);
    s = toggleSelection(s, ['a']);
    assert.deepEqual(s, ['b']);
    assert.equal(toggleSelection(s, ['b']), null, 'nothing selected → selection mode off');
  });
  test('an album row toggles all its photos together', () => {
    let s = toggleSelection(['x'], ['p1', 'p2', 'p3']);
    assert.deepEqual(s, ['x', 'p1', 'p2', 'p3']);
    s = toggleSelection(['x', 'p2'], ['p1', 'p2', 'p3']);
    assert.deepEqual(s, ['x', 'p2', 'p1', 'p3'], 'partly selected → select the rest');
    assert.deepEqual(toggleSelection(['x', 'p1', 'p2', 'p3'], ['p1', 'p2', 'p3']), ['x']);
  });
  test('notices / system rows are never selectable; order follows the chat', () => {
    assert.equal(isSelectable(msg('s', { kind: 'system', notice: 'security_code_changed' })), false);
    assert.equal(isSelectable(msg('t')), true);
    const all = [msg('1'), msg('2'), msg('3')];
    assert.deepEqual(selectedInOrder(all, ['3', '1', 'gone']).map((m) => m.id), ['1', '3']);
  });
});

describe('selection action bar', () => {
  test('Reply only for exactly one live message (and not when I can’t send)', () => {
    assert.equal(selectionActions([msg('a')], NOW).reply, true);
    assert.equal(selectionActions([msg('a'), msg('b')], NOW).reply, false);
    assert.equal(selectionActions([msg('a', { deleted: true })], NOW).reply, false);
    assert.equal(selectionActions([msg('a')], NOW, { canSend: false }).reply, false);
  });
  test('Copy only when every selected item has text or a caption', () => {
    assert.equal(selectionActions([msg('a', { kind: 'image', text: undefined })], NOW).copy, false);
    assert.equal(selectionActions([msg('a', { kind: 'image', text: undefined, caption: 'beach' })], NOW).copy, true);
    assert.equal(selectionActions([msg('a', { kind: 'image', text: undefined }), msg('b')], NOW).copy, false, 'captionless photo mixed in → no Copy');
    assert.equal(selectionActions([msg('a', { kind: 'image', text: undefined, caption: 'beach' }), msg('b')], NOW).copy, true);
    assert.equal(selectionActions([msg('a'), msg('b')], NOW).copy, true);
    assert.equal(selectionActions([msg('a', { deleted: true })], NOW).copy, false);
  });
  test('Star vs Unstar', () => {
    assert.equal(selectionActions([msg('a'), msg('b', { starred: true })], NOW).star, 'star');
    assert.equal(selectionActions([msg('a', { starred: true }), msg('b', { starred: true })], NOW).star, 'unstar');
    assert.equal(selectionActions([msg('a', { deleted: true })], NOW).star, null);
  });
  test('Forward: not with deleted messages, at most 10', () => {
    assert.equal(selectionActions([msg('a'), msg('b')], NOW).forward, true);
    assert.equal(selectionActions([msg('a'), msg('b', { deleted: true })], NOW).forward, false);
    const many = Array.from({ length: MAX_FORWARD + 1 }, (_, i) => msg(`m${i}`));
    assert.equal(selectionActions(many, NOW).forward, false);
  });
  test('Delete for everyone: only when all are mine, not deleted, inside the window', () => {
    assert.equal(selectionActions([msg('a'), msg('b')], NOW).deleteForEveryone, true);
    assert.equal(selectionActions([msg('a'), msg('b', { senderId: 'u1' })], NOW).deleteForEveryone, false, 'one received message → for me only');
    assert.equal(selectionActions([msg('a', { createdAt: NOW - DELETE_FOR_EVERYONE_MS - 1 })], NOW).deleteForEveryone, false, 'too old');
    assert.equal(selectionActions([msg('a', { createdAt: NOW - DELETE_FOR_EVERYONE_MS + 1000 })], NOW).deleteForEveryone, true);
    assert.equal(selectionActions([msg('a', { deleted: true })], NOW).deleteForEveryone, false);
  });
  test('reaction bar, Info, Pin: exactly one live message; Info only for mine', () => {
    const one = selectionActions([msg('a')], NOW);
    assert.ok(one.react && one.info && one.pin);
    const two = selectionActions([msg('a'), msg('b')], NOW);
    assert.ok(!two.react && !two.info && !two.pin, 'reaction bar hides at 2+');
    const theirs = selectionActions([msg('a', { senderId: 'u1' })], NOW);
    assert.ok(theirs.react && theirs.pin && !theirs.info);
    assert.equal(selectionActions([msg('a', { deleted: true })], NOW).react, false);
    assert.equal(selectionActions([msg('a')], NOW, { canSend: false }).react, false);
  });
  test('Share: exactly one text, photo or file (⋮ menu hides at 2+)', () => {
    assert.equal(selectionActions([msg('a')], NOW).share, true);
    assert.equal(selectionActions([msg('a'), msg('b')], NOW).share, false);
    const photo = msg('p', { kind: 'image', text: undefined, media: { mimeType: 'image/jpeg' } } as Partial<Message>);
    assert.equal(selectionActions([photo], NOW).share, true);
    assert.equal(selectionActions([photo, msg('b')], NOW).share, false);
    assert.equal(selectionActions([msg('a', { deleted: true })], NOW).share, false);
  });
  test('mixed image + text (2 selected): only Star, Delete and Forward', () => {
    const photo = msg('p', { kind: 'image', text: undefined, media: { mimeType: 'image/jpeg' } } as Partial<Message>);
    const a = selectionActions([photo, msg('hi', { text: 'Hi' })], NOW);
    assert.equal(a.count, 2);
    assert.equal(a.star, 'star');
    assert.equal(a.forward, true);
    assert.equal(a.deleteForEveryone, true, 'both mine and recent → Delete for everyone offered');
    assert.deepEqual(
      { reply: a.reply, copy: a.copy, info: a.info, share: a.share, pin: a.pin, edit: a.edit, react: a.react },
      { reply: false, copy: false, info: false, share: false, pin: false, edit: false, react: false },
      'Reply, Copy, ⋮ (Info/Edit/Share/Pin) and the reaction bar all hidden',
    );
    const theirs = selectionActions([{ ...photo, senderId: 'u1' }, msg('hi', { text: 'Hi' })], NOW);
    assert.equal(theirs.deleteForEveryone, false, 'one received item → Delete for me only');
  });
  test('Edit: one of my text messages within 15 minutes', () => {
    assert.equal(selectionActions([msg('a')], NOW).edit, true);
    assert.equal(selectionActions([msg('a', { createdAt: NOW - EDIT_WINDOW_MS - 1 })], NOW).edit, false);
    assert.equal(selectionActions([msg('a', { senderId: 'u1' })], NOW).edit, false);
  });
});

describe('copyText', () => {
  const nameOf = (id: string) => (id === 'me' ? 'Ravi' : 'Asha');
  test('one message: just its text (or caption)', () => {
    assert.equal(copyText([msg('a', { text: 'hello' })], nameOf), 'hello');
    assert.equal(copyText([msg('a', { kind: 'image', text: undefined, caption: 'sunset' })], nameOf), 'sunset');
  });
  test('several: WhatsApp lines with time, date and sender; textless items skipped', () => {
    const out = copyText([
      msg('a', { text: 'hi', senderId: 'u1', createdAt: new Date(2026, 11, 20, 9, 5).getTime() }),
      msg('b', { kind: 'image', text: undefined }),
      msg('c', { text: 'see you', createdAt: new Date(2026, 11, 20, 21, 30).getTime() }),
    ], nameOf);
    assert.equal(out, '[9:05 AM, 20/12/2026] Asha: hi\n[9:30 PM, 20/12/2026] Ravi: see you');
  });
});

describe('message info times', () => {
  test('ticks moving forward record when; skipped steps share the time; never overwritten', async () => {
    const { stampStatus } = await import('../src/store/reducer');
    const m0 = msg('a', { status: 'pending' });
    const sent = stampStatus(m0, { ...m0, status: 'sent' }, 1000);
    assert.deepEqual(sent.statusAt, { sent: 1000 });
    const read = stampStatus(sent, { ...sent, status: 'read' }, 5000);
    assert.deepEqual(read.statusAt, { sent: 1000, delivered: 5000, read: 5000 });
    assert.deepEqual(stampStatus(read, { ...read, status: 'read' }, 9000).statusAt, read.statusAt, 'same status: unchanged');
    const theirs = msg('b', { senderId: 'u1', status: 'sent' });
    assert.equal(stampStatus(theirs, { ...theirs, status: 'read' }, 1).statusAt, undefined, 'only my messages');
  });
});

describe('taking back my reaction', () => {
  test('removing mine keeps everyone else’s', async () => {
    const { withReaction } = await import('../src/store/reducer');
    const m = { id: 'm1', chatId: 'c', senderId: 'u2', kind: 'text', text: 'hi', createdAt: 1 } as Message;
    const both = withReaction(withReaction(m, 'u2', '❤️'), 'me', '❤️');
    assert.deepEqual(both.reactions?.map((r) => [r.emoji, r.count, !!r.mine]), [['❤️', 2, true]]);
    const back = withReaction(both, 'me', null);
    assert.deepEqual(back.reactions?.map((r) => [r.emoji, r.count, !!r.mine]), [['❤️', 1, false]]);
    assert.equal(withReaction(withReaction(m, 'me', '👍'), 'me', null).reactions?.length ?? 0, 0);
  });
});
