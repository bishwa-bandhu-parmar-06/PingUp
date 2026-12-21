import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { isOffline, OFFLINE_MESSAGE, requireOnline, setConnectivity } from '../src/lib/connectivity';

describe('offline-first: only the final network action is stopped', () => {
  test('online → goes ahead, no message', () => {
    const said: string[] = [];
    setConnectivity({ live: true, online: true, toast: (m) => said.push(m) });
    assert.equal(requireOnline(), true);
    assert.deepEqual(said, []);
  });
  test('offline → one friendly message, action refused', () => {
    const said: string[] = [];
    setConnectivity({ live: true, online: false, toast: (m) => said.push(m) });
    assert.equal(isOffline(), true);
    assert.equal(requireOnline(), false);
    assert.deepEqual(said, [OFFLINE_MESSAGE]);
  });
  test('demo mode (no server) is never "offline"', () => {
    setConnectivity({ live: false, online: false });
    assert.equal(isOffline(), false);
    assert.equal(requireOnline(), true);
  });
});
