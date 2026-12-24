import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message } from '../src/data/types';
import { canLabel, canModerate, canRemove, labelOk, memberTag, roleBadge, roleOf } from '../src/lib/groupRoles';
import { selectionActions } from '../src/lib/selection';

const chat = { adminIds: ['me', 'asha'], moderatorIds: ['ravi'], memberTags: { ravi: '📚 Teacher', priya: 'Mom' }, adminOnlyEdit: false };
const msg = (id: string, senderId: string, over: Partial<Message> = {}): Message =>
  ({ id, chatId: 'g', senderId, kind: 'text', text: 'hi', createdAt: 1000, status: 'read', ...over }) as Message;

describe('group roles and labels', () => {
  test('roles come from the admin and moderator lists', () => {
    assert.equal(roleOf(chat, 'me'), 'admin');
    assert.equal(roleOf(chat, 'ravi'), 'moderator');
    assert.equal(roleOf(chat, 'priya'), 'member');
    assert.equal(roleOf(undefined, 'x'), 'member');
    assert.equal(roleBadge('moderator'), 'Moderator');
    assert.equal(roleBadge('member'), null);
  });

  test('moderators delete and remove ordinary members (and other moderators’ messages), never admins', () => {
    assert.equal(canModerate('admin', 'admin'), true);
    assert.equal(canModerate('moderator', 'member'), true);
    assert.equal(canModerate('moderator', 'moderator'), true);
    assert.equal(canModerate('moderator', 'admin'), false);
    assert.equal(canModerate('member', 'member'), false);
    assert.equal(canRemove('moderator', 'member'), true);
    assert.equal(canRemove('moderator', 'moderator'), false);
    assert.equal(canRemove('moderator', 'admin'), false);
    assert.equal(canRemove('admin', 'moderator'), true);
  });

  test('labels: admins label anyone; members themselves unless only admins edit; 30 characters, emoji count as one', () => {
    assert.equal(canLabel(chat, 'priya'), true);
    const asPriya = { ...chat, adminIds: ['asha'] };
    assert.equal(canLabel(asPriya, 'me'), true);
    assert.equal(canLabel(asPriya, 'ravi'), false);
    assert.equal(canLabel({ ...asPriya, adminOnlyEdit: true }, 'me'), false);
    assert.equal(labelOk('😀'.repeat(30)), true);
    assert.equal(labelOk('😀'.repeat(31)), false);
    assert.equal(memberTag(chat, 'ravi'), '📚 Teacher · Moderator');
    assert.equal(memberTag(chat, 'asha'), 'Admin');
    assert.equal(memberTag(chat, 'priya'), 'Mom');
    assert.equal(memberTag(chat, 'nobody'), undefined);
  });

  test('Delete for everyone on others’ messages only with the moderation rule, and with no time limit', () => {
    const late = 10 * 86_400_000;
    const rule = (m: Message) => canModerate('moderator', roleOf(chat, m.senderId));
    assert.equal(selectionActions([msg('1', 'priya')], late).deleteForEveryone, false);
    assert.equal(selectionActions([msg('1', 'priya')], late, { moderate: rule }).deleteForEveryone, true);
    assert.equal(selectionActions([msg('1', 'priya'), msg('2', 'asha')], 2000, { moderate: rule }).deleteForEveryone, false, 'an admin’s message');
    // my own still follow the 60 h window
    assert.equal(selectionActions([msg('3', 'me')], late, { moderate: rule }).deleteForEveryone, false);
    assert.equal(selectionActions([msg('3', 'me'), msg('1', 'priya')], 2000, { moderate: rule }).deleteForEveryone, true);
    assert.equal(selectionActions([msg('1', 'priya', { deleted: true })], 2000, { moderate: rule }).deleteForEveryone, false);
  });
});
