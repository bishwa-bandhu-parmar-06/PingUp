/// <reference types="node" />
/** Chat wallpaper model: presets, parsing / serialising, resolution order, dimming and photo cleanup. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_WALLPAPER, DOODLE, MAX_DIM, PRESETS, clampDim, dimApplies, effectiveDim, lookFor, orphanedPhoto,
  parseWallpaper, resolveWallpaper, sameSetting, serializeWallpaper, wallpaperLabel, wallpaperScheme, type WallpaperSetting,
} from '@/lib/wallpaper';

const photo = (uri: string, dim = 0.35): WallpaperSetting => ({ choice: { kind: 'photo', uri }, dim });

describe('wallpaper presets', () => {
  it('has 6–8 presets with unique ids and both modes', () => {
    assert.ok(PRESETS.length >= 6 && PRESETS.length <= 8);
    assert.equal(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length);
    for (const p of PRESETS) for (const look of [p.dark, p.light]) assert.match(look.colors[0], /^#[0-9A-F]{6}$/i);
  });
  it('keeps the doodle subtle: 4–7% dark, 6–9% light', () => {
    assert.ok(DOODLE.dark.inkOpacity >= 0.04 && DOODLE.dark.inkOpacity <= 0.07);
    assert.ok(DOODLE.light.inkOpacity >= 0.06 && DOODLE.light.inkOpacity <= 0.09);
    for (const p of PRESETS) assert.ok(p.dark.inkOpacity <= 0.09 && p.light.inkOpacity <= 0.09);
  });
  it('unknown preset ids fall back to the doodle', () => {
    assert.equal(lookFor({ kind: 'preset', id: 'nope' }, 'dark'), DOODLE.dark);
    assert.equal(lookFor({ kind: 'preset', id: 'ocean-dusk' }, 'light'), PRESETS.find((p) => p.id === 'ocean-dusk')!.light);
    assert.equal(wallpaperLabel({ kind: 'preset', id: 'warm-sand' }), 'Warm Sand');
  });
});

describe('wallpaper storage format', () => {
  it('round-trips every kind', () => {
    for (const s of [DEFAULT_WALLPAPER, { choice: { kind: 'preset', id: 'midnight-grid' }, dim: 0.2 }, photo('file:///data/PingUp/Wallpapers/a.jpg')] as WallpaperSetting[]) {
      assert.ok(sameSetting(parseWallpaper(serializeWallpaper(s)), s));
    }
  });
  it('rejects malformed or unsafe values', () => {
    for (const raw of [null, '', '{', '{"choice":{"kind":"preset","id":"gone"}}', '{"choice":{"kind":"photo","uri":"https://x/y.jpg"}}', '{"choice":{"kind":"video"}}']) {
      assert.equal(parseWallpaper(raw), null);
    }
  });
  it('clamps the dim level', () => {
    assert.equal(clampDim(-1), 0);
    assert.equal(clampDim(5), MAX_DIM);
    assert.equal(clampDim(Number.NaN), 0);
    assert.equal(parseWallpaper('{"choice":{"kind":"doodle"},"dim":3}')!.dim, MAX_DIM);
  });
});

describe('wallpaper resolution and dimming', () => {
  const global: WallpaperSetting = { choice: { kind: 'preset', id: 'soft-gradient' }, dim: 0.1 };
  it('chat override beats global beats default', () => {
    const own = photo('file:///w/c.jpg');
    assert.equal(resolveWallpaper(global, own), own);
    assert.equal(resolveWallpaper(global, null), global);
    assert.equal(resolveWallpaper(undefined, undefined), DEFAULT_WALLPAPER);
  });
  it('dims only in dark mode or on photos', () => {
    assert.equal(dimApplies(global.choice, 'light'), false);
    assert.equal(effectiveDim(global, 'light'), 0);
    assert.equal(effectiveDim(global, 'dark'), 0.1);
    assert.equal(effectiveDim(photo('file:///w/p.jpg', 0.4), 'light'), 0.4);
  });
  it('follows the app theme mode', () => {
    assert.equal(wallpaperScheme('light'), 'light');
    assert.equal(wallpaperScheme('dark'), 'dark');
  });
});

describe('wallpaper photo cleanup', () => {
  it('deletes a replaced photo only when nothing else uses it', () => {
    const a = photo('file:///w/a.jpg');
    assert.equal(orphanedPhoto(a, DEFAULT_WALLPAPER, []), 'file:///w/a.jpg');
    assert.equal(orphanedPhoto(a, null, ['file:///w/a.jpg']), null);
    assert.equal(orphanedPhoto(a, photo('file:///w/a.jpg', 0.6), []), null);
    assert.equal(orphanedPhoto(DEFAULT_WALLPAPER, a, []), null);
  });
});
