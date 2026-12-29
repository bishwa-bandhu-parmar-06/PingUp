import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { animatedEmoji, clearEmojiCache, EMOJI_CODE, emojiDeps } from '../src/services/emoji.service.js';

const realFetch = emojiDeps.fetch;
afterEach(() => { emojiDeps.fetch = realFetch; clearEmojiCache(); });

const reply = (status: number, body: string, type = 'application/json') =>
  new Response(body, { status, headers: { 'content-type': type } });

test('animated emoji: fetched once from Google\u2019s Noto path, then served from memory', async () => {
  const asked: string[] = [];
  emojiDeps.fetch = (async (u: string | URL | Request) => { asked.push(String(u)); return reply(200, '{"v":"5.7"}'); }) as typeof fetch;
  assert.equal((await animatedEmoji('1f602')).toString(), '{"v":"5.7"}');
  await animatedEmoji('1f602');
  assert.deepEqual(asked, ['https://fonts.gstatic.com/s/e/notoemoji/latest/1f602/lottie.json']);
});

test('animated emoji: only emoji codes are accepted, so it can\u2019t fetch anything else', async () => {
  emojiDeps.fetch = (async () => { throw new Error('should not fetch'); }) as typeof fetch;
  for (const bad of ['../x', '1F602', 'abc/def', '1f602_', 'https:', '']) {
    await assert.rejects(animatedEmoji(bad), (e: { status?: number }) => e.status === 400);
  }
  assert.ok(EMOJI_CODE.test('1f642_200d_2195_fe0f'));
});

test('animated emoji: no animation is a remembered 404; a wrong file type or broken file is refused', async () => {
  let calls = 0;
  emojiDeps.fetch = (async () => { calls++; return reply(404, ''); }) as typeof fetch;
  await assert.rejects(animatedEmoji('1f1ee_1f1f3'), (e: { status?: number }) => e.status === 404);
  await assert.rejects(animatedEmoji('1f1ee_1f1f3'), (e: { status?: number }) => e.status === 404);
  assert.equal(calls, 1);
  emojiDeps.fetch = (async () => reply(200, '<html>', 'text/html')) as typeof fetch;
  await assert.rejects(animatedEmoji('1f600'), (e: { status?: number }) => e.status === 503);
  emojiDeps.fetch = (async () => reply(200, '{broken')) as typeof fetch;
  await assert.rejects(animatedEmoji('1f601'), (e: { status?: number }) => e.status === 503);
});
