import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanUsername, contactNameProblem } from '../src/lib/newContact';

describe('New contact form', () => {
  test('name rules', () => {
    assert.equal(contactNameProblem('', '  '), 'Enter a name');
    assert.equal(contactNameProblem('Priya', ''), '');
    assert.equal(contactNameProblem('', 'Iyer'), '');
    assert.equal(contactNameProblem('a'.repeat(61), ''), 'Name is too long');
    assert.notEqual(contactNameProblem('Pri\u0000ya', ''), '');
  });
  test('username: optional, "@" and case dropped, server rules applied', () => {
    assert.deepEqual(cleanUsername('  '), { value: '', problem: '' });
    assert.deepEqual(cleanUsername('@Rahul.K'), { value: 'rahul.k', problem: '' });
    assert.ok(cleanUsername('ab').problem);
    assert.ok(cleanUsername('a..b').problem);
    assert.ok(cleanUsername('.abc').problem);
    assert.ok(cleanUsername('abc-def').problem);
  });
});
