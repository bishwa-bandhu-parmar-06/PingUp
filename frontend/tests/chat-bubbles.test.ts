import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { callDuration, callEventText, callRowsFor, mergeByTime } from '../src/lib/callEvents';
import { seekFraction, voiceTime, waveFor } from '../src/lib/voiceWave';
import type { CallLog, Message } from '../src/data/types';

const ev = (o: Partial<Parameters<typeof callEventText>[0]>) => ({ logId: 'c', media: 'video' as const, outgoing: false, state: 'ended', durationSec: 0, callbackId: 'u2', ...o });

describe('call bubbles', () => {
  test('durations read like WhatsApp', () => {
    assert.equal(callDuration(8), '8 secs');
    assert.equal(callDuration(1), '1 sec');
    assert.equal(callDuration(65), '1 min');
    assert.equal(callDuration(600), '10 mins');
    assert.equal(callDuration(3900), '1 hr 5 mins');
  });
  test('titles and subtitles', () => {
    assert.deepEqual(callEventText(ev({ state: 'missed' })), { title: 'Missed video call', subtitle: 'Tap to call back', missed: true });
    assert.deepEqual(callEventText(ev({ media: 'voice', state: 'ended', durationSec: 600 })), { title: 'Voice call', subtitle: '10 mins', missed: false });
    assert.equal(callEventText(ev({ outgoing: true, state: 'missed' })).subtitle, 'No answer');
    assert.equal(callEventText(ev({ outgoing: true, state: 'ended', durationSec: 8 })).subtitle, '8 secs');
    assert.equal(callEventText(ev({ outgoing: true, state: 'busy' })).missed, false);
  });
  test('only this chat’s calls, merged by time', () => {
    const logs: CallLog[] = [
      { id: '1', personId: 'u2', direction: 'missed', media: 'video', when: '', at: 150, state: 'missed' },
      { id: '2', personId: 'u3', direction: 'incoming', media: 'voice', when: '', at: 160, state: 'ended' },
      { id: '3', personId: 'g1', chatId: 'g1', isGroup: true, direction: 'outgoing', media: 'voice', when: '', at: 170, outgoing: true, state: 'ended' },
      { id: '4', personId: 'u2', direction: 'outgoing', media: 'voice', when: '' }, // no time: not shown
    ];
    const rows = callRowsFor({ id: 'u2', type: 'direct', avatarId: 'u2' }, logs);
    assert.deepEqual(rows.map((r) => r.id), ['call-1']);
    assert.equal(rows[0].call?.callbackId, 'u2');
    const group = callRowsFor({ id: 'g1', type: 'group', avatarId: 'g1' }, logs);
    assert.equal(group[0].senderId, 'me');
    assert.equal(callRowsFor({ id: 'me', type: 'direct', avatarId: 'me', isSelf: true }, logs).length, 0);
    const msgs = [{ id: 'a', createdAt: 100 }, { id: 'b', createdAt: 200 }] as Message[];
    assert.deepEqual(mergeByTime(msgs, rows).map((m) => m.id), ['a', 'call-1', 'b']);
  });
});

describe('voice note bubble', () => {
  test('waveform is stable per message and in range', () => {
    const a = waveFor('m1');
    assert.deepEqual(a, waveFor('m1'));
    assert.notDeepEqual(a, waveFor('m2'));
    assert.equal(a.length, 34);
    assert.ok(a.every((h) => h >= 0.12 && h <= 1));
  });
  test('time and seek', () => {
    assert.equal(voiceTime(1), '0:01');
    assert.equal(voiceTime(84.9), '1:24');
    assert.equal(seekFraction(50, 200), 0.25);
    assert.equal(seekFraction(-5, 200), 0);
    assert.equal(seekFraction(500, 200), 1);
  });
});
