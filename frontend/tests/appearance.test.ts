/// <reference types="node" />
/** Settings › Appearance: palettes, bubble themes, wallpapers and app icons. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { APP_ICONS, DEFAULT_ICON, iconById, isAppIcon } from '@/lib/appIconsCore';
import { BUBBLE_THEMES, DEFAULT_BUBBLE, bubbleLabel, isBubbleTheme, resolveBubbles } from '@/lib/bubbleThemeCore';
import {
  CATEGORIES, GRADIENTS, LIBRARY_PHOTOS, LIVES, SOLIDS, gradientPoints, parseWallpaper, photoFullUrl, photoThumbUrl,
  serializeWallpaper, wallpaperLabel, type WallpaperSetting,
} from '@/lib/wallpaper';
import {
  ACCENTS, DEFAULT_APP_THEME, contrast, inkOn, mix, parseAppTheme, resolveMode, resolvePalette, themeLabel,
} from '@/theme/palettes';

const MODES = ['dark', 'light'] as const;
const HEX = /^#[0-9A-F]{6}$/i;

describe('app theme', () => {
  it('default is dark + maroon, and dark maroon keeps PingUp’s exact original colours', () => {
    assert.deepEqual(DEFAULT_APP_THEME, { mode: 'dark', accent: 'maroon' });
    const p = resolvePalette('dark', 'maroon');
    assert.equal(p.bg, '#0F0F12');
    assert.equal(p.accent, '#8B1E3F');
    assert.equal(p.accentText, '#E0577F');
    assert.equal(p.bubbleSent, '#5C162B');
  });
  it('light really is light, dark really is dark', () => {
    const d = resolvePalette('dark', 'ocean');
    const l = resolvePalette('light', 'ocean');
    assert.ok(contrast(d.bg, '#000000') < 1.3 && contrast(l.bg, '#FFFFFF') < 1.1);
    assert.ok(contrast(l.text, l.bg) >= 12 && contrast(d.text, d.bg) >= 12);
  });
  it('every accent: accent-coloured text is readable (AA) on the background and surface, in both modes', () => {
    assert.equal(ACCENTS.length, 12);
    assert.equal(new Set(ACCENTS.map((a) => a.id)).size, ACCENTS.length);
    for (const a of ACCENTS) {
      for (const m of MODES) {
        const p = resolvePalette(m, a.id);
        assert.ok(contrast(p.accentText, p.bg) >= 4.5, `${a.id} ${m} accentText on bg: ${contrast(p.accentText, p.bg).toFixed(2)}`);
        assert.ok(contrast(p.accentText, p.surface) >= 4.4, `${a.id} ${m} accentText on surface`);
        assert.ok(contrast(p.textSecondary, p.surface) >= 4.5, `${m} secondary text`);
        // white button labels on the accent stay legible (large / bold text ≥ 3:1)
        assert.ok(contrast('#FFFFFF', p.accent) >= 3, `${a.id} white on accent`);
      }
    }
  });
  it('system follows the phone; unknown → dark', () => {
    assert.equal(resolveMode('system', 'light'), 'light');
    assert.equal(resolveMode('system', 'dark'), 'dark');
    assert.equal(resolveMode('system', null), 'dark');
    assert.equal(resolveMode('light', 'dark'), 'light');
    assert.equal(themeLabel('system'), 'System default');
  });
  it('saved theme is read defensively', () => {
    assert.deepEqual(parseAppTheme(JSON.stringify({ mode: 'light', accent: 'teal' })), { mode: 'light', accent: 'teal' });
    assert.deepEqual(parseAppTheme('{bad'), DEFAULT_APP_THEME);
    assert.deepEqual(parseAppTheme(JSON.stringify({ mode: 'neon', accent: 'nope' })), DEFAULT_APP_THEME);
    assert.deepEqual(parseAppTheme(null), DEFAULT_APP_THEME);
  });
  it('colour helpers', () => {
    assert.equal(mix('#000000', '#FFFFFF', 0.5), '#808080');
    assert.equal(inkOn('#FFFFFF'), '#111114');
    assert.equal(inkOn('#000000'), '#FFFFFF');
  });
});

describe('chat bubble themes', () => {
  it('16 named pairs + Default, unique ids', () => {
    assert.equal(BUBBLE_THEMES.length, 16);
    assert.equal(new Set(BUBBLE_THEMES.map((t) => t.id)).size, 16);
    assert.ok(isBubbleTheme(DEFAULT_BUBBLE) && isBubbleTheme('ocean') && !isBubbleTheme('x'));
    assert.equal(bubbleLabel('nope'), 'Default');
  });
  it('every theme, both modes: sent and received differ, and text + time are readable on each', () => {
    for (const m of MODES) {
      const pal = resolvePalette(m, 'maroon');
      for (const id of [DEFAULT_BUBBLE, ...BUBBLE_THEMES.map((t) => t.id)]) {
        const b = resolveBubbles(id, m, pal);
        assert.ok(HEX.test(b.sent) && HEX.test(b.recv), `${id} ${m} hex`);
        assert.notEqual(b.sent.toUpperCase(), b.recv.toUpperCase(), `${id} ${m}: pair must differ`);
        assert.ok(contrast(b.sentText, b.sent) >= 4.5, `${id} ${m} sent text ${contrast(b.sentText, b.sent).toFixed(2)}`);
        assert.ok(contrast(b.recvText, b.recv) >= 4.5, `${id} ${m} received text ${contrast(b.recvText, b.recv).toFixed(2)}`);
        assert.ok(contrast(b.sentAccent, b.sent) >= 3, `${id} ${m} sent accent`);
        assert.ok(contrast(b.recvAccent, b.recv) >= 3, `${id} ${m} received accent`);
      }
    }
  });
  it('Default follows the app theme accent; unknown ids fall back to it', () => {
    const teal = resolvePalette('dark', 'teal');
    assert.equal(resolveBubbles(DEFAULT_BUBBLE, 'dark', teal).sent, teal.bubbleSent);
    assert.deepEqual(resolveBubbles('ghost', 'dark', teal), resolveBubbles(DEFAULT_BUBBLE, 'dark', teal));
  });
});

describe('wallpaper library', () => {
  const round = (s: WallpaperSetting) => parseWallpaper(serializeWallpaper(s));
  it('solid, gradient, live and labelled photo choices are saved and read back', () => {
    const cases: WallpaperSetting[] = [
      { choice: { kind: 'solid', color: '#0C1A2B' }, dim: 0.2 },
      { choice: { kind: 'gradient', id: 'aurora' }, dim: 0 },
      { choice: { kind: 'live', id: 'starry-night' }, dim: 0.1 },
      { choice: { kind: 'photo', uri: 'file:///w/p.jpg', label: 'Waterfall' }, dim: 0.35 },
      { choice: { kind: 'photo', uri: 'file:///w/q.jpg' }, dim: 0.35 },
    ];
    for (const c of cases) assert.deepEqual(round(c), c);
  });
  it('tampered values are refused', () => {
    assert.equal(parseWallpaper(JSON.stringify({ choice: { kind: 'solid', color: 'red' } })), null);
    assert.equal(parseWallpaper(JSON.stringify({ choice: { kind: 'gradient', id: 'nope' } })), null);
    assert.equal(parseWallpaper(JSON.stringify({ choice: { kind: 'live', id: 'nope' } })), null);
    assert.equal(parseWallpaper(JSON.stringify({ choice: { kind: 'photo', uri: 'https://x/y.jpg' } })), null, 'only files on the phone');
  });
  it('labels', () => {
    assert.equal(wallpaperLabel({ kind: 'solid', color: '#0C1A2B' }), 'Navy');
    assert.equal(wallpaperLabel({ kind: 'gradient', id: 'sunrise' }), 'Sunrise');
    assert.equal(wallpaperLabel({ kind: 'live', id: 'bubbles' }), 'Bubbles · live');
    assert.equal(wallpaperLabel({ kind: 'photo', uri: 'file:///a', label: 'Alps' }), 'Alps');
    assert.equal(wallpaperLabel({ kind: 'photo', uri: 'file:///a' }), 'Custom photo');
  });
  it('catalogue: every category has options, ids unique, colours valid', () => {
    assert.deepEqual(CATEGORIES.map((c) => c.label), ['Featured', 'Nature', 'Live', 'Vibrant', 'Gradient', 'Solid colours', 'Patterns']);
    assert.ok(SOLIDS.length >= 20 && SOLIDS.every((s) => HEX.test(s.color)));
    assert.equal(new Set(SOLIDS.map((s) => s.color)).size, SOLIDS.length);
    assert.ok(GRADIENTS.length >= 12 && GRADIENTS.every((g) => g.colors.length >= 2 && g.colors.every((c) => HEX.test(c))));
    assert.equal(new Set(GRADIENTS.map((g) => g.id)).size, GRADIENTS.length);
    assert.ok(LIVES.length >= 6 && new Set(LIVES.map((l) => l.kind)).size === 4);
    for (const cat of ['featured', 'nature', 'vibrant'] as const) assert.ok(LIBRARY_PHOTOS.filter((p) => p.category === cat).length >= 10, cat);
    assert.equal(new Set(LIBRARY_PHOTOS.map((p) => p.picsum)).size, LIBRARY_PHOTOS.length, 'no photo twice');
    assert.equal(new Set(LIBRARY_PHOTOS.map((p) => p.label)).size, LIBRARY_PHOTOS.length, 'labels identify photos');
  });
  it('photo URLs: small previews, phone-sized portrait download', () => {
    const p = LIBRARY_PHOTOS[0];
    assert.equal(photoThumbUrl(p), `https://picsum.photos/id/${p.picsum}/240/400`);
    assert.equal(photoFullUrl(p), `https://picsum.photos/id/${p.picsum}/1080/1920`);
  });
  it('gradient angles map like CSS', () => {
    assert.deepEqual(gradientPoints(180), { start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } });
    assert.deepEqual(gradientPoints(90), { start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } });
    assert.deepEqual(gradientPoints(0), { start: { x: 0.5, y: 1 }, end: { x: 0.5, y: 0 } });
  });
});

describe('app icons', () => {
  it('12 icons, Classic is the default, ids are valid Android names', () => {
    assert.equal(APP_ICONS.length, 12);
    assert.equal(DEFAULT_ICON, 'classic');
    assert.equal(APP_ICONS[0].id, 'classic');
    assert.equal(new Set(APP_ICONS.map((i) => i.id)).size, 12);
    for (const i of APP_ICONS) {
      assert.match(i.id, /^[a-z][a-z0-9]*$/);
      assert.ok(HEX.test(i.bg[0]) && HEX.test(i.bg[1]) && HEX.test(i.fg) && HEX.test(i.dot), i.id);
      // the bubble glyph stands out from its background
      assert.ok(contrast(i.fg, mix(i.bg[0], i.bg[1], 0.5)) >= 2.2, `${i.id} glyph contrast`);
    }
    assert.ok(isAppIcon('ocean') && !isAppIcon('../x'));
    assert.equal(iconById('nope').id, 'classic');
  });
  it('every icon has its generated Android images (scripts/gen-app-icons.py)', () => {
    const dir = path.join(__dirname, '..', 'assets', 'app-icons');
    for (const i of APP_ICONS) {
      for (const part of ['foreground', 'background', 'legacy']) {
        const f = path.join(dir, `${i.id}-${part}.png`);
        assert.ok(fs.existsSync(f) && fs.statSync(f).size > 1000, f);
      }
    }
  });
});

describe('theme-aware state tokens (UI fixes)', () => {
  it('read ticks, badges and unchecked controls stay readable in both themes and every accent', () => {
    for (const m of ['dark', 'light'] as const) {
      for (const a of ACCENTS) {
        const p = resolvePalette(m, a.id);
        assert.ok(contrast(p.tickReadCyan, p.bubbleSent) >= 3, `${a.id} ${m} cyan tick ${contrast(p.tickReadCyan, p.bubbleSent).toFixed(2)}`);
        assert.ok(contrast(p.tickReadRose, p.bubbleSent) >= 3, `${a.id} ${m} rose tick ${contrast(p.tickReadRose, p.bubbleSent).toFixed(2)}`);
        assert.ok(contrast(p.badgeInvertedText, p.badgeInverted) >= 4.5, `${a.id} ${m} inverted badge`);
        assert.ok(contrast(p.badgeMutedText, p.badgeMuted) >= 4.5, `${m} muted badge`);
      }
      const p = resolvePalette(m, 'maroon');
      assert.ok(contrast(p.control, p.surface) >= 3 && contrast(p.control, p.raised) >= 3, `${m} control ring`);
      // the small FAB draws colors.text on colors.raised
      assert.ok(contrast(p.text, p.raised) >= 4.5, `${m} small FAB icon`);
    }
  });
  it('dark keeps the original read-tick shades', () => {
    const d = resolvePalette('dark', 'maroon');
    assert.equal(d.tickReadCyan, '#38BDF8');
    assert.equal(d.tickReadRose, '#FB7185');
  });
});
