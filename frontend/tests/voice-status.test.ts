import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toBars } from '../src/lib/voiceWave';

test('voice status waveform: squeezes levels into a fixed number of bars, keeping the peaks', () => {
  const levels = Array.from({ length: 300 }, (_, i) => (i === 150 ? 1 : 0.2));
  const bars = toBars(levels, 40);
  assert.equal(bars.length, 40);
  assert.equal(Math.max(...bars), 1, 'a loud moment survives');
  assert.ok(bars.filter((b) => b === 1).length === 1);
});

test('voice status waveform: short or empty recordings still fill the card', () => {
  assert.equal(toBars([], 40).length, 40);
  assert.ok(toBars([], 40).every((b) => b > 0));
  const few = toBars([0.3, 0.9], 40);
  assert.equal(few.length, 40);
  assert.ok(few.includes(0.3) && few.includes(0.9));
});
