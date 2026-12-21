/// <reference types="node" />
/** "Message yourself": WhatsApp-style ticks that run on their own, and am/pm times. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MessageStatus } from '@/data/types';
import { clockTime, formatStamp } from '@/services/api/mappers';
import { runSelfTicks, SELF_TICK_DELAYS } from '@/store/selfTicks';

describe('self-note ticks', () => {
  it('🕓 → ✓ only once saved → ✓✓ → blue ✓✓', async () => {
    const seen: MessageStatus[] = [];
    let save!: () => void;
    const saved = new Promise<void>((r) => { save = r; });
    runSelfTicks((a) => seen.push(a.status), 'c', 'm', saved);
    await new Promise((r) => setTimeout(r, SELF_TICK_DELAYS.sent + 100));
    assert.deepEqual(seen, [], 'no tick before it is saved on the phone');
    save();
    await new Promise((r) => setTimeout(r, SELF_TICK_DELAYS.delivered + SELF_TICK_DELAYS.read + 300));
    assert.deepEqual(seen, ['sent', 'delivered', 'read']);
  });

  it('cancel (logout) stops the animation', async () => {
    const seen: MessageStatus[] = [];
    const cancel = runSelfTicks((a) => seen.push(a.status), 'c', 'm');
    cancel();
    await new Promise((r) => setTimeout(r, SELF_TICK_DELAYS.sent + 100));
    assert.deepEqual(seen, []);
  });
});

describe('am/pm times', () => {
  it('every message and list time has am/pm', () => {
    const at = (h: number, m: number) => new Date(2026, 11, 20, h, m).getTime();
    assert.equal(clockTime(at(0, 5)), '12:05 am');
    assert.equal(clockTime(at(9, 7)), '9:07 am');
    assert.equal(clockTime(at(12, 0)), '12:00 pm');
    assert.equal(clockTime(at(22, 42)), '10:42 pm');
    assert.equal(formatStamp(at(22, 42), at(23, 0)), '10:42 pm', 'chat list, today');
  });
});
