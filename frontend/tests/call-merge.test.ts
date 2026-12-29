import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActiveCall } from '../src/data/types';
import { canMergeIntoGroup } from '../src/lib/callWaiting';

const call = (callId: string): ActiveCall => ({ callId, personId: 'p', media: 'voice', startedAt: 1, phase: 'connected' });

describe('Add to group call', () => {
  test('a ringing call merges into a group call with space', () => {
    assert.equal(canMergeIntoGroup('n', null, null, 2, 4), true);
    assert.equal(canMergeIntoGroup('n', null, null, 3, 4), true);
  });
  test('no room, a full room, or no call: no merge', () => {
    assert.equal(canMergeIntoGroup('n', null, null, 0, 4), false);
    assert.equal(canMergeIntoGroup('n', null, null, 4, 4), false);
    assert.equal(canMergeIntoGroup(undefined, null, null, 2, 4), false);
  });
  test('my live 1-to-1 call (group call on hold) can merge; not while another 1-to-1 call is in play', () => {
    assert.equal(canMergeIntoGroup('a', call('a'), null, 2, 4), true);
    assert.equal(canMergeIntoGroup('n', call('a'), null, 2, 4), false);
    assert.equal(canMergeIntoGroup('a', call('a'), call('h'), 2, 4), false);
  });
});
