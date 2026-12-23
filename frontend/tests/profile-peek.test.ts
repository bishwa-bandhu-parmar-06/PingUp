/// <reference types="node" />
/** Chats tab › tap a profile photo: which buttons show, when a call is refused, and the photo's layout. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { callBlockedReason, peekActions, peekLayout } from '../src/lib/profilePeek';

describe('profile photo popup', () => {
  test('people and groups get message, call, video and info; my own chat has no call buttons', () => {
    assert.deepEqual(peekActions({}), ['message', 'voice', 'video', 'info']);
    assert.deepEqual(peekActions({ isSelf: true }), ['message', 'info']);
  });
  test('blocked people and groups I left can’t be called', () => {
    assert.equal(callBlockedReason({ type: 'direct', avatarId: 'a' }, [], 'Asha'), null);
    assert.equal(callBlockedReason({ type: 'direct', avatarId: 'a' }, ['a'], 'Asha'), 'Unblock Asha to call');
    assert.equal(callBlockedReason({ type: 'group', avatarId: 'g' }, [], 'G'), null);
    assert.match(callBlockedReason({ type: 'group', avatarId: 'g', left: true }, [], 'G') ?? '', /no longer/);
  });
  test('the small photo and its buttons fit on phones, landscape and tablets', () => {
    for (const [w, h] of [[320, 568], [360, 800], [800, 360], [1024, 1366]]) {
      const l = peekLayout(w, h, 56);
      assert.ok(l.left >= 0 && l.top >= 0 && l.top + l.small + 56 <= h, `${w}x${h}`);
      assert.ok(l.big <= w && l.big <= h && l.scale < 1);
      // scaled about its centre and shifted, the big photo lands exactly on the small slot
      assert.ok(Math.abs(h / 2 + l.shift - (l.top + l.small / 2)) < 0.001);
    }
  });
});
