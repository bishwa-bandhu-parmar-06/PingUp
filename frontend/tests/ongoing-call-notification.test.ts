import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ongoingStep } from '@/lib/rtc/ongoingCore';

const src = (f: string) => readFileSync(f, 'utf8');
const N = 'modules/pingup-notify/android/src/main/';
const LOCALES = ['', '-hi', '-bn', '-mr', '-te', '-ta', '-gu', '-kn', '-ml', '-pa'];

describe('ongoing-call notification buttons', () => {
  it('act on the 1-to-1 call first, else the group room, else nothing', () => {
    assert.equal(ongoingStep('hangup', { direct: true, room: true }), 'endDirect');
    assert.equal(ongoingStep('hangup', { direct: false, room: true }), 'leaveRoom');
    assert.equal(ongoingStep('mute', { direct: true, room: false }), 'muteDirect');
    assert.equal(ongoingStep('unmute', { direct: false, room: true }), 'unmuteRoom');
    assert.equal(ongoingStep('hangup', { direct: false, room: false }), 'none');
  });
  it('the notification has Mute/Unmute and Hang up, sent to a private receiver', () => {
    const s = src(N + 'java/app/pingup/notify/PingUpCallService.kt');
    assert.match(s, /addAction\(R\.drawable\.pingup_ic_mic, getString\(if \(muted\) R\.string\.pingup_call_unmute else R\.string\.pingup_call_mute\)/);
    assert.match(s, /addAction\(R\.drawable\.pingup_ic_call_end, getString\(R\.string\.pingup_call_hang_up\)/);
    assert.match(s, /PendingIntent\.getBroadcast\([^)]*OngoingCallReceiver::class\.java[^)]*\)[^\n]*FLAG_IMMUTABLE/);
    assert.match(src(N + 'AndroidManifest.xml'), /OngoingCallReceiver"\s+android:exported="false"/);
    const r = src(N + 'java/app/pingup/notify/OngoingCallReceiver.kt');
    assert.match(r, /if \(!CallEvents\.jsAlive\) \{\s+if \(action == "hangup"\) PingUpCallService\.stop\(\)/);
    assert.match(r, /CallEvents\.emit\(EVENT/);
    assert.match(src(N + 'java/app/pingup/notify/PingUpNotifyModule.kt'), /Events\([^)]*OngoingCallReceiver\.EVENT\)/);
  });
  it('the labels exist in all 10 languages', () => {
    for (const l of LOCALES) {
      const x = src(`${N}res/values${l}/pingup_calls.xml`);
      for (const k of ['pingup_call_mute', 'pingup_call_unmute', 'pingup_call_hang_up']) assert.match(x, new RegExp(`name="${k}">[^<]+<`), `${l || 'en'} ${k}`);
    }
  });
  it('the app keeps the button in step with mute and handles taps', () => {
    const h = src('src/components/CallMediaHost.tsx');
    assert.match(h, /:\$\{engine\.muted\}`/);
    assert.match(h, /:\$\{room\.muted\}`/);
    assert.match(h, /nativeCall\.startService\([^;]*engine\.muted\)/);
    assert.match(h, /nativeCall\.onOngoing\(/);
    assert.match(h, /if \(step === 'endDirect'\) end\(\);\s+else if \(step === 'leaveRoom'\) void groupCall\.leave\(\)/);
  });
});
