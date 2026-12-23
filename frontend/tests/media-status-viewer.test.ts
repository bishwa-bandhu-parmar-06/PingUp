import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATUS_TTL_MS, isStatusLive, liveStatusItems, parseQueue, queueAfter, swipeAction } from '../src/lib/statusQueue';
import { pinchZoom } from '../src/lib/editorMath';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

test('status expiry: an update is hidden once its 24 hours are up', () => {
  const now = 1_000_000_000_000;
  assert.equal(isStatusLive(now - 1000, now), true);
  assert.equal(isStatusLive(now - STATUS_TTL_MS, now), false);
  assert.equal(isStatusLive(undefined, now), true, 'demo items without a time never expire');
  assert.deepEqual(liveStatusItems([{ at: now - STATUS_TTL_MS - 1 }, { at: now - 5 }], now), [{ at: now - 5 }]);
});

test('status queue: the next contacts come from the section the row was opened from', () => {
  assert.equal(queueAfter([A, B, C], A), `${B},${C}`);
  assert.equal(queueAfter([A, B, C], C), '');
  assert.equal(queueAfter([A, B], 'missing'), '');
  assert.deepEqual(parseQueue(`${B},${C}`, A), [B, C]);
  assert.deepEqual(parseQueue(`${A},${B},${B},../evil`, A), [B], 'drops the current id, repeats and junk');
  assert.deepEqual(parseQueue(undefined), []);
});

test('status viewer swipes: down closes, left = next contact, right = previous update, small drags do nothing', () => {
  assert.equal(swipeAction(5, 150), 'close');
  assert.equal(swipeAction(-120, 10), 'next');
  assert.equal(swipeAction(120, 10), 'prev');
  assert.equal(swipeAction(20, 30), null);
});

test('camera pinch zoom stays within 0…1', () => {
  assert.equal(pinchZoom(0, 100, 200), 0.5);
  assert.equal(pinchZoom(0.5, 100, 50), 0.25);
  assert.equal(pinchZoom(0.9, 100, 400), 1);
  assert.equal(pinchZoom(0.1, 100, 10), 0);
  assert.equal(pinchZoom(0.3, 0, 100), 0.3);
});
