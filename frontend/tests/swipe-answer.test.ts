/// <reference types="node" />
/** Incoming call: swipe up to answer, with animated arrows. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { SWIPE_ANSWER_DISTANCE, clampDrag, swipeEnd, swipeProgress } from '@/lib/swipeAnswerCore';

describe('swipe up to answer', () => {
  it('answers only after a long enough swipe up, or a quick flick', () => {
    assert.equal(swipeEnd(-SWIPE_ANSWER_DISTANCE, 0), 'answer');
    assert.equal(swipeEnd(-SWIPE_ANSWER_DISTANCE - 40, 0.2), 'answer');
    assert.equal(swipeEnd(-40, -1.5), 'answer');
    // a slow, short drag springs back
    assert.equal(swipeEnd(-60, -0.2), 'back');
    // dragging down never answers
    assert.equal(swipeEnd(80, 2), 'back');
  });
  it('a tap only nudges, it never answers', () => {
    assert.equal(swipeEnd(0, 0), 'tap');
    assert.equal(swipeEnd(-5, -3), 'tap');
  });
  it('the button only moves up, a little past the goal', () => {
    assert.equal(clampDrag(50), 0);
    assert.equal(clampDrag(-30), -30);
    assert.equal(clampDrag(-1000), -SWIPE_ANSWER_DISTANCE * 1.25);
    assert.equal(swipeProgress(0), 0);
    assert.equal(swipeProgress(-SWIPE_ANSWER_DISTANCE / 2), 0.5);
    assert.equal(swipeProgress(-1000), 1);
  });
  it('the incoming screen uses the swipe button, with arrows and a screen-reader action', () => {
    const root = path.join(__dirname, '..');
    const screen = fs.readFileSync(path.join(root, 'src/app/call/incoming.tsx'), 'utf8');
    assert.match(screen, /<SwipeToAnswer media=\{media\} disabled=\{handled\} onAnswer=/);
    const btn = fs.readFileSync(path.join(root, 'src/components/SwipeToAnswer.tsx'), 'utf8');
    assert.match(btn, /ChevronUp/);
    assert.match(btn, /accessibilityActions=\{\[\{ name: 'activate' \}\]\}/);
    assert.match(btn, /motionOff\(\)/);
  });
});
