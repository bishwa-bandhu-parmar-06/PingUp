import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripResent } from '../src/components/screenLogic';

test('text typed right after a send loses the sent text Android put back in front', () => {
  assert.equal(stripResent('hellowor', 'hello'), 'wor');
  assert.equal(stripResent('hello', 'hello'), '');
  // the clear went through: new typing is left alone
  assert.equal(stripResent('w', 'hello'), null);
  assert.equal(stripResent('anything', ''), null);
});

test('the composer sends its newest text and a fast second tap is not a voice note', () => {
  const src = readFileSync('src/components/InputBar.tsx', 'utf8');
  assert.match(src, /onSend\(text\)/);
  assert.match(src, /onChangeText=\{change\}/);
  assert.match(src, /lastSend\.current\.at < 700\) return/);
  const chat = readFileSync('src/app/chat/[id].tsx', 'utf8');
  assert.match(chat, /const body = typed \?\? text;/);
});

test('a clear dropped twice in a row is still stripped: the whole box text at send time goes', () => {
  // box held "ab" (screen showed "b") when "b" was sent; then "c" was typed
  assert.equal(stripResent('abc', 'ab'), 'c');
  const src = readFileSync('src/components/InputBar.tsx', 'utf8');
  assert.match(src, /stripResent\(v, s\.raw\)/);
});
