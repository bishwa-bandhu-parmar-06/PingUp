import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

const HOUR = 3_600_000;

describe('chat mute with a duration (8 hours / 1 week / Always)', async () => {
  const { MUTE_CHOICES, expireMutes, isMutedNow, muteSecondsLeft, muteUntilFor, mutedLabel, nextMuteEnd, parseMutedUntil } = await import('../src/lib/muteUntil');
  const { addOp, chatOverlay } = await import('../src/store/pendingOps');
  const { initialState, reducer, chatFlagsSnapshot } = await import('../src/store/reducer');
  const now = Date.UTC(2026, 11, 22, 10, 0, 0);

  test('choices → end time; the server’s far-future date reads as Always', () => {
    assert.deepEqual(MUTE_CHOICES.map((c) => c.label), ['8 hours', '1 week', 'Always']);
    assert.equal(muteUntilFor(MUTE_CHOICES[0], now), now + 8 * HOUR);
    assert.equal(muteUntilFor(MUTE_CHOICES[1], now), now + 7 * 24 * HOUR);
    assert.equal(muteUntilFor(MUTE_CHOICES[2], now), null);
    assert.equal(parseMutedUntil('9999-12-31T00:00:00.000Z', true), null);
    assert.equal(parseMutedUntil(new Date(now + HOUR).toISOString(), true), now + HOUR);
    assert.equal(parseMutedUntil(null, true), null, 'muted with no end (older server) = Always');
    assert.equal(parseMutedUntil(new Date(now).toISOString(), false), undefined);
  });

  test('a timed mute runs out on this phone; Always never does', () => {
    const chats = [
      { id: 'a', muted: true, mutedUntil: now - 1 },
      { id: 'b', muted: true, mutedUntil: now + HOUR },
      { id: 'c', muted: true, mutedUntil: null },
      { id: 'd', muted: false },
    ];
    assert.equal(isMutedNow(chats[0], now), false);
    assert.equal(isMutedNow(chats[1], now), true);
    assert.equal(isMutedNow(chats[2], now), true);
    const out = expireMutes(chats, now);
    assert.deepEqual(out.map((c) => !!c.muted), [false, true, true, false]);
    assert.equal(expireMutes(out, now), out, 'nothing to change → same array');
    assert.equal(nextMuteEnd(out, now), now + HOUR);
    assert.equal(mutedLabel(chats[2], now), 'Muted');
    assert.match(mutedLabel(chats[1], now) ?? '', /^Muted until /);
    assert.equal(mutedLabel(chats[0], now), null);
  });

  test('seconds sent to the server: the time left, capped at a week; Always sends none', () => {
    assert.equal(muteSecondsLeft(now + 8 * HOUR, now), 28_800);
    assert.equal(muteSecondsLeft(now + 8 * HOUR, now + 2 * HOUR), 21_600, 'queued offline for 2 hours');
    assert.equal(muteSecondsLeft(now + 30 * 24 * HOUR, now), 604_800);
    assert.equal(muteSecondsLeft(null, now), undefined);
  });

  test('reducer: mute until / Always / unmute / expire; Undo snapshot keeps the end time', () => {
    let s = initialState();
    const id = s.chats[0].id;
    s = reducer(s, { type: 'MUTE_CHATS', ids: [id], muted: true, until: now + HOUR });
    assert.equal(s.chats[0].muted, true);
    assert.equal(s.chats[0].mutedUntil, now + HOUR);
    assert.equal(chatFlagsSnapshot(s, [id])[0].mutedUntil, now + HOUR);
    s = reducer(s, { type: 'EXPIRE_MUTES', now: now + 2 * HOUR });
    assert.equal(s.chats[0].muted, false);
    assert.equal(s.chats[0].mutedUntil, undefined);
    s = reducer(s, { type: 'MUTE_CHATS', ids: [id], muted: true });
    assert.equal(s.chats[0].mutedUntil, null, 'no end = Always');
    const same = reducer(s, { type: 'EXPIRE_MUTES', now: now + 1000 * HOUR });
    assert.equal(same, s, 'Always never expires');
    s = reducer(s, { type: 'MUTE_CHATS', ids: [id], muted: false });
    assert.equal(s.chats[0].muted, false);
  });

  test('offline queue: the latest mute choice wins and a reload is overlaid with its end time', () => {
    let q = addOp([], { kind: 'chat', ids: ['c1'], action: 'mute', muteSeconds: 28_800, until: now + 8 * HOUR });
    q = addOp(q, { kind: 'chat', ids: ['c1'], action: 'mute', until: null });
    assert.deepEqual(q, [{ kind: 'chat', ids: ['c1'], action: 'mute', until: null }]);
    q = addOp(q, { kind: 'chat', ids: ['c2'], action: 'mute', muteSeconds: 604_800, until: now + 7 * 24 * HOUR });
    q = addOp(q, { kind: 'chat', ids: ['c1'], action: 'unmute' });
    assert.deepEqual(chatOverlay(q), [
      { type: 'MUTE_CHATS', ids: ['c2'], muted: true, until: now + 7 * 24 * HOUR },
      { type: 'MUTE_CHATS', ids: ['c1'], muted: false },
    ]);
    // an op saved by an older build (no `until`) is still a mute: Always
    assert.deepEqual(chatOverlay([{ kind: 'chat', ids: ['c3'], action: 'mute' }]), [{ type: 'MUTE_CHATS', ids: ['c3'], muted: true, until: null }]);
  });
});

describe('polls: create and vote', async () => {
  const { applyMyVote, buildPoll, myVotes, nextVote } = await import('../src/lib/polls');
  const { parsePayload } = await import('../src/lib/e2ee/protocol');
  let n = 0;
  const newId = () => `o${n++}`;

  test('build: trims, drops empty rows, needs a question and 2 different options', () => {
    assert.deepEqual(buildPoll('  ', ['a', 'b'], false, newId), { error: 'question' });
    assert.deepEqual(buildPoll('Lunch?', ['Pizza', '  ', ''], false, newId), { error: 'options' });
    assert.deepEqual(buildPoll('Lunch?', ['Pizza', 'pizza '], false, newId), { error: 'duplicate' });
    const r = buildPoll(' Lunch? ', ['Pizza', '', ' Sushi ', ''], true, newId);
    assert.ok('poll' in r);
    assert.equal(r.poll.question, 'Lunch?');
    assert.deepEqual(r.poll.options.map((o) => o.text), ['Pizza', 'Sushi']);
    assert.equal(r.poll.multi, true);
    const many = buildPoll('Q', Array.from({ length: 20 }, (_, i) => `opt ${i}`), false, newId);
    assert.ok('poll' in many && many.poll.options.length === 12);
  });

  test('the encrypted payload for a new poll passes the protocol check (multi included)', () => {
    const r = buildPoll('Lunch?', ['Pizza', 'Sushi'], true, newId);
    assert.ok('poll' in r);
    const payload = { t: 'msg', chatId: 'c1', id: 'm1', kind: 'poll', at: 1, poll: { question: r.poll.question, options: r.poll.options.map((o) => ({ id: o.id, text: o.text })), multi: true } };
    assert.ok(parsePayload(JSON.stringify(payload)));
    assert.equal(parsePayload(JSON.stringify({ ...payload, poll: { ...payload.poll, options: payload.poll.options.slice(0, 1) } })), null, 'one option is refused');
  });

  test('one answer: switch / take back; several: toggle each', () => {
    const r = buildPoll('Q', ['A', 'B', 'C'], false, newId);
    assert.ok('poll' in r);
    const [a, b] = r.poll.options.map((o) => o.id);
    let single = applyMyVote(r.poll, a);
    assert.deepEqual(myVotes(single), [a]);
    single = applyMyVote(single, b);
    assert.deepEqual(myVotes(single), [b]);
    assert.deepEqual(single.options.map((o) => o.votes), [0, 1, 0]);
    assert.deepEqual(nextVote(single, b), [], 'tap again = take it back');

    let multi = applyMyVote({ ...r.poll, multi: true }, a);
    multi = applyMyVote(multi, b);
    assert.deepEqual(myVotes(multi).sort(), [a, b].sort());
    assert.deepEqual(multi.options.map((o) => o.votes), [1, 1, 0]);
    multi = applyMyVote(multi, a);
    assert.deepEqual(myVotes(multi), [b]);
  });
});
