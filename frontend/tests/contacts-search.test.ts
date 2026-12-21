/// <reference types="node" />
/** WhatsApp-style contacts: matching (multi-number, duplicates), the cached store, saved names, local search. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { clearLivePeople, getPerson, savedNameOf } from '../src/data/people';
import type { Message } from '../src/data/types';
import { fold, makeQuery, searchBook, searchMessages, snippet } from '../src/lib/contactSearch';
import { INVITE_MESSAGE, inviteText, matchContacts, type MatchedUser } from '../src/lib/contactSync';
import { createContactsStore, CONTACTS_STALE_MS, type ContactsCache } from '../src/lib/contactsStore';

const sha = async (s: string) => createHash('sha256').update(s).digest('hex');
const user = async (id: string, e164: string, name = `User ${id}`): Promise<MatchedUser> =>
  ({ id, name, username: `u${id}`, avatarUrl: null, about: null, mobileHash: await sha(e164) });
const server = (registered: MatchedUser[]) => async (hashes: string[]) => registered.filter((u) => hashes.includes(u.mobileHash));

describe('contact matching', () => {
  test('9876543210, +91 98765 43210 and 09876543210 are one number', async () => {
    const rahul = await user('r', '+919876543210');
    const sent: string[] = [];
    const r = await matchContacts(
      [{ name: 'Rahul', numbers: ['9876543210', '+91 98765 43210', '09876543210'] }],
      { hash: sha, request: async (h) => { sent.push(...h); return server([rahul])(h); } },
    );
    assert.equal(sent.length, 1, 'one hash for the three spellings');
    assert.deepEqual(r.onPingUp.map((x) => [x.contactName, x.user.id]), [['Rahul', 'r']]);
    assert.deepEqual(r.invite, []);
  });

  test('a contact with two numbers on PingUp (two accounts) lists both; the same account saved twice is listed once', async () => {
    const work = await user('w', '+919811111111');
    const home = await user('h', '+919822222222');
    const r = await matchContacts(
      [
        { name: 'Arjun', numbers: ['+91 98111 11111', '+91 98222 22222', '+91 98333 33333'] },
        { name: 'Arjun Office', numbers: ['09811111111'] },
      ],
      { hash: sha, request: server([work, home]) },
    );
    assert.deepEqual(new Set(r.onPingUp.map((x) => x.user.id)), new Set(['w', 'h']));
    assert.ok(r.onPingUp.every((x) => x.contactName === 'Arjun'), 'first saved name wins');
    assert.deepEqual(r.invite, [], 'a contact with any number on PingUp is not an invite');
  });

  test('invites: one row per number (duplicate contacts collapse), blank names fall back to the number, my own number is skipped', async () => {
    const r = await matchContacts(
      [
        { name: 'Mom', numbers: ['+91 98333 33333'] },
        { name: 'Mummy', numbers: ['098333 33333'] },
        { name: '  ', numbers: ['+91 98444 44444'] },
        { name: 'Me', numbers: ['+91 98555 55555'] },
      ],
      { hash: sha, request: server([]), exclude: ['+919855555555'] },
    );
    assert.deepEqual(r.invite, [
      { contactName: '+919844444444', number: '+919844444444' },
      { contactName: 'Mom', number: '+919833333333' },
    ]);
  });

  test('invite text: greets by first name, includes the link', () => {
    const t = inviteText('Priya Sharma', 'https://example.test/get');
    assert.ok(t.startsWith('Hi Priya! '));
    assert.ok(t.includes(INVITE_MESSAGE) && t.endsWith('https://example.test/get'));
    assert.ok(!inviteText('+919844444444', 'x').startsWith('Hi'), 'no "Hi +91…"');
  });
});

describe('contacts store (cache + saved names)', () => {
  const memCache = (): ContactsCache & { rows: { data: string; syncedAt: number }[] } => {
    const rows: { data: string; syncedAt: number }[] = [];
    return { rows, save: async (data, syncedAt) => { rows.splice(0, rows.length, { data, syncedAt }); }, load: async () => rows[0] ?? null };
  };

  test('refresh → saved names everywhere + cached; a fresh store opens from the cache offline', async () => {
    clearLivePeople();
    const priya = await user('11111111-1111-1111-1111-111111111111', '+919811111111', 'Priya S.');
    const cache = memCache();
    const a = createContactsStore();
    const book = await a.refresh({ readBook: async () => [{ name: 'Priya College', numbers: ['98111 11111'] }], hash: sha, request: server([priya]), cache, now: () => 1000 });
    assert.equal(book.onPingUp.length, 1);
    assert.equal(getPerson(priya.id).name, 'Priya College', 'shown as saved in my phonebook');
    assert.equal(getPerson(priya.id).profileName, 'Priya S.');
    assert.equal(cache.rows[0].syncedAt, 1000);

    a.reset();
    assert.equal(savedNameOf(priya.id), undefined, 'logout forgets names');
    const b = createContactsStore();
    assert.equal(await b.loadCache(cache), true);
    assert.equal(b.get().book?.onPingUp[0].contactName, 'Priya College');
    assert.equal(savedNameOf(priya.id), 'Priya College');
    assert.equal(b.isStale(1000 + CONTACTS_STALE_MS - 1), false);
    assert.equal(b.isStale(1000 + CONTACTS_STALE_MS + 1), true);
    b.reset();
  });

  test('concurrent refreshes share one sync; a corrupt cache is ignored', async () => {
    const s = createContactsStore();
    let reads = 0;
    const deps = { readBook: async () => { reads++; return []; }, hash: sha, request: server([]) };
    await Promise.all([s.refresh(deps), s.refresh(deps)]);
    assert.equal(reads, 1);
    assert.equal(s.get().syncing, false);
    assert.equal(await createContactsStore().loadCache({ save: async () => {}, load: async () => ({ data: '{"oops":1}', syncedAt: 1 }) }), false);
    s.reset();
  });
});

describe('local search', () => {
  const book = {
    onPingUp: [
      { user: { id: 'a', name: 'Aarav Sharma', username: 'aarav.s', avatarUrl: null, about: null, mobileHash: '' }, contactName: 'Aarav Gym', number: '+919811111111' },
      { user: { id: 'b', name: 'Bela', username: 'belaa', avatarUrl: null, about: null, mobileHash: '' }, contactName: 'Bélà Office', number: '+919822222222' },
    ],
    invite: [{ contactName: 'Chetan', number: '+919833333333' }],
  };
  const ids = (raw: string) => {
    const r = searchBook(book, raw);
    return [...r.onPingUp.map((x) => x.user.id), ...r.invite.map((x) => x.contactName)];
  };

  test('empty query returns everything; case- and accent-insensitive names', () => {
    assert.deepEqual(ids('  '), ['a', 'b', 'Chetan']);
    assert.deepEqual(ids('GYM'), ['a']);
    assert.deepEqual(ids('bela'), ['b'], 'accents ignored');
    assert.deepEqual(ids('sharma'), ['a'], 'PingUp display name');
  });

  test('@username, phone number in any format, no false number hits on letters', () => {
    assert.deepEqual(ids('@bel'), ['b']);
    assert.deepEqual(ids('98111'), ['a']);
    assert.deepEqual(ids('+91 98222-22222'), ['b']);
    assert.deepEqual(ids('098333'), ['Chetan']);
    assert.equal(makeQuery('a1b')?.digits, undefined);
    assert.deepEqual(ids('zzz'), []);
  });

  test('messages: newest first, deleted/system skipped; snippet centres the hit', () => {
    const m = (id: string, text: string, at: number, extra: Partial<Message> = {}): Message =>
      ({ id, chatId: 'c', senderId: 'me', kind: 'text', text, createdAt: at, ...extra }) as Message;
    const all = { c: [m('1', 'Cake for Saturday', 1), m('2', 'the CAKE is ready', 2), m('3', 'cake', 3, { deleted: true }), m('4', 'cake joined', 4, { kind: 'system' })] };
    assert.deepEqual(searchMessages(all, 'cake').map((x) => x.id), ['2', '1']);
    assert.deepEqual(searchMessages(all, ''), []);
    const s = snippet('We should really order the birthday cake from that bakery near the station tomorrow morning', 'cake', 40);
    assert.ok(s.includes('cake') && s.startsWith('…') && s.length <= 42, s);
    assert.equal(fold('  Ré  NA '), 're na');
  });
});
