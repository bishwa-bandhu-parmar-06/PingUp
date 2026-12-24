import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fitLineHeight, scaleFont } from '../src/lib/fontScaleCore';
import { FONT_SCALE, parseChatSettings } from '../src/lib/chatSettingsCore';

test('medium leaves text untouched', () => {
  const s = { fontSize: 15, lineHeight: 21, color: '#fff' };
  assert.equal(scaleFont(s, FONT_SCALE.medium), s);
});

test('large and small scale size and line height, keep the rest', () => {
  assert.deepEqual(scaleFont({ fontSize: 15, lineHeight: 21, color: 'x' }, FONT_SCALE.large), { fontSize: 18, lineHeight: 25.2, color: 'x' });
  assert.deepEqual(scaleFont({ fontSize: 15 }, FONT_SCALE.small), { fontSize: 13.1 });
});

test('big text gets a line height that fits; text that already fits is untouched', () => {
  assert.equal(fitLineHeight(15, 21), 21);
  assert.equal(fitLineHeight(17, 21), 21);
  assert.equal(fitLineHeight(24, 21), 30);
  assert.equal(fitLineHeight(40, 21), 50);
  assert.equal(fitLineHeight(undefined, 21), 21);
  assert.equal(fitLineHeight(24, undefined), undefined);
});

test('styles without a size and bad multipliers are left alone', () => {
  assert.deepEqual(scaleFont({ color: 'x' } as { color: string; fontSize?: number }, 1.2), { color: 'x' });
  const s = { fontSize: 15 };
  assert.equal(scaleFont(s, Number.NaN), s);
  assert.equal(scaleFont(s, 0), s);
});

test('a saved font size survives a reload; junk falls back to medium', () => {
  assert.equal(parseChatSettings(JSON.stringify({ fontSize: 'large' })).fontSize, 'large');
  assert.equal(parseChatSettings(JSON.stringify({ fontSize: 'huge' })).fontSize, 'medium');
});

test('every AppText follows the setting, and bubbles are not scaled twice', () => {
  const appText = readFileSync('src/components/AppText.tsx', 'utf8');
  assert.match(appText, /useFontScale\(\)/);
  assert.match(appText, /scaleFont\(flat, k\)/);
  const bubble = readFileSync('src/components/MessageBubble.tsx', 'utf8');
  assert.doesNotMatch(bubble, /FONT_SCALE/);
  const appearance = readFileSync('src/app/appearance.tsx', 'utf8');
  assert.doesNotMatch(appearance, /Small · Medium · Large/);
});
