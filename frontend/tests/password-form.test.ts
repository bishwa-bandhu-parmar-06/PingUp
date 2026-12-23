/// <reference types="node" />
/** Set / Change password: the button always works, so this decides what it says when something is missing. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passwordFormProblem as p } from '../src/lib/passwordForm';

const good = 'Str0ng!pass';

test('setting a first password never asks for a current one', () => {
  assert.equal(p({ needsCurrent: false, current: '', next: good, again: good }), null);
});
test('changing needs the current password, and a different new one', () => {
  assert.match(p({ needsCurrent: true, current: '', next: good, again: good }) ?? '', /current/);
  assert.match(p({ needsCurrent: true, current: good, next: good, again: good }) ?? '', /different/);
  assert.equal(p({ needsCurrent: true, current: 'old', next: good, again: good }), null);
});
test('says what is wrong with the new password', () => {
  const f = { needsCurrent: false, current: '' };
  assert.match(p({ ...f, next: '', again: '' }) ?? '', /new password/);
  assert.match(p({ ...f, next: 'abc', again: 'abc' }) ?? '', /At least/);
  assert.match(p({ ...f, next: good, again: '' }) ?? '', /again/);
  assert.match(p({ ...f, next: good, again: `${good}x` }) ?? '', /match/);
});
