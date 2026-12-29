import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cameraCapture, meshVideo } from '@/lib/rtc/groupCallCore';
import { QualityTracker } from '@/lib/rtc/quality';

const group = readFileSync('src/lib/groupCall.ts', 'utf8');

test('an offer that no longer fits (they started over) rebuilds that one connection, a few times at most', () => {
  const at = group.indexOf('they started over');
  assert.ok(at > 0);
  const slice = group.slice(at, at + 500);
  assert.match(slice, /!e\.remoteSet \|\| n >= MAX_REBUILDS\) throw err/);
  assert.match(slice, /dropPeer\(d\.from\);\s*return handleSignal\(d\);/);
  assert.match(group, /chains\.clear\(\);\s*rebuilt\.clear\(\);/);
});

test('WebRTC loads in one place, with its per-second debug lines off', () => {
  const loader = readFileSync('src/lib/rtc/loadWebRTC.ts', 'utf8');
  assert.match(loader, /enable\('rn-webrtc:\*:WARN,rn-webrtc:\*:ERROR'\)/);
  for (const f of ['src/lib/groupCall.ts', 'src/lib/rtc/engine.ts', 'src/components/RtcVideo.tsx']) {
    const s = readFileSync(f, 'utf8');
    assert.doesNotMatch(s, /require\('react-native-webrtc'\)/, f);
    assert.match(s, /loadWebRTC\(\)/, f);
  }
});

test('with 2 or more people the camera captures only what is sent', () => {
  assert.deepEqual(cameraCapture(1), { width: 480, height: 360, frameRate: 20 });
  assert.deepEqual(cameraCapture(3), { width: 320, height: 240, frameRate: 15 });
  assert.match(group, /void fitCamera\(\)/);
  assert.match(group, /applyConstraints\(want\)/);
});

test('a weak link keeps motion: never under 10 fps with 2 or 3 people', () => {
  for (const n of [2, 3]) assert.ok(meshVideo(n, 'poor', false).maxFramerate >= 10);
});

test('one bad reading does not drop the group video quality; two in a row do', () => {
  const t = new QualityTracker(2, 2);
  assert.equal(t.push('poor'), 'good');
  assert.equal(t.push('good'), 'good');
  t.push('poor');
  assert.equal(t.push('poor'), 'poor');
  t.push('good');
  assert.equal(t.push('good'), 'fair');
  assert.match(group, /quality: new QualityTracker\(2, 2\)/);
});

test('another call silences the group call here at once, and Return undoes it', () => {
  const host = readFileSync('src/components/CallTelecomHost.tsx', 'utf8');
  const hold = host.indexOf("a === 'holdGroup'");
  assert.ok(host.indexOf('groupCall.setLocalHold(true)', hold) < host.indexOf('groupCall.hold(true, true)', hold));
  assert.match(host, /a === 'resumeGroup'\) \{\s*groupCall\.setLocalHold\(false\)/);
  assert.match(group, /const held = heldHere\(\);/);
  assert.match(group, /if \(!held && localHold\) \{ localHold = false; applyHold\(\); \}/);
});

test('tap a tile to enlarge it, in the same parent (no video re-mounted); long press asks to mute', () => {
  const g = readFileSync('src/app/call/group.tsx', 'utf8');
  assert.match(g, /onPress=\{\(\) => setFocus\(big\?\.id === x\.id \? null : x\.id\)\}/);
  assert.match(g, /<View key=\{x\.id \|\| 'me'\} style=\{tileBox\(x, i\)\}>/);
  assert.match(g, /onLongPress=\{\(\) => askMute\(x\)\}/);
  assert.match(g, /void groupCall\.mutePeer\(id\)/);
  assert.match(group, /case 'gcall:muted-by': \{[\s\S]{0,300}groupCall\.setMuted\(true\)/);
  assert.match(readFileSync('src/store/live.ts', 'utf8'), /'gcall:muted-by'/);
});

test('1-to-1 video: tapping the small window swaps the two videos while both are live', () => {
  const v = readFileSync('src/app/call/video.tsx', 'utf8');
  assert.match(v, /onPress=\{\(\) => setSwapped\(\(v\) => !v\)\} disabled=\{!canSwap\}/);
  assert.match(v, /const mineBig = swapped && canSwap;/);
});

test('speaker: moving the call to the loudspeaker lifts a near-silent call volume, never lowers it', () => {
  const k = readFileSync('modules/pingup-notify/android/src/main/java/app/pingup/notify/CallAudio.kt', 'utf8');
  assert.match(k, /if \(next != was && loud\(next\) && !loud\(was\)\) liftSpeaker\(a, 3\)/);
  assert.match(k, /if \(a\.getStreamVolume\(AudioManager\.STREAM_VOICE_CALL\) < floor\) a\.setStreamVolume/);
  assert.match(k, /SPEAKER_FLOOR = 0\.6f/);
});
