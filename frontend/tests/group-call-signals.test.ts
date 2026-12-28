import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { eventPeople } from '@/services/api/mappers';
import { getPerson, personByUsername, registerPeople } from '@/data/people';

test('a group call signal (bare `from` id) carries no people, so it reaches the call', () => {
  assert.deepEqual(eventPeople({ roomId: 'r', from: '0b7c4c1e-1111-4222-8333-444455556666', kind: 'offer' }), []);
  const caller = { id: 'u1', name: 'Asha', username: 'asha' };
  const other = { id: 'u2', name: 'Ravi', username: 'ravi' };
  assert.deepEqual(eventPeople({ from: caller, participants: [other, 'u3', null] }).map((p) => p.id), ['u1', 'u2']);
});

test('registerPeople skips records without an id instead of throwing', () => {
  assert.doesNotThrow(() => registerPeople([{ id: undefined as unknown as string }, { id: 'gs-1', name: 'Meena', username: 'meena_g' }]));
  assert.equal(getPerson('gs-1').name, 'Meena');
  assert.equal(personByUsername('MEENA_G')?.id, 'gs-1');
});

test('the socket handler registers only whole people', () => {
  const src = readFileSync('src/store/live.ts', 'utf8');
  assert.match(src, /const people = eventPeople\(p\);/);
});
