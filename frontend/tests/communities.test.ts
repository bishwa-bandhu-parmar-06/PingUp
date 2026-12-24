import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Chat } from '../src/data/types';
import {
  communityInviteUrl, communityRows, groupsLeft, isInviteCode, joinState, linkableGroups, memberActions, rowAnnouncementIds, sortMembers, splitGroups,
  type CommunityGroup, type CommunitySummary,
} from '../src/lib/communityCore';
import { toSafeRoute } from '../src/lib/deepLinks';
import { linkCode, WEB_URL } from '../src/lib/webUrl';

const chat = (id: string, over: Partial<Chat> = {}): Chat => ({ id, type: 'group', avatarId: id, title: id, memberIds: ['me'], unread: 0, preview: '', time: '', ...over });
const community = (id: string, over: Partial<CommunitySummary> = {}): CommunitySummary => ({
  id, name: id, avatarUrl: null, announcementChatId: `${id}-ann`, myRole: 'member', memberCount: 3, groupCount: 1, createdAt: '2026-12-01T00:00:00.000Z', ...over,
});
const group = (over: Partial<CommunityGroup> = {}): CommunityGroup => ({ id: 'g', title: 'G', avatarUrl: null, memberCount: 3, approvalRequired: false, joined: false, requested: false, full: false, ...over });

describe('communities', () => {
  test('one Chats-tab row per community, newest activity first, unread from its announcements', () => {
    const chats = [
      chat('a-ann', { communityId: 'a', announcement: true, unread: 2, lastActivity: Date.parse('2026-12-10') }),
      chat('b-ann', { communityId: 'b', announcement: true, lastActivity: Date.parse('2026-12-02') }),
      chat('b-g1', { communityId: 'b', lastActivity: Date.parse('2026-12-20') }),
      chat('b-left', { communityId: 'b', left: true, lastActivity: Date.parse('2026-12-23') }),
    ];
    const rows = communityRows(chats, [community('a'), community('b')]);
    assert.deepEqual(rows.map((r) => r.community.id), ['b', 'a'], 'b has the newest group message (a left group doesn’t count)');
    assert.equal(rows[1].unread, 2);
    assert.equal(rows[1].announcement?.id, 'a-ann');
    // a community whose chats haven't loaded yet still shows (by when it was made)
    assert.equal(communityRows([], [community('c')])[0].lastActivity, Date.parse('2026-12-01T00:00:00.000Z'));
    assert.deepEqual([...rowAnnouncementIds([community('a')])], ['a-ann']);
  });

  test('join button: open, join, request, requested, full', () => {
    assert.equal(joinState(group({ joined: true, requested: true })), 'open');
    assert.equal(joinState(group({ requested: true })), 'requested');
    assert.equal(joinState(group({ full: true, approvalRequired: true })), 'full');
    assert.equal(joinState(group({ approvalRequired: true })), 'request');
    assert.equal(joinState(group()), 'join');
    const { mine, others } = splitGroups([group({ id: '1', joined: true }), group({ id: '2' })]);
    assert.deepEqual([mine.map((g) => g.id), others.map((g) => g.id)], [['1'], ['2']]);
  });

  test('only groups I admin, still in and not in a community can be linked; 50 at most', () => {
    const chats = [
      chat('ok', { adminIds: ['me'] }),
      chat('member', { adminIds: ['x'] }),
      chat('left', { adminIds: ['me'], left: true }),
      chat('linked', { adminIds: ['me'], communityId: 'c' }),
      chat('ann', { adminIds: ['me'], announcement: true }),
      { ...chat('dm', { adminIds: ['me'] }), type: 'direct' as const },
    ];
    assert.deepEqual(linkableGroups(chats).map((c) => c.id), ['ok']);
    assert.equal(groupsLeft({ groups: Array.from({ length: 48 }, () => group()) }), 2);
    assert.equal(groupsLeft({ groups: Array.from({ length: 51 }, () => group()) }), 0);
  });

  test('admins manage others, never themselves or the creator', () => {
    assert.deepEqual(memberActions('admin', { id: 'u', role: 'member' }, 'me', 'me'), ['makeAdmin', 'remove']);
    assert.deepEqual(memberActions('admin', { id: 'u', role: 'admin' }, 'me', 'me'), ['dismissAdmin', 'remove']);
    assert.deepEqual(memberActions('admin', { id: 'boss', role: 'admin' }, 'me', 'boss'), []);
    assert.deepEqual(memberActions('admin', { id: 'me', role: 'admin' }, 'me', 'boss'), []);
    assert.deepEqual(memberActions('member', { id: 'u', role: 'member' }, 'me', 'boss'), []);
    const sorted = sortMembers([
      { user: { id: 'b' }, role: 'member' as const, joinedAt: '2026-01-02' },
      { user: { id: 'a' }, role: 'admin' as const, joinedAt: '2026-01-03' },
      { user: { id: 'me' }, role: 'member' as const, joinedAt: '2026-01-04' },
      { user: { id: 'c' }, role: 'member' as const, joinedAt: '2026-01-01' },
    ], 'me');
    assert.deepEqual(sorted.map((m) => m.user.id), ['me', 'a', 'c', 'b']);
  });

  test('invite links: /c/<code> on our site and pingup://, allowed as deep links', () => {
    assert.equal(communityInviteUrl('Abc123XYZ'), `${WEB_URL}/c/Abc123XYZ`);
    assert.equal(isInviteCode('Abc123XYZ'), true);
    assert.equal(isInviteCode('bad code'), false);
    assert.equal(linkCode(`${WEB_URL}/c/Abc123XYZ`, 'c'), 'Abc123XYZ');
    assert.equal(linkCode(`${WEB_URL}/c/Abc123XYZ`, 'g'), null);
    assert.equal(toSafeRoute('pingup://c/Abc123XYZ'), '/c/Abc123XYZ');
    assert.equal(toSafeRoute(`${WEB_URL}/c/Abc123XYZ`), '/c/Abc123XYZ');
    assert.equal(toSafeRoute('pingup://c/../../settings'), '/');
    assert.equal(toSafeRoute('pingup://community/3f2a6c1e-1111-4222-8333-444455556666'), '/community/3f2a6c1e-1111-4222-8333-444455556666');
  });
});
