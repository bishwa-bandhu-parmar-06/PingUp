/// <reference types="node" />
/** Full-screen viewer: photos zoom at the fingers; a video's buttons don't stay on the picture. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { seekTo } from '@/lib/videoMath';
import { clampPan, clampZoom, fitted, MAX_ZOOM, zoomAround } from '@/lib/zoomMath';

const src = (p: string) => fs.readFileSync(path.join(process.cwd(), 'src', p), 'utf8').replace(/\r\n/g, '\n');

test('the spot under the fingers stays under them while zooming', () => {
  // 100 px right of the middle, 1× → 3×: that spot must still be at 100
  const pos = zoomAround(0, 100, 100, 1, 3);
  assert.equal(pos + 100 * 3, 100);
  // already moved and zoomed; the fingers also moved by 20
  const next = zoomAround(-50, 40, 60, 2, 4);
  assert.equal(next + ((40 - -50) / 2) * 4, 60);
});

test('zoom and dragging stay inside the photo', () => {
  assert.deepEqual([clampZoom(0.3), clampZoom(2), clampZoom(99), clampZoom(NaN)], [1, 2, MAX_ZOOM, 1]);
  assert.deepEqual(fitted({ width: 400, height: 800 }, { width: 4000, height: 2000 }), { width: 400, height: 200 });
  assert.deepEqual(fitted({ width: 400, height: 800 }, null), { width: 400, height: 800 });
  assert.equal(clampPan(500, 400, 400, 2), 200);
  assert.equal(clampPan(-500, 400, 400, 2), -200);
  // a wide photo still lower than the screen can't be dragged up or down
  assert.equal(Math.abs(clampPan(90, 200, 800, 2)), 0);
});

test('±10 seconds never leaves the video', () => {
  assert.deepEqual([seekTo(-4, 30), seekTo(12, 30), seekTo(36, 30), seekTo(5, 0), seekTo(NaN, 30)], [0, 12, 30, 0, 0]);
});

test('no layer above the photo takes the first finger, and the player has no built-in buttons', () => {
  const zoom = src('components/ZoomablePhoto.tsx');
  assert.match(zoom, /Gesture\.Pinch\(\)/);
  assert.doesNotMatch(zoom, /Pressable|PanResponder/);
  assert.match(src('app/media-viewer.tsx'), /numberActiveTouches === 1/, 'swipe down is one finger only');
  const video = src('components/VideoPage.tsx');
  assert.doesNotMatch(video, /nativeControls(?!=\{false\})/);
  assert.match(video, /setTimeout\(\(\) => setBars\(false\), HIDE_MS\)/);
});


test('video viewer: a hold on a playing video plays it at 2x until the finger lifts, with a 2x label', () => {
    const v = fs.readFileSync('src/components/VideoPage.tsx', 'utf8');
    assert.match(v, /export const HOLD_SPEED = 2;/);
    assert.match(v, /onLongPress=\{\(\) => holdFast\(true\)\} onPressOut=\{\(\) => holdFast\(false\)\}/);
    assert.match(v, /if \(want && !on\) return;/);
    assert.match(v, /useEffect\(\(\) => \{ if \(!active\) speed\(player, 1\); \}, \[active, player\]\);/);
  });

test('chat GIFs play by themselves in the bubble, silent and looping, without the play button', () => {
  const b = fs.readFileSync('src/components/MediaBits.tsx', 'utf8');
  assert.match(b, /const gifNow = !!m\.media\?\.gif && !!uri && !loader && !!getVideoKit\(\);/);
  assert.match(b, /\{gifNow \? <GifLoop uri=\{uri!\}/);
  assert.match(b, /\{gifNow \? null : loader \?/);
  assert.match(b, /p\.loop = true;\r?\n  p\.muted = true;\r?\n  p\.play\(\);/);
});
