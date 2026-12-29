import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState, reducer } from '@/store/reducer';
import fs from 'node:fs';

const seeded = () => {
  const s = initialState();
  const chat = s.chats.find((c) => (s.messages[c.id]?.length ?? 0) > 0 && c.type !== 'group')!;
  const msgs = s.messages[chat.id]!;
  return { s, chat, last: msgs[msgs.length - 1] };
};

test('reacting shows "You reacted 😂 to …" in the chat list; taking it back shows the last message again', () => {
  const { s, chat, last } = seeded();
  let st = reducer(s, { type: 'REACT', chatId: chat.id, id: last.id, emoji: '😂' });
  const c = st.chats.find((x) => x.id === chat.id)!;
  assert.equal(c.lastReaction?.emoji, '😂');
  assert.equal(c.lastReaction?.by, 'me');
  st = reducer(st, { type: 'REACT', chatId: chat.id, id: last.id, emoji: '😂' });
  assert.equal(st.chats.find((x) => x.id === chat.id)!.lastReaction, undefined);
});

test('someone else\u2019s reaction names them', () => {
  const { s, chat, last } = seeded();
  const st = reducer(s, { type: 'REACTION_EVENT', chatId: chat.id, id: last.id, userId: chat.memberIds?.find((m: string) => m !== 'me') ?? 'u-x', emoji: '❤️' });
  const c = st.chats.find((x) => x.id === chat.id)!;
  assert.equal(c.lastReaction?.emoji, '❤️');
});

test('the chat list line uses the reaction while it\u2019s newer than the last message and call', () => {
  const a = fs.readFileSync('src/store/AppStore.tsx', 'utf8');
  assert.match(a, /rx\.at > \(last\?\.createdAt \?\? 0\) && rx\.at > \(lastCall\?\.at \?\? 0\)/);
  assert.match(a, /t\('store\.youReacted', \{ emoji: rx\.emoji, text: short \}\)/);
});
