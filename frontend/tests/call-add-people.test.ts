/// <reference types="node" />
/** "Add participant" on a 1-to-1 call: who can be picked, within the 4-person room limit. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addableCount, toggleCallPick } from '@/lib/rtc/addPeople';

const rules = { inCall: ['me', 'bob'], blocked: ['eve'], roomMax: 4, nameOf: (id: string) => id.toUpperCase() };

describe('add participant picker', () => {
  it('a 1-to-1 call can take 2 more people', () => {
    assert.equal(addableCount(rules), 2);
    assert.equal(addableCount({ inCall: ['a', 'b', 'c', 'd'], roomMax: 4 }), 0);
  });

  it('picks, unpicks, and stops at the room limit', () => {
    let picked: string[] = [];
    for (const id of ['cara', 'dev']) {
      const r = toggleCallPick(picked, id, rules);
      assert.ok('picked' in r);
      picked = r.picked;
    }
    assert.deepEqual(picked, ['cara', 'dev']);
    const full = toggleCallPick(picked, 'fay', rules);
    assert.ok('error' in full && /up to 2 people/.test(full.error));
    const less = toggleCallPick(picked, 'cara', rules);
    assert.deepEqual('picked' in less && less.picked, ['dev']);
  });

  it('refuses people already in the call and blocked people', () => {
    const inCall = toggleCallPick([], 'bob', rules);
    assert.ok('error' in inCall && inCall.error === 'BOB is already in this call');
    const blocked = toggleCallPick([], 'eve', rules);
    assert.ok('error' in blocked && blocked.error.startsWith('Unblock EVE'));
  });
});
