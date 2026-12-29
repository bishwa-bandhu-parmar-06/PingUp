import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFormatted, plainPreview, wrapSelection, type FmtRun } from '../src/lib/textFormat';

const fmt = (t: string) => parseFormatted(t).map((r: FmtRun) => {
  const f = [r.quote && 'q', r.bold && 'b', r.italic && 'i', r.strike && 's', r.code && 'c', r.mono && 'm'].filter(Boolean).join('');
  return f ? `[${f}:${r.text}]` : r.text;
}).join('');
const all = (t: string) => ({ start: 0, end: t.length });

test('text around a link or an e-mail address is formatted', () => {
  assert.equal(fmt('*see https://x.com*'), '[b:see https://x.com]');
  // the last _ may belong to the link: the link stays whole
  assert.equal(fmt('_look at www.x.com/a_b_'), '_look at www.x.com/a_b_');
  assert.equal(fmt('_me@x.com_'), '[i:me@x.com]');
  assert.equal(fmt('*_go https://x.com_*'), '[bi:go https://x.com]');
  assert.equal(fmt('https://x.com/*a*'), 'https://x.com/*a*');
  assert.equal(fmt('https://x.com/a_b_c_ ok'), 'https://x.com/a_b_c_ ok');
});

test('lists and quotes', () => {
  assert.equal(fmt('- milk\n- *eggs*'), '• milk\n• [b:eggs]');
  assert.equal(fmt('* one\n* two'), '• one\n• two');
  assert.equal(fmt('> said _this_\nok'), '[q:▎ said ][qi:this]\nok');
  assert.equal(fmt('a - b > c'), 'a - b > c');
  assert.equal(fmt('`x`- y'), '[c:x]- y');
  assert.equal(fmt('5 -\n-\n>'), '5 -\n-\n>');
  assert.equal(fmt('-5 and >.<'), '-5 and >.<');
  assert.equal(plainPreview('> *hi*\n- a'), 'hi\n• a');
});

test('a marker after a Hindi vowel sign is inside the word', () => {
  assert.equal(fmt('की*बात*'), 'की*बात*');
  assert.equal(fmt('*की* बात'), '[b:की] बात');
});

test('several lines: every line is wrapped, and unwrapped again', () => {
  const t = 'one\n\n- two ';
  const on = wrapSelection(t, all(t), 'bold');
  assert.equal(on.text, '*one*\n\n- *two* ');
  assert.equal(fmt(on.text), '[b:one]\n\n• [b:two] ');
  const p = '*one*\n*two*';
  assert.equal(wrapSelection(p, all(p), 'bold').text, 'one\ntwo');
  assert.equal(wrapSelection('a\nb', { start: 0, end: 3 }, 'mono').text, '```a\nb```');
});

test('bold then italic: each one comes off on its own', () => {
  const b = wrapSelection('hey', all('hey'), 'bold');
  const bi = wrapSelection(b.text, b.selection, 'italic');
  assert.equal(bi.text, '*_hey_*');
  const i = wrapSelection(bi.text, bi.selection, 'bold');
  assert.deepEqual(i, { text: '_hey_', selection: { start: 1, end: 4 } });
  assert.equal(wrapSelection(i.text, i.selection, 'italic').text, 'hey');
});

test('several lines, bold and italic: each comes off on its own, list marks stay', () => {
  const press = (t: string, k: 'bold' | 'italic') => wrapSelection(t, all(t), k).text;
  const both = press(press('one two\nthree', 'bold'), 'italic');
  assert.equal(both, '_*one two*_\n_*three*_');
  assert.equal(press(both, 'bold'), '_one two_\n_three_');
  assert.equal(press(press(both, 'bold'), 'italic'), 'one two\nthree');
  assert.equal(press('- *a*\n- *b*', 'bold'), '- a\n- b');
  assert.equal(press('*a*\nb', 'bold'), '*a*\n*b*');
  // the markers are part of the selection
  assert.equal(press('*_hey_*', 'italic'), '*hey*');
});
