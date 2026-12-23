import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
// @ts-expect-error no type package for react-dom here; only this test uses it
import { renderToString } from 'react-dom/server';
import { sameFields, useSticky } from '../src/lib/useSticky';

test('a dialog that opens after mounting does not loop ("Too many re-renders")', () => {
  // like ConfirmDialog: closed on the first pass, then open, with its content object built every render
  function Dialog() {
    const [open, setOpen] = useState(false);
    if (!open) setOpen(true);
    const s = useSticky(open ? { title: 'Delete this chat?', message: 'm' } : null);
    return createElement('b', null, s?.title ?? '');
  }
  assert.equal(renderToString(createElement(Dialog)), '<b>Delete this chat?</b>');
});

test('sameFields: equal fields match, any changed field does not', () => {
  assert.equal(sameFields({ a: 1, b: undefined }, { a: 1, b: undefined }), true);
  assert.equal(sameFields({ a: 1 }, { a: 2 }), false);
  assert.equal(sameFields({ a: undefined }, { b: undefined }), false);
  assert.equal(sameFields({ a: 1 }, null), false);
  assert.equal(sameFields('x', 'x'), true);
});
