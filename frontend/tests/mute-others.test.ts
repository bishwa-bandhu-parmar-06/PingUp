/// <reference types="node" />
/** Muting someone else in a group call: a button on their tile, a long press, and while a screen is shared. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const g = readFileSync(new URL('../src/app/call/group.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sharing = g.slice(g.indexOf('if (room.sharing || sharer) {'), g.indexOf('// tap a tile:'));
const grid = g.slice(g.indexOf('// tap a tile:'));

test('only someone else who is in the call and can be heard', () => {
  assert.match(g, /const canMute = .*!x\.self && room\.joined\.includes\(x\.id\) && !room\.peerMedia\[x\.id\]\?\.muted;/);
});

test('their tile shows a mute button that asks first', () => {
  assert.match(grid, /\{canMute\(x\) && \(!big \|\| x === big\) \? \(\n\s+<Pressable onPress=\{\(\) => askMute\(x\)\}/);
  assert.match(grid, /\{muteDialog\}/);
});

test('it works while a screen is shared too', () => {
  assert.match(sharing, /onLongPress=\{\(\) => askMute\(x\)\}/);
  assert.match(sharing, /\{muteDialog\}/);
});
