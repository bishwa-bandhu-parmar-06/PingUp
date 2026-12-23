import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { capTrim, clipTime, estimateBytes, fitsHd, GIF_MAX_SEC, isTrimmed, MAX_VIDEO_BYTES, moveHandle, sentBytes, sourceBitrate, standardVideoSize, timelineTimes } from '../src/lib/videoMath';
import { nextUploadQuality, UPLOAD_QUALITIES } from '../src/lib/dataSettingsCore';

describe('video trim timeline', () => {
  test('handles stay inside the clip and keep it at least a second long', () => {
    const t = { start: 0, end: 10 };
    assert.deepEqual(moveHandle(t, 'start', 3, 10), { start: 3, end: 10 });
    assert.deepEqual(moveHandle(t, 'start', -5, 10), { start: 0, end: 10 });
    assert.deepEqual(moveHandle(t, 'end', 4, 10), { start: 0, end: 10 });
    assert.deepEqual(moveHandle({ start: 4, end: 6 }, 'start', 5, 10), { start: 5, end: 6 });
    assert.deepEqual(moveHandle({ start: 4, end: 6 }, 'end', -5, 10), { start: 4, end: 5 });
  });
  test('GIF mode caps the clip at 7 seconds from either handle', () => {
    assert.deepEqual(moveHandle({ start: 0, end: 7 }, 'end', 3, 20, GIF_MAX_SEC), { start: 0, end: 7 });
    assert.deepEqual(moveHandle({ start: 10, end: 17 }, 'start', -6, 20, GIF_MAX_SEC), { start: 10, end: 17 });
    assert.deepEqual(capTrim({ start: 2, end: 30 }, GIF_MAX_SEC), { start: 2, end: 9 });
    assert.deepEqual(capTrim({ start: 2, end: 5 }, GIF_MAX_SEC), { start: 2, end: 5 });
  });
  test('trimmed only when something is actually cut', () => {
    assert.equal(isTrimmed({ start: 0, end: 10 }, 10), false);
    assert.equal(isTrimmed({ start: 0.02, end: 9.99 }, 10), false);
    assert.equal(isTrimmed({ start: 1, end: 10 }, 10), true);
  });
  test('frames sit in the middle of equal slices', () => {
    assert.deepEqual(timelineTimes(10, 5), [1, 3, 5, 7, 9]);
    assert.deepEqual(timelineTimes(0, 5), []);
  });
});

describe('video size and labels', () => {
  test('the pill shows length and the size that will be sent', () => {
    assert.equal(clipTime(5), '0:05');
    assert.equal(clipTime(80.4), '1:20');
    const half = estimateBytes(4_000_000, 10, { start: 0, end: 5 });
    assert.equal(half, 2_000_000);
    assert.equal(sentBytes(half, 5, true), 2_000_000);
    // standard quality: ~2 Mbps + audio for 5 s ≈ 1.33 MB, never more than the source
    assert.equal(sentBytes(20_000_000, 5, false), 1_330_000);
    assert.equal(sentBytes(500_000, 5, false), 500_000);
  });
  test('standard quality caps the long side at 1280 px, never upscales', () => {
    assert.deepEqual(standardVideoSize(1920, 1080), { width: 1280, height: -1 });
    assert.deepEqual(standardVideoSize(1080, 1920), { width: -1, height: 1280 });
    assert.deepEqual(standardVideoSize(640, 480), { width: -1, height: -1 });
    assert.deepEqual(standardVideoSize(), { width: -1, height: -1 });
  });
  test('the size cap is 32 MB', () => assert.equal(MAX_VIDEO_BYTES, 32 * 1024 * 1024));
});

describe('video messages over E2EE', () => {
  const media = { url: 'https://x/m/a', storageKey: 'k', mimeType: 'video/mp4', size: 10, key: 'a'.repeat(44), iv: 'b'.repeat(16), sha256: 'c'.repeat(44), durationSec: 5 };
  const base = { t: 'msg', chatId: 'c1', id: 'm1', kind: 'video', at: 1 };
  test('a video with its tiny preview, GIF flag and view once parses', async () => {
    const { parsePayload } = await import('../src/lib/e2ee/protocol');
    const p = parsePayload(JSON.stringify({ ...base, caption: 'look', viewOnce: true, media: { ...media, thumb: 'data:image/jpeg;base64,QUJD', gif: true } })) as { kind: string; viewOnce?: boolean; media?: { thumb?: string; gif?: boolean } } | null;
    assert.equal(p?.kind, 'video');
    assert.equal(p?.viewOnce, true);
    assert.equal(p?.media?.thumb, 'data:image/jpeg;base64,QUJD');
    assert.equal(p?.media?.gif, true);
  });
  test('rejects a video without media, a non-JPEG preview, an oversized preview or a bad flag', async () => {
    const { parsePayload } = await import('../src/lib/e2ee/protocol');
    assert.equal(parsePayload(JSON.stringify(base)), null);
    assert.equal(parsePayload(JSON.stringify({ ...base, media: { ...media, thumb: 'https://evil/x.jpg' } })), null);
    assert.equal(parsePayload(JSON.stringify({ ...base, media: { ...media, thumb: `data:image/jpeg;base64,${'A'.repeat(17_000)}` } })), null);
    assert.equal(parsePayload(JSON.stringify({ ...base, media: { ...media, gif: 'yes' } })), null);
  });
});

describe('video upload quality (Standard / HD / Original)', () => {
  test('original keeps the source size, HD caps at ~5 Mbps, standard at ~2 Mbps', () => {
    assert.equal(sentBytes(40_000_000, 10, 'original'), 40_000_000);
    assert.equal(sentBytes(40_000_000, 10, 'hd'), Math.round((10 * 5_128_000) / 8));
    assert.equal(sentBytes(40_000_000, 10, 'standard'), Math.round((10 * 2_128_000) / 8));
    // a small source is never inflated
    assert.equal(sentBytes(1_000_000, 10, 'hd'), 1_000_000);
  });
  test('HD keeps a source that already fits (≤1920 px, ≤~5 Mbps)', () => {
    assert.equal(sourceBitrate(5_000_000, 10), 4_000_000);
    assert.equal(sourceBitrate(0, 10), 0);
    assert.equal(fitsHd(1920, 1080, 4_000_000), true);
    assert.equal(fitsHd(3840, 2160, 4_000_000), false);
    assert.equal(fitsHd(1920, 1080, 16_000_000), false);
    assert.equal(fitsHd(undefined, 1080, 4_000_000), false);
    assert.deepEqual(standardVideoSize(3840, 2160, 1920), { width: 1920, height: -1 });
  });
  test('the quality button cycles Standard → HD → Original', () => {
    assert.deepEqual(UPLOAD_QUALITIES.map((q) => q.value), ['standard', 'hd', 'original']);
    assert.equal(nextUploadQuality('standard'), 'hd');
    assert.equal(nextUploadQuality('hd'), 'original');
    assert.equal(nextUploadQuality('original'), 'standard');
  });
});
