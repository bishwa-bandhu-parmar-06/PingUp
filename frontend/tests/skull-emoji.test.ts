/// <reference types="node" />
/** 💀 is offered wherever the app offers emojis. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CALL_REACTIONS } from '@/lib/callReactions';
import { ALL_REACTIONS, EMOJI, EMOJI_GROUPS } from '@/lib/emoji';

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the skull is in the keyboard panel, reactions, calls, statuses, stickers and list names', () => {
  assert.ok(EMOJI_GROUPS.find((g) => g.key === 'smileys')!.list.includes('💀'));
  for (const list of [EMOJI, ALL_REACTIONS, CALL_REACTIONS] as readonly (readonly string[])[]) assert.equal(list.filter((e) => e === '💀').length, 1);
  assert.match(src('src/app/status/[id].tsx'), /STATUS_REACTIONS = \[[^\]]*'💀'/);
  assert.match(src('src/components/editor/Stickers.tsx'), /REACTION_CHOICES = \[[^\]]*'💀'/);
  assert.match(src('src/app/new-list.tsx'), /EMOJIS = \[[^\]]*'💀'/);
});

test('the server accepts the same call reactions', () => {
  const server = /CALL_REACTIONS = \[([^\]]*)\]/.exec(src('../backend/src/validators/calls.ts'))![1];
  assert.deepEqual([...server.matchAll(/'([^']+)'/g)].map((m) => m[1]), [...CALL_REACTIONS]);
});
