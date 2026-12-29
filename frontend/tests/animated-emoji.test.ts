import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { ANIMATED_COUNT, animCode } from '@/lib/animatedEmojiList';

test('animated emoji: one emoji maps to Google\u2019s animation name, with or without FE0F, skin tones included', () => {
  assert.equal(ANIMATED_COUNT, 881);
  assert.equal(animCode('😂'), '1f602');
  assert.equal(animCode(' 💀 '), '1f480');
  assert.equal(animCode('☺️'), '263a_fe0f');
  assert.equal(animCode('☺'), '263a_fe0f');
  assert.equal(animCode('👍🏽'), '1f44d_1f3fd');
  assert.equal(animCode('🙂‍↕️'), '1f642_200d_2195_fe0f');
});

test('animated emoji: two emoji, words or unknown emoji stay as normal emoji', () => {
  for (const t of ['😂😂', 'hi', '', undefined, '🇮🇳', 'ok 😂']) assert.equal(animCode(t), null);
});

test('animated emoji: only a lone emoji with no bubble animates; the plain emoji shows until it loads', () => {
  const b = fs.readFileSync('src/components/MessageBubble.tsx', 'utf8');
  assert.match(b, /const anim = jumbo === 1 && bare \? animCode\(t\) : null;/);
  const c = fs.readFileSync('src/components/AnimatedEmoji.tsx', 'utf8');
  assert.match(c, /if \(!anim\) return <AppText/);
  assert.match(c, /const PLAYS = 3;/);
  const l = fs.readFileSync('src/lib/animatedEmoji.ts', 'utf8');
  assert.match(l, /\/api\/v1\/emoji\/anim\/\$\{code\}/);
  assert.match(l, /new Directory\(Paths\.cache, 'anim-emoji'\)/);
});
