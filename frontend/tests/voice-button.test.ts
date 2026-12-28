import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { composerButton, voiceStatusRelease } from '../src/components/screenLogic';

test('the mic turns into Send while a voice note is recording', () => {
  assert.equal(composerButton(false, false), 'record');
  assert.equal(composerButton(false, true), 'sendText');
  assert.equal(composerButton(true, false), 'sendVoice');
  assert.equal(composerButton(true, true), 'sendVoice');
});

test('releasing a held mic is never also a tap, so slide up to lock cannot send', () => {
  const bar = readFileSync(new URL('../src/components/InputBar.tsx', import.meta.url), 'utf8');
  assert.match(bar, /onPress=\{\(\) => \{\s*if \(hold\.current\.held\) return;/);
  // the swapped icon must not own the touch, or the release is lost
  assert.match(bar, /pointerEvents="none">\s*<PopOnChange trigger=\{button/);
});

test('voice status: tap records hands-free, the next tap posts, a hold is kept to listen to first', () => {
  assert.equal(voiceStatusRelease(false, 120), 'handsFree');
  assert.equal(voiceStatusRelease(false, 2000), 'keep');
  assert.equal(voiceStatusRelease(true, 120), 'send');
  assert.equal(voiceStatusRelease(true, 2000), 'send');
});
