import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mentionsUser, nameMentions, setMentionNamer } from '@/lib/textFormat';
import { systemLineText } from '@/lib/messageExtras';
import { savedNumberOf } from '@/lib/contactSync';

test('mentionsUser finds @username as a word, not in e-mails or code', () => {
  assert.equal(mentionsUser('hi @raj.k see this', 'raj.k'), true);
  assert.equal(mentionsUser('@RAJ_1, ok?', 'raj_1'), true);
  assert.equal(mentionsUser('mail a@raj.com', 'raj'), false);
  assert.equal(mentionsUser('@rajesh', 'raj'), false);
  assert.equal(mentionsUser('`@raj`', 'raj'), false);
  assert.equal(mentionsUser('hello', undefined), false);
});

test('system lines name the actor and use saved names', () => {
  const saved = [{ name: '❣️ Mummy ❣️', profileName: 'Brajmohan Singh' }];
  assert.equal(systemLineText('added Brajmohan Singh', 'You', saved), 'You added ❣️ Mummy ❣️');
  assert.equal(systemLineText('left', undefined, saved), 'left');
});

test('savedNumberOf reads my phonebook match only', () => {
  const book = { onPingUp: [{ user: { id: 'u1', name: 'A', username: 'a', avatarUrl: null }, contactName: 'A', number: '+911234567890' }], invite: [], checked: 1 } as never;
  assert.equal(savedNumberOf(book, 'u1'), '+911234567890');
  assert.equal(savedNumberOf(book, 'u2'), undefined);
  assert.equal(savedNumberOf(null, 'u1'), undefined);
});


test('previews show @name for known usernames, never inside e-mails', () => {
  setMentionNamer((u) => (u.toLowerCase() === 'mum378' ? 'Mummy' : undefined));
  assert.equal(nameMentions('@mum378 hi'), '@Mummy hi');
  assert.equal(nameMentions('hey @MUM378, ok'), 'hey @Mummy, ok');
  assert.equal(nameMentions('mail a@mum378.com'), 'mail a@mum378.com');
  assert.equal(nameMentions('@stranger hi'), '@stranger hi');
  setMentionNamer(null);
});
