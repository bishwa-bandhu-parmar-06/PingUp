import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStats, type StatEntry } from '../src/lib/rtc/quality';

const pair = (local: string): StatEntry => ({ type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: local, currentRoundTripTime: 0.12 });

test('the call stats say whether media goes straight or through the relay', () => {
  const relay = readStats([{ type: 'local-candidate', id: 'L1', candidateType: 'relay' }, pair('L1')]).sample;
  assert.equal(relay.route, 'relay');
  assert.equal(relay.rttMs, 120);
  const direct = readStats([{ type: 'local-candidate', id: 'L2', candidateType: 'srflx' }, pair('L2')]).sample;
  assert.equal(direct.route, 'direct');
  // no chosen pair yet: unknown, not a guess
  assert.equal(readStats([{ type: 'local-candidate', id: 'L3', candidateType: 'host' }]).sample.route, undefined);
});
