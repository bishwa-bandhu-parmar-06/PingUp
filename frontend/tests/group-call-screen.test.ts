/// <reference types="node" />
/** Group call screen: the video grid, controls, hang-up once, answer once, background camera, proximity sensor. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { gridCells, groupControls, once, pauseCameraNow, resumeCameraNow, tileStatus } from '@/lib/groupCallScreenCore';

const src = (f: string) => readFileSync(f, 'utf8');
const NATIVE = 'modules/pingup-notify/android/src/main/java/app/pingup/notify/';

describe('video grid', () => {
  it('1 to 4 people fill the screen', () => {
    assert.deepEqual(gridCells(1), [{ width: '100%', height: '100%' }]);
    assert.deepEqual(gridCells(2).map((c) => `${c.width}x${c.height}`), ['100%x50%', '100%x50%']);
    assert.deepEqual(gridCells(3).map((c) => `${c.width}x${c.height}`), ['50%x50%', '50%x50%', '100%x50%']);
    assert.deepEqual(gridCells(4).map((c) => `${c.width}x${c.height}`), ['50%x50%', '50%x50%', '50%x50%', '50%x50%']);
    assert.equal(gridCells(0).length, 0);
    assert.equal(gridCells(9).length, 4, 'never more than the mesh holds');
  });
  it('one flat grid keyed by person: joining / leaving never re-mounts the other videos', () => {
    const g = src('src/app/call/group.tsx');
    assert.doesNotMatch(g, /rows\.map/, 'no per-row parents');
    assert.match(g, /flexWrap: 'wrap'/);
    assert.match(g, /all\.map\(\(x, i\) => \(\s+<View key=\{x\.id \|\| 'me'\}/);
  });
  it('tiles are memoised; reactions compared by key', () => {
    const g = src('src/app/call/group.tsx');
    assert.match(g, /const TileView = React\.memo\(function TileView/);
    assert.match(g, /\}, sameTile\);/);
    assert.match(g, /r\.key === b\.reactions\[i\]!\.key/);
  });
  it('own front camera mirrored; shared screens fit, cameras fill', () => {
    const g = src('src/app/call/group.tsx');
    assert.match(g, /mirror=\{self && room\.frontCamera\}/);
    assert.match(g, /fit=\{!self && room\.peerMedia\[id\]\?\.screen \? 'contain' : 'cover'\}/);
  });
});

describe('tile status', () => {
  const base = { self: false, ringing: false, joined: true, hasStream: false, sendsNothing: false };
  it('ringing, connecting, or nothing', () => {
    assert.equal(tileStatus({ ...base, ringing: true, joined: false }), 'ringing');
    assert.equal(tileStatus(base), 'connecting');
    assert.equal(tileStatus({ ...base, hasStream: true }), null);
    assert.equal(tileStatus({ ...base, self: true }), null);
    assert.equal(tileStatus({ ...base, sendsNothing: true }), null, 'no mic and no camera: nothing to wait for');
  });
  it('the connecting text is translated (existing calls.connecting)', () => {
    assert.match(src('src/app/call/group.tsx'), /t\('calls\.connecting'\)/);
  });
});

describe('controls', () => {
  it('the speaker stays in video calls', () => {
    assert.deepEqual(groupControls({ video: true, sharing: false }), { keys: ['switchCamera', 'speaker', 'camera', 'mic', 'react', 'end'], size: 48 });
    assert.deepEqual(groupControls({ video: false, sharing: false }), { keys: ['speaker', 'camera', 'mic', 'react', 'end'], size: 56 });
    assert.deepEqual(groupControls({ video: true, sharing: true }).keys, ['speaker', 'mic', 'react', 'end']);
  });
  it('six buttons fit 360 dp', () => {
    const { keys, size } = groupControls({ video: true, sharing: false });
    assert.ok(keys.length * size <= 360 - 24 - 24);
  });
  it('the screen uses it', () => {
    assert.match(src('src/app/call/group.tsx'), /const bar = groupControls\(\{ video: room\.video, sharing: room\.sharing \}\)/);
  });
});

describe('closing and answering once', () => {
  it('once() runs a single time', () => {
    let n = 0;
    const o = once(() => { n += 1; });
    o.run(); o.run(); o.run();
    assert.equal(n, 1);
    assert.equal(o.done, true);
  });
  it('hang up, minimise, decline and the auto-close share one guard', () => {
    const g = src('src/app/call/group.tsx');
    assert.match(g, /const \[closer\] = useState\(\(\) => once\(leave\)\)/);
    assert.match(g, /setTimeout\(close, hadRoom/);
    assert.doesNotMatch(g, /groupCall\.leave\(\); leave\(\)/);
    assert.doesNotMatch(g, /groupCall\.decline\(\); leave\(\)/);
    assert.match(g, /onPress=\{close\}/);
  });
  it('Accept is answered once (taps and the notification Answer)', () => {
    const g = src('src/app/call/group.tsx');
    assert.match(g, /if \(busy\.current\) return;\s+busy\.current = true;/);
    assert.match(g, /if \(consumePendingAnswer\(incoming\.roomId\)\) acceptRef\.current\(\)/);
    assert.match(g, /disabled=\{accepting\}/);
  });
});

describe('camera in the background', () => {
  const p = { background: true, pip: false, video: true, sharing: false, held: false };
  it('pauses when locked / home without PiP only', () => {
    assert.equal(pauseCameraNow(p), true);
    assert.equal(pauseCameraNow({ ...p, pip: true }), false);
    assert.equal(pauseCameraNow({ ...p, background: false }), false);
    assert.equal(pauseCameraNow({ ...p, video: false }), false);
    assert.equal(pauseCameraNow({ ...p, sharing: true }), false);
    assert.equal(pauseCameraNow({ ...p, held: true }), false);
  });
  it('comes back only if this pause turned it off', () => {
    assert.equal(resumeCameraNow({ pausedByUs: true, foreground: true, video: false, inRoom: true }), true);
    assert.equal(resumeCameraNow({ pausedByUs: false, foreground: true, video: false, inRoom: true }), false);
    assert.equal(resumeCameraNow({ pausedByUs: true, foreground: true, video: true, inRoom: true }), false);
    assert.equal(resumeCameraNow({ pausedByUs: true, foreground: true, video: false, inRoom: false }), false);
  });
  it('wired in GroupCallHost, per room, waiting for PiP, never during the share prompt', () => {
    const h = src('src/components/GroupCallHost.tsx');
    assert.match(h, /pauseCameraNow\(\{ background: AppState\.currentState !== 'active', pip: pip\.isActive\(\), video: r\.video && !!r\.localUrl, sharing: r\.sharing \|\| r\.shareAsking/);
    assert.match(h, /pausedByUs: !!paused && paused === r\?\.roomId/);
    assert.match(h, /BACKGROUND_SETTLE_MS/);
  });
});

describe('proximity sensor', () => {
  it('earpiece only, released with the call or a hold, no new permission', () => {
    const a = src(`${NATIVE}CallAudio.kt`);
    assert.match(a, /PROXIMITY_SCREEN_OFF_WAKE_LOCK/);
    assert.match(a, /nearEar\(route == "earpiece" && !suspended && !headsetConnected\(a\)\)/);
    assert.match(a, /RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY/);
    assert.equal((a.match(/nearEar\(false\)/g) ?? []).length, 2, 'off and suspend');
    assert.match(src('app.json'), /android\.permission\.WAKE_LOCK/);
  });
});

describe('1-to-1 call screens close once', () => {
  it('end() and the call-ended effect share one guarded close', () => {
    const s = readFileSync('src/lib/useCallSession.ts', 'utf8');
    assert.match(s, /const leaveOnce = \(\) => \{ if \(closed\.current\) return; closed\.current = true; leave\(\); \}/);
    assert.doesNotMatch(s.replace(/const leave(Once)? = [^\n]*/g, '').replace(/leaveOnce/g, ''), /\bleave\(\)/);
  });
});

describe('tiles show the mesh state', () => {
  it('a dropped link reads Reconnecting', () => {
    assert.equal(tileStatus({ self: false, ringing: false, joined: true, hasStream: true, sendsNothing: false, link: 'disconnected' }), 'reconnecting');
    assert.equal(tileStatus({ self: false, ringing: false, joined: true, hasStream: true, sendsNothing: false, link: 'connected' }), null);
    assert.equal(tileStatus({ self: true, ringing: false, joined: true, hasStream: true, sendsNothing: false, link: 'failed' }), null);
  });
  it('the tile gets the link state and the speaker; the host hides remote video in the background', () => {
    const g = readFileSync('src/app/call/group.tsx', 'utf8');
    assert.match(g, /link: room\.away\?\.includes\(id\) \? 'disconnected' : room\.peerState\?\.\[id\]/);
    assert.match(g, /speaking=\{room\.speaking === who\}/);
    const h = readFileSync('src/components/GroupCallHost.tsx', 'utf8');
    assert.match(h, /AppState\.currentState !== 'active' && !pip\.isActive\(\)\) groupCall\.setVisible\(false\)/);
    assert.match(h, /if \(pip\.isActive\(\)\) groupCall\.setVisible\(true\)/);
  });
});

describe('server-kept room fields reach the app', () => {
  it('room entry and state updates read away and everyone else’s media', () => {
    const g = readFileSync('src/lib/groupCall.ts', 'utf8');
    assert.match(g, /peerMedia: \{ \.\.\.\(prev\?\.peerMedia \?\? \{\}\), \.\.\.othersMedia\(d\.peerMedia\) \}, away: d\.away \?\? \[\]/);
    assert.match(g, /Array\.isArray\(d\.away\) \? \{ away: d\.away as string\[\] \}/);
    assert.match(g, /const othersMedia = [^\n]*filter\(\(\[id\]\) => id !== me\)/);
  });
  it('a reconnecting member’s tile reads Reconnecting', () => {
    assert.match(readFileSync('src/app/call/group.tsx', 'utf8'), /link: room\.away\?\.includes\(id\) \? 'disconnected' : room\.peerState\?\.\[id\]/);
  });
  it('after a restart, a room I can’t return to is left, after a second check', () => {
    const h = readFileSync('src/components/GroupCallHost.tsx', 'utf8');
    assert.match(h, /r\?\.group\?\.state === 'joined' && r\.group\.roomId && !r\.group\.toGroup && !groupCall\.getState\(\)\.room/);
    assert.match(h, /n\?\.group\?\.state === 'joined' && n\.group\.roomId === roomId\) void port\.emit\('gcall:leave', \{ roomId \}\)/);
    assert.match(h, /clearTimeout\(staleTimer\)/);
  });
});
