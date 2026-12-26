/// <reference types="node" />
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { CallLog, Chat } from '@/data/types';
import { callActivity, callPreviewKind, callsDeletedRow, deletedCallNotes, latestCallByChat, withCallActivity } from '@/lib/chatCallCore';

const chat = (id: string, extra: Partial<Chat> = {}) => ({ id, type: 'direct', avatarId: `p-${id}`, title: id, preview: '', time: '', unread: 0, ...extra }) as Chat;
const log = (id: string, at: number | undefined, extra: Partial<CallLog> = {}): CallLog => ({ id, personId: 'p-a', direction: 'incoming', media: 'voice', when: '', at, ...extra });

describe('the last call shows in the chat list', () => {
  it('newest call per chat: 1-to-1 by person or chat, group by chat; silenced and undated calls skipped', () => {
    const chats = [chat('a'), chat('g', { type: 'group', avatarId: 'g' }), chat('me', { isSelf: true, avatarId: 'p-me' })];
    const m = latestCallByChat([
      log('1', 100), log('2', 300), log('3', 500, { silenced: true }), log('4', undefined),
      log('5', 200, { isGroup: true, chatId: 'g', personId: 'g' }), log('6', 900, { personId: 'p-me' }),
    ], chats);
    assert.equal(m.get('a')?.id, '2');
    assert.equal(m.get('g')?.id, '5');
    assert.equal(m.has('me'), false);
  });
  it('a call newer than the last message is the preview; older is not', () => {
    assert.deepEqual(callPreviewKind(log('1', 200, { direction: 'missed', media: 'video' }), 100), { missed: true, video: true, outgoing: false });
    assert.equal(callPreviewKind(log('1', 100), 200), null);
    assert.equal(callPreviewKind(undefined, 0), null);
  });
  it('a newer call or deleted-call note moves the chat up, an older one doesn’t', () => {
    const chats = [chat('a', { lastActivity: 100 }), chat('b', { lastActivity: 500 })];
    const act = callActivity(new Map([['a', log('1', 300)]]), { b: 400, a: 350 });
    assert.deepEqual(withCallActivity(chats, act).map((c) => c.lastActivity), [350, 500]);
  });
});

describe('"Call log deleted" where deleted calls were', () => {
  it('remembers the newest deleted call of each chat, and never goes back in time', () => {
    const chats = [chat('a'), chat('b', { avatarId: 'p-b' })];
    const n = deletedCallNotes([log('1', 100), log('2', 300), log('3', 50, { personId: 'p-b' })], chats, { a: 400 });
    assert.deepEqual(n, { a: 400, b: 50 });
  });
  it('the chat shows one note at that time', () => {
    assert.deepEqual(callsDeletedRow('a', 300).map((m) => [m.kind, m.notice, m.createdAt]), [['system', 'calls_deleted', 300]]);
    assert.deepEqual(callsDeletedRow('a', undefined), []);
  });
  it('wired: clearing and deleting calls note it; chat list, chat and bubble show it with an icon', () => {
    const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    assert.match(src('src/store/AppStore.tsx'), /clearCallLogs: \(\) => \{\s+noteCallsDeleted\(/);
    assert.match(src('src/app/(tabs)/calls.tsx'), /noteCallsDeleted\(state\.callLogs\.filter/);
    assert.match(src('src/app/chat/[id].tsx'), /callsDeletedRow\(chat\.id/);
    assert.match(src('src/components/MessageBubble.tsx'), /calls_deleted' \? PhoneOff/);
    assert.match(src('src/components/ChatListItem.tsx'), /callsDeleted' \? <PhoneOff/);
  });
});
