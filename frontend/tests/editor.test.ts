import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { clampRect, colorAt, cropPoint, dragCorner, exportSize, fitContain, rectToPixels, rotatePointCw, smoothPath } from '../src/lib/editorMath';

describe('photo editor geometry', () => {
  test('colour bar: ends and midpoints', () => {
    assert.equal(colorAt(0), '#FFFFFF');
    assert.equal(colorAt(1), '#000000');
    assert.equal(colorAt(2 / 7), '#FF3B30');
    assert.equal(colorAt(-1), '#FFFFFF');
    assert.match(colorAt(0.5 / 7), /^#FFF5[0-9A-F]{2}$/);
  });
  test('smooth path: dot, line and curve', () => {
    assert.equal(smoothPath([], 100, 100), '');
    assert.match(smoothPath([0.5, 0.5], 100, 100), /^M50 50 L50\.1 50$/);
    const d = smoothPath([0, 0, 0.5, 0.5, 1, 0], 200, 100);
    assert.ok(d.startsWith('M0 0 Q100 50 150 25') && d.endsWith('L200 0'), d);
  });
  test('contain fit', () => {
    assert.deepEqual(fitContain(4000, 3000, 400, 800), { width: 400, height: 300 });
    assert.deepEqual(fitContain(1000, 2000, 400, 400), { width: 200, height: 400 });
  });
  test('rotate and crop move marks with the photo', () => {
    assert.deepEqual(rotatePointCw(0, 0), [1, 0]); // top-left → top-right
    assert.deepEqual(rotatePointCw(1, 0), [1, 1]);
    assert.deepEqual(cropPoint(0.5, 0.5, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }), [0.5, 0.5]);
    assert.deepEqual(cropPoint(0.25, 0.75, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }), [0, 1]);
  });
  test('crop box stays inside the photo', () => {
    assert.deepEqual(clampRect({ x: 0.9, y: -1, w: 0.5, h: 2 }), { x: 0.5, y: 0, w: 0.5, h: 1 });
    const r = dragCorner({ x: 0, y: 0, w: 1, h: 1 }, 'tl', 0.2, 0.3);
    assert.deepEqual(r, { x: 0.2, y: 0.3, w: 0.8, h: 0.7 });
    const tiny = dragCorner({ x: 0, y: 0, w: 1, h: 1 }, 'br', -5, -5);
    assert.ok(tiny.w >= 0.08 && tiny.h >= 0.08);
    assert.deepEqual(rectToPixels({ x: 0.1, y: 0.2, w: 0.5, h: 0.5 }, 1000, 500), { originX: 100, originY: 100, width: 500, height: 250 });
  });
  test('flattened size is capped', () => {
    assert.deepEqual(exportSize(4000, 3000, false), { width: 1600, height: 1200 });
    assert.deepEqual(exportSize(4000, 3000, true), { width: 2560, height: 1920 });
    assert.deepEqual(exportSize(800, 600, false), { width: 800, height: 600 });
  });
});

describe('view once', () => {
  const base = { t: 'msg', chatId: 'c1', id: 'm1', kind: 'image', at: 1, media: undefined as unknown };
  test('the encrypted payload carries the flag for photos only', async () => {
    const { parsePayload } = await import('../src/lib/e2ee/protocol');
    const media = { url: 'https://x/m/a', storageKey: 'k', mimeType: 'image/jpeg', size: 10, key: 'a'.repeat(44), iv: 'b'.repeat(16), sha256: 'c'.repeat(44) };
    const ok = parsePayload(JSON.stringify({ ...base, media, viewOnce: true }));
    assert.equal((ok as { viewOnce?: boolean } | null)?.viewOnce, true);
    assert.equal(parsePayload(JSON.stringify({ ...base, kind: 'text', text: 'hi', viewOnce: true })), null);
    assert.equal(parsePayload(JSON.stringify({ ...base, media, viewOnce: 'yes' })), null);
  });
  test('cannot be forwarded or shared, and never joins an album', async () => {
    const { selectionActions } = await import('../src/lib/selection');
    const { groupAlbums } = await import('../src/lib/mediaLayout');
    const photo = (id: string, extra = {}) => ({ id, clientId: id, chatId: 'c', senderId: 'u2', kind: 'image' as const, createdAt: 1000 + Number(id.slice(1)), server: true, media: { mimeType: 'image/jpeg', url: 'https://x' }, ...extra });
    const a = selectionActions([photo('m1', { viewOnce: true })], 5000);
    assert.equal(a.forward, false);
    assert.equal(a.share, false);
    assert.equal(selectionActions([photo('m1')], 5000).forward, true);
    const rows = groupAlbums([photo('m1'), photo('m2'), photo('m3', { viewOnce: true }), photo('m4'), photo('m5')]);
    assert.ok(rows.every((r) => !r.album?.some((x) => x.viewOnce)));
  });
});

test('profile crop: starts as the biggest centred square', async () => {
  const { centredSquare } = await import('../src/lib/editorMath');
  assert.deepEqual(centredSquare(1), { x: 0, y: 0, w: 1, h: 1 });
  const wide = centredSquare(2); // 2000×1000
  assert.deepEqual(wide, { x: 0.25, y: 0, w: 0.5, h: 1 });
  const tall = centredSquare(0.5); // 1000×2000
  assert.deepEqual(tall, { x: 0, y: 0.25, w: 1, h: 0.5 });
});

test('profile crop: dragging a corner keeps it square and inside the photo', async () => {
  const { dragSquareCorner } = await import('../src/lib/editorMath');
  const aspect = 0.75; // 750×1000 portrait
  const start = { x: 0, y: 0.125, w: 1, h: 0.75 }; // a 750×750 square
  // shrink from the bottom-right: the top-left stays put
  const smaller = dragSquareCorner(start, 'br', -0.2, -0.2, aspect);
  assert.equal(smaller.x, 0);
  assert.equal(smaller.y, 0.125);
  assert.ok(Math.abs(smaller.w * aspect - smaller.h) < 1e-9, 'square in real pixels');
  assert.ok(smaller.h < 0.75);
  // growing past the edge stops at the photo
  const grown = dragSquareCorner(smaller, 'br', 5, 5, aspect);
  assert.ok(grown.x + grown.w <= 1 + 1e-9 && grown.y + grown.h <= 1 + 1e-9);
  assert.ok(Math.abs(grown.w * aspect - grown.h) < 1e-9);
  // never smaller than the minimum
  const tiny = dragSquareCorner(start, 'tl', 5, 5, aspect);
  assert.ok(tiny.h >= 0.15 - 1e-9);
});
