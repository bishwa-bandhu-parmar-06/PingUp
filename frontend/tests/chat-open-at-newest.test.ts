/// <reference types="node" />
/** A chat opens at its newest message, without drawing the old ones first. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const chat = readFileSync(new URL('../src/app/chat/[id].tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const list = chat.slice(chat.indexOf('{opened ? <FlatList'), chat.indexOf('{showJump || newBelow ?'));

test('the list is drawn from the newest message up, so opening never scrolls through old ones', () => {
  assert.match(chat, /groupAlbums\(withCalls\)\.reverse\(\)/);
  assert.match(list, /\n\s+inverted\n/);
  assert.doesNotMatch(chat, /scrollToEnd/);
  // the row above a message is the next one in the list
  assert.match(list, /const prev = rows\[index \+ 1\]/);
  assert.match(list, /ListFooterComponent=[\s\S]*GroupIntro/);
});

test('older pages load only near the oldest message, not on opening', () => {
  assert.match(list, /onEndReached=\{\(\) => \{ if \(history\?\.hasMore\) app\.loadOlder/);
  assert.equal(chat.split('app.loadOlder(').length, 2);
});

test('the list waits for the chat’s history; what was there when it opened or loads later never animates in', () => {
  assert.match(chat, /if \(!opened && \(historyRead \|\| waited\)\) \{/);
  assert.match(list, /animateIn=\{item\.createdAt > opened\.newestAt\}/);
});

test('unread messages never move the opening place away from the newest one', () => {
  // the only jumps to a row: search / reply / "Show in chat", and their retry
  assert.equal(chat.split('scrollToIndex(').length - 1, 2);
  assert.doesNotMatch(chat, /initialScrollIndex|startAt/);
  assert.match(list, /const unreadHere = !!dividerId/);
});
