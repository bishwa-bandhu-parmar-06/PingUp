import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { isUsername, parseProfileCode, profileCode } from '../src/lib/profileLink';
import { toSafeRoute } from '../src/lib/deepLinks';

describe('profile QR codes', () => {
  test('the code holds only the @username', () => {
    assert.equal(profileCode('@Priya.Iyer'), 'pingup://u/priya.iyer');
    assert.equal(parseProfileCode(profileCode('priya.iyer')), 'priya.iyer');
    assert.equal(parseProfileCode(' pingup://u/Priya.Iyer '), 'priya.iyer');
  });
  test('any other QR code is not a PingUp code', () => {
    for (const s of ['', 'hello', 'https://pingup.app/u/priya', 'https://evil.com/u/priya', 'pingup://chat/priya', 'pingup://u/pr', 'pingup://u/..admin', 'pingup://u/a%2Fb', 'pingup://u/priya/x', `pingup://u/${'a'.repeat(25)}`]) {
      assert.equal(parseProfileCode(s), null, s);
    }
    assert.equal(isUsername('ok_name'), true);
    assert.equal(isUsername('bad.'), false);
  });
  test('a profile code opened from outside the app goes nowhere special', () => {
    assert.equal(toSafeRoute('pingup://u/priya.iyer'), '/');
  });
});
