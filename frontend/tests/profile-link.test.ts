import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { WEB_URL } from '@/lib/webUrl';
import { parseProfileCode, profileCode } from '../src/lib/profileLink';
import { toSafeRoute } from '../src/lib/deepLinks';

describe('profile QR codes', () => {
  test('the code holds only the @username', () => {
    assert.equal(profileCode('@Priya.Iyer'), 'vaanio://u/priya.iyer');
    assert.equal(parseProfileCode(profileCode('priya.iyer')), 'priya.iyer');
    assert.equal(parseProfileCode(' vaanio://u/Priya.Iyer '), 'priya.iyer');
  });
  test('any other QR code is not a Vaanio code', () => {
    for (const s of ['', 'hello', 'https://evil.com/u/priya', 'http://pingup.app/u/priya', `${WEB_URL}/g/priya`, `${WEB_URL}.evil.com/u/priya`, 'vaanio://chat/priya', 'vaanio://u/pr', 'vaanio://u/..admin', 'vaanio://u/bad.', 'vaanio://u/a%2Fb', 'vaanio://u/priya/x', `vaanio://u/${'a'.repeat(25)}`]) {
      assert.equal(parseProfileCode(s), null, s);
    }
    assert.equal(parseProfileCode('vaanio://u/ok_name'), 'ok_name');
  });
  test('links to our website and the older pingup.app text work too', () => {
    for (const s of [`${WEB_URL}/u/Priya.Iyer`, `${WEB_URL}/u/priya.iyer/?utm=x`, 'https://pingup.app/u/priya.iyer', 'pingup.app/u/priya.iyer']) assert.equal(parseProfileCode(s), 'priya.iyer', s);
  });
  test('a profile link opened from outside the app shows that person, with the real username rule', () => {
    for (const s of ['vaanio://u/priya.iyer', `${WEB_URL}/u/Priya.Iyer`, `${WEB_URL}/u/priya.iyer/?utm=x`, 'https://pingup.app/u/priya.iyer']) assert.equal(toSafeRoute(s), '/u/priya.iyer', s);
    for (const s of ['vaanio://u/pr', 'vaanio://u/..admin', 'vaanio://u/bad.', 'vaanio://u/a%2Fb', 'vaanio://u/priya/x', `vaanio://u/${'a'.repeat(25)}`, 'https://evil.com/u/priya', 'vaanio://u']) assert.equal(toSafeRoute(s), '/', s);
  });
});
