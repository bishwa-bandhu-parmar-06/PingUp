/** Direct Share targets, widget skip list / resync, and the Drive background task rule. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pickChatShortcuts, shareShortcutChat, withShareTargets, type ShortcutChat } from '@/lib/shortcutsCore';
import { buildWidgetSnapshot, createWidgetPusher, type WidgetChat } from '@/lib/widgetCore';
import { DEFAULT_DRIVE, driveTaskWanted } from '@/lib/backup/driveCore';

describe('Direct Share targets', () => {
  const chats: ShortcutChat[] = [
    { id: 'pin', title: 'Pinned', pinned: true, lastActivity: 1 },
    { id: 'fav', title: 'Fav', favorite: true, lastActivity: 2 },
    { id: 'r1', title: 'Recent one', lastActivity: 90 },
    { id: 'r2', title: 'Recent two', lastActivity: 80 },
    { id: 'lock', title: 'Locked', lastActivity: 99 },
    { id: 'arch', title: 'Archived', archived: true, lastActivity: 98 },
    { id: 'left', title: 'Left', left: true, lastActivity: 97 },
    { id: 'ro', title: 'Read only', lastActivity: 96 },
    { id: 'r3', title: '  ', lastActivity: 70 },
    { id: 'r4', title: 'Four', lastActivity: 60 },
    { id: 'r5', title: 'Five', lastActivity: 50 },
    { id: 'bad id', title: 'Bad', lastActivity: 100 },
  ];
  const locked = new Set(['lock']);
  const base = { locked, appLockOn: false, signedIn: true };
  const canSend = (c: ShortcutChat) => c.id !== 'ro';

  it('keeps the long-press chats first, then the most recent sendable chats as share-only targets', () => {
    const list = withShareTargets(pickChatShortcuts(chats, base), chats, { ...base, canSend });
    assert.deepEqual(list.map((s) => s.id), ['pin', 'fav', 'r1', 'r2', 'r3', 'r4']);
    assert.equal(list[0].launcher, undefined);
    assert.equal(list[2].launcher, false);
    assert.equal(list[2].uri, 'pingup://chat/r1');
    assert.equal(list[4].label.trim().length > 0, true);
  });
  it('never locked, archived or left chats; none while App lock is on or signed out', () => {
    const ids = withShareTargets([], chats, { ...base, max: 20 }).map((s) => s.id);
    for (const bad of ['lock', 'arch', 'left', 'bad id']) assert.equal(ids.includes(bad), false, bad);
    assert.deepEqual(withShareTargets(pickChatShortcuts(chats, { ...base, appLockOn: true }), chats, { ...base, appLockOn: true }), []);
    assert.deepEqual(withShareTargets([], chats, { ...base, signedIn: false }), []);
  });
  it('a share-sheet tap preselects only a chat the picker lists', () => {
    const listed = [{ id: 'r1' }, { id: 'r2' }];
    assert.equal(shareShortcutChat('chat:r1', listed), 'r1');
    assert.equal(shareShortcutChat('chat:lock', listed), null);
    assert.equal(shareShortcutChat('new_chat', listed), null);
    assert.equal(shareShortcutChat('chat:r1/../x', listed), null);
    assert.equal(shareShortcutChat(undefined, listed), null);
  });
});

describe('widget: pushes while PingUp is closed', () => {
  const chats: WidgetChat[] = [
    { id: 'a', title: 'A', unread: 1 },
    { id: 'arch', title: 'Archived chat', unread: 3, archived: true },
    { id: 'gone', title: 'Left', unread: 0, archived: true, left: true },
  ];
  it('lists archived chat ids (never names) so their pushes are not counted', () => {
    const s = buildWidgetSnapshot(chats, { locked: new Set(), appLockOn: false, signedIn: true });
    assert.equal(s.mode, 'list');
    if (s.mode === 'list') assert.deepEqual(s.skip, ['arch']);
    assert.equal(JSON.stringify(s).includes('Archived chat'), false);
    const t = buildWidgetSnapshot(chats, { locked: new Set(), appLockOn: true, signedIn: true });
    assert.deepEqual(t, { v: 1, mode: 'total', total: 1, skip: ['arch'] });
    const none = buildWidgetSnapshot([{ id: 'a', title: 'A', unread: 0 }], { locked: new Set(), appLockOn: true, signedIn: true });
    assert.equal('skip' in none, false);
  });
  it('resync pushes the same snapshot again (native code may have raised the count)', () => {
    const pushed: string[] = [];
    const queue: (() => void)[] = [];
    const timers = { set: ((fn: () => void) => { queue.push(fn); return 1 as unknown as ReturnType<typeof setTimeout>; }) as unknown as typeof setTimeout, clear: (() => { queue.length = 0; }) as unknown as typeof clearTimeout };
    const p = createWidgetPusher((j) => pushed.push(j), 1000, timers);
    p.update({ v: 1, mode: 'total', total: 2 });
    queue.shift()!();
    p.update({ v: 1, mode: 'total', total: 2 });
    queue.shift()!();
    assert.equal(pushed.length, 1);
    p.resync();
    p.update({ v: 1, mode: 'total', total: 2 });
    queue.shift()!();
    assert.equal(pushed.length, 2);
  });
});

describe('Drive backup background task', () => {
  it('stays registered only while automatic backup is on and Google is linked', () => {
    assert.equal(driveTaskWanted(DEFAULT_DRIVE, true), false);
    assert.equal(driveTaskWanted({ ...DEFAULT_DRIVE, frequency: 'weekly' }, false), false);
    assert.equal(driveTaskWanted({ ...DEFAULT_DRIVE, frequency: 'daily' }, true), true);
  });
});
