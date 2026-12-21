import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanUsername, contactNameProblem, defaultTarget, PHONE_ONLY, savedToast, saveTargets, syncToText } from '../src/lib/saveAccounts';

describe('New contact › Save to', () => {
  test('offers Google, Samsung and SIM accounts in order, with "This phone only" last', () => {
    const t = saveTargets([
      { type: 'com.whatsapp', name: 'WhatsApp' },
      { type: 'vnd.sec.contact.sim', name: 'SIM1' },
      { type: 'com.osp.app.signin', name: 'me@samsung' },
      { type: 'com.google', name: 'me@gmail.com' },
      { type: 'com.google', name: 'me@gmail.com' },
      { type: 'org.telegram.messenger', name: 'Telegram' },
    ]);
    assert.deepEqual(t.map((x) => x.label), ['Google', 'Samsung account', 'SIM card', 'This phone only']);
    assert.equal(t[0].detail, 'me@gmail.com');
    assert.equal(t[2].detail, undefined);
    assert.equal(defaultTarget(t).label, 'Google');
  });
  test('no sync accounts: saves to this phone', () => {
    const t = saveTargets([]);
    assert.deepEqual(t, [PHONE_ONLY]);
    assert.equal(defaultTarget(t).account, null);
  });
  test('lists what the phone\'s Contacts app offers, with Android\'s names, and preselects its default', () => {
    const t = saveTargets([
      { type: 'com.xiaomi', name: 'mi@x', kind: 'cloud', label: 'Xiaomi account' },
      { type: 'com.google', name: 'me@gmail.com', kind: 'cloud', label: 'Google' },
      { type: 'com.example.contacts', name: 'me@example', kind: 'cloud' },
      { type: 'com.android.sim', name: 'SIM1', kind: 'sim', label: 'SIM 1' },
      { type: 'com.whatsapp', name: 'WhatsApp', kind: 'cloud' },
    ]);
    assert.deepEqual(t.map((x) => x.label), ['Google', 'Xiaomi account', 'Example', 'SIM 1', 'This phone only']);
    assert.equal(defaultTarget(t, { state: 'cloud', type: 'com.xiaomi', name: 'mi@x' }).label, 'Xiaomi account');
    assert.equal(defaultTarget(t, { state: 'sim', type: 'com.android.sim', name: 'SIM1' }).label, 'SIM 1');
    assert.equal(defaultTarget(t, { state: 'local' }).account, null);
    assert.equal(defaultTarget(t, { state: 'unknown' }).label, 'Google');
    assert.equal(defaultTarget(t, { state: 'cloud', type: 'gone', name: 'x' }).label, 'Google');
  });
  test('name rules', () => {
    assert.equal(contactNameProblem('', '  '), 'Enter a name');
    assert.equal(contactNameProblem('Priya', ''), '');
    assert.equal(contactNameProblem('', 'Iyer'), '');
    assert.equal(contactNameProblem('a'.repeat(61), ''), 'Name is too long');
    assert.notEqual(contactNameProblem('Pri\u0000ya', ''), '');
  });
});

describe('New contact › Sync to row, toast and username', () => {
  const [google, sim, phone] = saveTargets([
    { type: 'com.google', name: 'me@gmail.com', kind: 'cloud', label: 'Google' },
    { type: 'com.android.sim', name: 'SIM1', kind: 'sim', label: 'SIM 1' },
  ]);
  test('the row shows the real account email; SIM and phone show their names', () => {
    assert.equal(syncToText(google), 'me@gmail.com');
    assert.equal(syncToText(sim), 'SIM 1');
    assert.equal(syncToText(phone), PHONE_ONLY.label);
  });
  test('toast names where the contact went', () => {
    assert.equal(savedToast(google), 'Contact saved to me@gmail.com');
    assert.equal(savedToast(sim), 'Contact saved to SIM card');
    assert.equal(savedToast(PHONE_ONLY), 'Contact saved to this phone');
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
