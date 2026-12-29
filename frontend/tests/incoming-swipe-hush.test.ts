import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const native = 'modules/pingup-notify/android/src/main/java/app/pingup/notify/';

describe('incoming call: swipe up to answer or decline, one way to answer', () => {
  it('the in-app screen swipes Decline up too while it rings', () => {
    const screen = read('src/app/call/incoming.tsx');
    assert.match(screen, /<SwipeUpButton color=\{colors\.endCall\}/);
    assert.match(screen, /hint=\{t\('callScreen\.swipeUpDecline'\)\}/);
    const strings = read('src/i18n/strings/callScreen.ts');
    assert.equal((strings.match(/swipeUpDecline: '/g) ?? []).length, (strings.match(/swipeUp: '/g) ?? []).length);
  });

  it('the lock-screen call screen shows rising arrows and needs a swipe', () => {
    const a = read(native + 'IncomingCallActivity.kt');
    assert.match(a, /R\.drawable\.pingup_ic_chevron_up/);
    assert.match(a, /setOnTouchListener/);
    assert.match(a, /dy <= -goal \|\| quick -> .*onTap\(\)/);
    assert.ok(fs.existsSync(path.join(root, 'modules/pingup-notify/android/src/main/res/drawable/pingup_ic_chevron_up.xml')));
  });

  it('no call pop-up over the full-screen call screen', () => {
    const a = read(native + 'IncomingCallActivity.kt');
    assert.match(a, /override fun onResume\(\)[\s\S]*Notifier\.hushCall\(this\)/);
    const n = read(native + 'Notifier.kt');
    // only the quiet notification moves: a channel that rings itself would go silent
    assert.match(n, /if \(n\.channelId != CallRinger\.QUIET_CHANNEL\) return/);
    assert.match(n, /setChannelId\(ONGOING_CHANNEL\)\.setOnlyAlertOnce\(true\)/);
  });
});
