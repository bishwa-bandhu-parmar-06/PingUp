/// <reference types="node" />
/** Select contact: phone normalisation, search matching on both sections, and when a typed number is looked up. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { numberLookupTarget, searchBook } from '../src/lib/contactSearch';
import type { MatchedUser, SyncResult } from '../src/lib/contactSync';
import { normalizeE164, prettyE164 } from '../src/lib/phone';

const user = (id: string, name: string, username: string, about: string | null = null): MatchedUser =>
  ({ id, name, username, avatarUrl: null, about, mobileHash: id.padEnd(64, '0') });

const book: Pick<SyncResult, 'onPingUp' | 'invite'> = {
  onPingUp: [
    { user: user('a', 'Aamya S', 'aamya'), contactName: 'Aamya', number: '+919812345678' },
    { user: user('m', 'Sunita Devi', 'sunita.d', 'At the movies'), contactName: '❤️ Mummy ❤️', number: '+919876500001' },
    { user: user('r', 'Rahul Verma', 'rv_99'), contactName: '', number: '+917000000002' },
  ],
  invite: [
    { contactName: 'Swati Gas Agency', number: '+916132243000' },
    { contactName: 'Umesh Ji', number: '+917654057269' },
  ],
};

describe('normalizeE164 (same spellings the backend accepts)', () => {
  test('9876543210 · 09876543210 · +91 98765 43210 · 0091… · 91… → +919876543210', () => {
    for (const v of ['9876543210', '09876543210', '+91 98765 43210', '+91-98765-43210', '(+91) 98765 43210', '0091 98765 43210', '919876543210'])
      assert.equal(normalizeE164(v), '+919876543210', v);
  });
  test('partial or junk numbers are not numbers', () => {
    for (const v of ['', '123', '98765', '+91 123', '1234567890', 'rahul']) assert.equal(normalizeE164(v), undefined, v);
  });
  test('prettyE164 formats Indian mobiles as +91 98765 43210', () => {
    assert.equal(prettyE164('+919876543210'), '+91 98765 43210');
    assert.equal(prettyE164('+14155550100'), '+14155550100');
  });
});

describe('search matching (both sections, case-insensitive)', () => {
  const names = (raw: string) => {
    const r = searchBook(book, raw);
    return [...r.onPingUp.map((x) => x.contactName || x.user.name), ...r.invite.map((x) => x.contactName)];
  };
  test('saved name, any case', () => {
    assert.deepEqual(names('mUmMy'), ['❤️ Mummy ❤️']);
    assert.deepEqual(names('agency'), ['Swati Gas Agency']);
  });
  test('PingUp name and @username', () => {
    assert.deepEqual(names('sunita'), ['❤️ Mummy ❤️']);
    assert.deepEqual(names('@rv_'), ['Rahul Verma']);
  });
  test('phone digits in any spelling, in both sections', () => {
    assert.deepEqual(names('98123'), ['Aamya']);
    assert.deepEqual(names('+91 76540 57269'), ['Umesh Ji']);
    assert.deepEqual(names('076540 57269'), ['Umesh Ji']);
  });
  test('empty term → everything', () => {
    assert.equal(names('  ').length, 5);
  });
});

describe('numberLookupTarget: which typed numbers go to the server', () => {
  test('a full number not in my phonebook → its E.164', () => {
    for (const v of ['9876543210', '09876543210', '+91 98765 43210']) assert.equal(numberLookupTarget(v, book), '+919876543210', v);
  });
  test('a number already in my phonebook (either section) → no lookup', () => {
    assert.equal(numberLookupTarget('98123 45678', book), undefined);
    assert.equal(numberLookupTarget('+91 76540 57269', book), undefined);
  });
  test('names, partial numbers, my own number → no lookup', () => {
    assert.equal(numberLookupTarget('rahul', book), undefined);
    assert.equal(numberLookupTarget('98765', book), undefined);
    assert.equal(numberLookupTarget('9876543210', book, { myNumber: '+919876543210' }), undefined);
  });
  test('works before the first contact sync', () => {
    assert.equal(numberLookupTarget('9876543210', null), '+919876543210');
  });
});

describe('Contact settings › PingUp contacts switch', () => {
  test('off: synced list and cache are dropped, refresh refuses; on again: syncs normally', async () => {
    const { createContactsStore } = await import('../src/lib/contactsStore');
    const s = createContactsStore();
    let cleared = 0;
    let saved: string | null = null;
    const cache = { save: async (d: string) => { saved = d; }, load: async () => (saved ? { data: saved, syncedAt: 1 } : null), clear: async () => { cleared++; saved = null; } };
    const deps = { readBook: async () => [{ name: 'Aamya', numbers: ['9812345678'] }], hash: async (e: string) => e, request: async () => [], cache };
    await s.refresh(deps);
    assert.ok(s.get().book);
    await s.setEnabled(false, cache);
    assert.equal(s.get().enabled, false);
    assert.equal(s.get().book, null);
    assert.equal(cleared, 1);
    await assert.rejects(s.refresh(deps));
    assert.equal(await s.loadCache(cache), false);
    await s.setEnabled(true, cache);
    assert.equal((await s.refresh(deps)).invite.length, 1);
    assert.equal(s.get().enabled, true);
  });
});
