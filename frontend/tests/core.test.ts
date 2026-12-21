/// <reference types="node" />
/**
 * Core state-logic regression tests (pure TS — no React Native needed).
 * Run with:  npm test
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { Message } from '@/data/types';
import { isOAuthRedirect, toSafeRoute } from '@/lib/deepLinks';
import {
  BASE_COOLDOWN_MS, FREE_ATTEMPTS, MAX_COOLDOWN_MS, attemptsLeft, initialLockout, isLocked, parseLockout, registerFailure, registerSuccess,
} from '@/lib/pinLockout';
import { createRateLimiter } from '@/lib/rateLimit';
import {
  LIMITS, isValidPin, passwordStrength, safeId, sanitizeMessage, sanitizeText, validateEmail, validatePassword, validateUsername,
} from '@/lib/validation';
import { cancelChatDeliveries, cancelDeliveries, flightKey } from '@/lib/deliveries';
import { mockTransport } from '@/services/transport';
import {
  MAX_PINNED, archivedSummary, canPin, chatFlagsSnapshot, filterChats, initialState, isUnread, pendingMessages, reducer, selectionState, sortChats, starredMessages,
  type Action, type AppState,
} from '@/store/reducer';

const msg = (over: Partial<Message> = {}): Message => ({
  id: `t${Math.random().toString(36).slice(2)}`, chatId: 'priya', senderId: 'me', kind: 'text', text: 'hi',
  createdAt: Date.now(), status: 'pending', local: true, ...over,
});
const find = (s: AppState, chatId: string, id: string) => s.messages[chatId].find((m) => m.id === id);

/* ------------------------------------------------------------------ */
describe('offline queue: clock → ✓ → ✓✓ → read', () => {
  it('seed starts offline with a queued message', () => {
    const s = initialState();
    assert.equal(s.online, false);
    assert.ok(pendingMessages(s).length >= 1);
  });

  it('a new message is queued and progresses forward only', () => {
    let s = initialState();
    const m = msg();
    s = reducer(s, { type: 'ADD_MESSAGE', message: m });
    assert.equal(find(s, 'priya', m.id)?.status, 'pending');
    assert.ok(pendingMessages(s).some((x) => x.id === m.id));
    for (const status of ['sent', 'delivered', 'read'] as const) {
      s = reducer(s, { type: 'SET_STATUS', chatId: 'priya', id: m.id, status });
      assert.equal(find(s, 'priya', m.id)?.status, status);
    }
    // a late/duplicate ack must never downgrade the tick
    s = reducer(s, { type: 'SET_STATUS', chatId: 'priya', id: m.id, status: 'sent' });
    assert.equal(find(s, 'priya', m.id)?.status, 'read');
    assert.ok(!pendingMessages(s).some((x) => x.id === m.id));
  });

  it('adding the same message twice is idempotent and bumps the chat to the top', () => {
    let s = initialState();
    const m = msg({ chatId: 'meera' });
    s = reducer(s, { type: 'ADD_MESSAGE', message: m });
    const len = s.messages.meera.length;
    s = reducer(s, { type: 'ADD_MESSAGE', message: m });
    assert.equal(s.messages.meera.length, len);
    const order = sortChats(s.chats).filter((c) => !c.pinned);
    assert.equal(order[0].id, 'meera');
  });

  it('status updates for unknown/deleted messages are ignored', () => {
    const s = initialState();
    assert.equal(reducer(s, { type: 'SET_STATUS', chatId: 'priya', id: 'nope', status: 'read' }), s);
    assert.equal(reducer(s, { type: 'SET_STATUS', chatId: 'no-chat', id: 'nope', status: 'read' }), s);
  });

  it('mock transport reports sent, delivered, read in order and can be cancelled', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const seen: string[] = [];
      mockTransport.send(msg(), (st) => seen.push(st));
      mock.timers.tick(5000);
      assert.deepEqual(seen, ['sent', 'delivered', 'read']);

      const seen2: string[] = [];
      const cancel = mockTransport.send(msg(), (st) => seen2.push(st));
      mock.timers.tick(1000);
      cancel();
      mock.timers.tick(5000);
      assert.deepEqual(seen2, ['sent']);
    } finally {
      mock.timers.reset();
    }
  });
});

/* ------------------------------------------------------------------ */
describe('poll voting', () => {
  const pollMsg = () => {
    const s = initialState();
    const m = s.messages.goa.find((x) => x.kind === 'poll')!;
    return { s, m };
  };
  const votes = (s: AppState, id: string) => Object.fromEntries(find(s, 'goa', id)!.poll!.options.map((o) => [o.id, o.votes]));

  it('vote → change vote → unvote keeps totals consistent', () => {
    let { s, m } = pollMsg();
    const before = votes(s, m.id);
    const [a, b] = m.poll!.options.map((o) => o.id);
    s = reducer(s, { type: 'VOTE', chatId: 'goa', id: m.id, optionId: a });
    assert.equal(votes(s, m.id)[a], before[a] + 1);
    assert.equal(find(s, 'goa', m.id)!.poll!.myVote, a);
    s = reducer(s, { type: 'VOTE', chatId: 'goa', id: m.id, optionId: b });
    assert.equal(votes(s, m.id)[a], before[a]);
    assert.equal(votes(s, m.id)[b], before[b] + 1);
    s = reducer(s, { type: 'VOTE', chatId: 'goa', id: m.id, optionId: b });
    assert.deepEqual(votes(s, m.id), before);
    assert.equal(find(s, 'goa', m.id)!.poll!.myVote, undefined);
  });

  it('ignores votes for options that do not exist', () => {
    const { s, m } = pollMsg();
    const next = reducer(s, { type: 'VOTE', chatId: 'goa', id: m.id, optionId: 'injected' });
    assert.deepEqual(votes(next, m.id), votes(s, m.id));
  });
});

/* ------------------------------------------------------------------ */
describe('messages: reactions, star, edit, delete', () => {
  it('reacting twice with the same emoji removes it; a new emoji replaces mine', () => {
    let s = initialState();
    const m = msg({ status: 'read' });
    s = reducer(s, { type: 'ADD_MESSAGE', message: m });
    s = reducer(s, { type: 'REACT', chatId: 'priya', id: m.id, emoji: '❤️' });
    assert.deepEqual(find(s, 'priya', m.id)!.reactions, [{ emoji: '❤️', count: 1, mine: true }]);
    s = reducer(s, { type: 'REACT', chatId: 'priya', id: m.id, emoji: '😂' });
    assert.deepEqual(find(s, 'priya', m.id)!.reactions, [{ emoji: '😂', count: 1, mine: true }]);
    s = reducer(s, { type: 'REACT', chatId: 'priya', id: m.id, emoji: '😂' });
    assert.deepEqual(find(s, 'priya', m.id)!.reactions, []);
  });

  it('starred selector lists starred messages; delete-for-everyone clears content and star', () => {
    let s = initialState();
    const m = msg();
    s = reducer(s, { type: 'ADD_MESSAGE', message: m });
    s = reducer(s, { type: 'STAR', chatId: 'priya', id: m.id });
    assert.ok(starredMessages(s).some((x) => x.message.id === m.id));
    s = reducer(s, { type: 'DELETE', chatId: 'priya', id: m.id, forEveryone: true });
    const d = find(s, 'priya', m.id)!;
    assert.equal(d.deleted, true);
    assert.equal(d.text, undefined);
    assert.ok(!starredMessages(s).some((x) => x.message.id === m.id));
  });

  it("can't edit or delete-for-everyone someone else's message", () => {
    let s = initialState();
    const theirs = msg({ senderId: 'priya', status: undefined, text: 'original' });
    s = reducer(s, { type: 'ADD_MESSAGE', message: theirs });
    s = reducer(s, { type: 'EDIT', chatId: 'priya', id: theirs.id, text: 'tampered' });
    assert.equal(find(s, 'priya', theirs.id)!.text, 'original');
    s = reducer(s, { type: 'DELETE', chatId: 'priya', id: theirs.id, forEveryone: true });
    assert.equal(find(s, 'priya', theirs.id), undefined, 'falls back to delete-for-me');
  });
});

/* ------------------------------------------------------------------ */
describe('status likes, reactions and mutes', () => {
  it('like toggles on and off', () => {
    let s = initialState();
    s = reducer(s, { type: 'REACT_STATUS', id: 's1', emoji: '❤️' });
    assert.equal(s.statusReactions.s1, '❤️');
    s = reducer(s, { type: 'REACT_STATUS', id: 's1', emoji: null });
    assert.equal(s.statusReactions.s1, undefined);
  });

  it('mute toggles and seeded muted owners are excluded', () => {
    let s = initialState();
    assert.ok(s.mutedStatus.includes('tanvi'));
    s = reducer(s, { type: 'TOGGLE_MUTE_STATUS', personId: 'tanvi' });
    assert.ok(!s.mutedStatus.includes('tanvi'));
    s = reducer(s, { type: 'TOGGLE_MUTE_STATUS', personId: 'rohan' });
    assert.ok(s.mutedStatus.includes('rohan'));
  });

  it('incoming reaction on my status updates viewers, counts and the unseen badge', () => {
    let s = initialState();
    const views = s.myViewCount;
    s = reducer(s, { type: 'INCOMING_STATUS_REACTION', personId: 'meera', emoji: '😍', time: 'Just now' });
    assert.deepEqual(s.myViewers[0], { personId: 'meera', time: 'Just now', reaction: '😍' });
    assert.equal(s.myViewCount, views + 1);
    assert.equal(s.unseenReactions, 1);
    // an existing viewer reacting doesn't double-count the view
    s = reducer(s, { type: 'INCOMING_STATUS_REACTION', personId: 'priya', emoji: '🔥', time: 'Just now' });
    assert.equal(s.myViewCount, views + 1);
    assert.equal(s.myViewers.filter((v) => v.personId === 'priya').length, 1);
    s = reducer(s, { type: 'SEEN_STATUS_REACTIONS' });
    assert.equal(s.unseenReactions, 0);
  });

  it('chat mute and contact block toggle', () => {
    let s = initialState();
    const before = s.chats.find((c) => c.id === 'rohan')!.muted;
    s = reducer(s, { type: 'TOGGLE_MUTE_CHAT', chatId: 'rohan' });
    assert.equal(s.chats.find((c) => c.id === 'rohan')!.muted, !before);
    s = reducer(s, { type: 'TOGGLE_BLOCK', personId: 'rohan' });
    assert.ok(s.blocked.includes('rohan'));
    s = reducer(s, { type: 'TOGGLE_BLOCK', personId: 'rohan' });
    assert.ok(!s.blocked.includes('rohan'));
  });
});

/* ------------------------------------------------------------------ */
describe('PIN lockout', () => {
  it(`allows ${FREE_ATTEMPTS - 1} free failures, then locks with doubling cooldown`, () => {
    const t0 = 1_000_000;
    let s = initialLockout;
    for (let i = 1; i < FREE_ATTEMPTS; i++) {
      s = registerFailure(s, t0);
      assert.equal(isLocked(s, t0), false);
    }
    assert.equal(attemptsLeft(s), 1);
    s = registerFailure(s, t0);
    assert.equal(s.lockedUntil, t0 + BASE_COOLDOWN_MS);
    assert.equal(isLocked(s, t0 + BASE_COOLDOWN_MS - 1), true);
    assert.equal(isLocked(s, t0 + BASE_COOLDOWN_MS), false);
    s = registerFailure(s, t0);
    assert.equal(s.lockedUntil, t0 + BASE_COOLDOWN_MS * 2);
    for (let i = 0; i < 20; i++) s = registerFailure(s, t0);
    assert.equal(s.lockedUntil, t0 + MAX_COOLDOWN_MS);
    assert.deepEqual(registerSuccess(), initialLockout);
  });

  it('garbled or tampered storage fails safe', () => {
    assert.deepEqual(parseLockout(null), initialLockout);
    assert.ok(parseLockout('{not json').lockedUntil > Date.now());
    const neg = parseLockout(JSON.stringify({ failures: -5, lockedUntil: 'soon' }));
    assert.deepEqual(neg, { failures: 0, lockedUntil: 0 });
  });

  it('PIN format', () => {
    assert.ok(isValidPin('1234'));
    for (const bad of ['123', '12345', '12a4', ' 1234', '١٢٣٤']) assert.equal(isValidPin(bad), false, bad);
  });
});

/* ------------------------------------------------------------------ */
describe('input validation & sanitisation', () => {
  it('strips control, bidi-override and zero-width characters', () => {
    assert.equal(sanitizeText('he\u202Ello\u200B wor\u0007ld', 50), 'hello world');
    assert.equal(sanitizeText('  line1\r\nline2  ', 50), 'line1 line2');
    assert.equal(sanitizeMessage('a\n\n\n\n\n\nb'), 'a\n\n\nb');
  });

  it('caps length by code point without splitting emoji', () => {
    const out = sanitizeText('😀'.repeat(10), 3);
    assert.equal(out, '😀😀😀');
    assert.equal(sanitizeMessage('x'.repeat(LIMITS.message.max + 500)).length, LIMITS.message.max);
  });

  it('usernames', () => {
    for (const ok of ['aditya.v', 'rohan_m', 'dev42']) assert.ok(validateUsername(ok).ok, ok);
    for (const bad of ['ab', '.dot', 'end.', 'two..dots', 'has space', 'x'.repeat(25), 'emoji😀']) assert.equal(validateUsername(bad).ok, false, bad);
  });

  it('emails & passwords', () => {
    assert.ok(validateEmail('a@b.co').ok);
    for (const bad of ['', 'no-at', 'a@b', 'a b@c.com', `${'x'.repeat(250)}@b.com`]) assert.equal(validateEmail(bad).ok, false, bad);
    assert.equal(validatePassword('short').ok, false);
    assert.equal(validatePassword('lowercase').ok, false, '8-11 chars of one class is too weak');
    assert.ok(validatePassword('correcthorsebattery').ok, 'long passphrases are fine');
    assert.ok(validatePassword('Chai&Code#42').ok);
    assert.equal(passwordStrength('Chai&Code#42'), 4);
  });

  it('route ids', () => {
    assert.equal(safeId('priya'), 'priya');
    assert.equal(safeId(['group-abc', 'x']), 'group-abc');
    for (const bad of ['../etc', 'a/b', 'x'.repeat(65), '', undefined, '<script>']) assert.equal(safeId(bad as string), undefined);
  });
});

/* ------------------------------------------------------------------ */
describe('anti-abuse: rate limiter', () => {
  it('enforces a minimum gap and a sliding window', () => {
    const rl = createRateLimiter({ max: 3, windowMs: 1000, minGapMs: 100 });
    assert.ok(rl.tryAcquire('c', 0));
    assert.equal(rl.tryAcquire('c', 50), false, 'too soon');
    assert.ok(rl.tryAcquire('c', 150));
    assert.ok(rl.tryAcquire('c', 300));
    assert.equal(rl.tryAcquire('c', 450), false, 'window full');
    assert.ok(rl.tryAcquire('other', 450), 'keys are independent');
    assert.ok(rl.tryAcquire('c', 1001), 'window slid');
  });
});

/* ------------------------------------------------------------------ */
describe('deep-link allow-list', () => {
  const cases: [string, string][] = [
    ['pingup://chat/priya', '/chat/priya'],
    ['pingup:///chat/priya', '/chat/priya'],
    ['https://pingup.app/status/s1?utm=x', '/status/s1'],
    ['exp://192.168.1.5:8081/--/chats', '/chats'],
    ['exp://192.168.1.5:8081', '/'],
    ['/starred', '/starred'],
    // blocked
    ['pingup://call/voice?id=rohan', '/'],
    ['pingup://app-lock', '/'],
    ['pingup://chat/..%2F..%2Fapp-lock', '/'],
    ['pingup://chat/%3Cscript%3E', '/'],
    ['https://evil.example/chat/priya', '/'],
    ['javascript:alert(1)', '/'],
    ['pingup://chat/%E0%A4%A', '/'],
    [`pingup://chat/${'a'.repeat(600)}`, '/'],
  ];
  for (const [input, expected] of cases) {
    it(`${input.slice(0, 50)} → ${expected}`, () => assert.equal(toSafeRoute(input), expected));
  }
  it('recognises the Google Sign-In redirect, and only that', () => {
    assert.ok(isOAuthRedirect('app.pingup.mobile:/oauthredirect?code=4%2F0Ab&state=x'));
    assert.ok(isOAuthRedirect('app.pingup.mobile:/oauthredirect'));
    assert.ok(isOAuthRedirect('app.pingup.mobile:///oauthredirect#x'));
    assert.ok(!isOAuthRedirect('app.pingup.mobile:/oauthredirectx'));
    assert.ok(!isOAuthRedirect('pingup://oauthredirect'));
    assert.ok(!isOAuthRedirect('https://evil.example/app.pingup.mobile:/oauthredirect'));
    assert.equal(toSafeRoute('app.pingup.mobile:/oauthredirect?code=x'), '/', 'never routed as a screen');
  });
});

/* ================================================================== */
/* Chat-list management: multi-select, archive, delete, filters         */
/* ================================================================== */
const chat = (s: AppState, id: string) => s.chats.find((c) => c.id === id);
const ids = (list: { id: string }[]) => list.map((c) => c.id);

describe('multi-select archive / unarchive + undo', () => {
  it('archives several chats at once, unpins them, and Undo restores every flag', () => {
    const s0 = initialState();
    assert.equal(chat(s0, 'goa')?.pinned, true);
    const sel = ['rohan', 'goa'];
    const snapshot = chatFlagsSnapshot(s0, sel);
    let s = reducer(s0, { type: 'ARCHIVE_CHATS', ids: sel, archived: true });
    assert.ok(sel.every((id) => chat(s, id)?.archived));
    assert.equal(chat(s, 'goa')?.pinned, false, 'archiving unpins');
    assert.ok(!ids(filterChats(s.chats)).some((id) => sel.includes(id)), 'gone from the main list');
    assert.ok(sel.every((id) => ids(filterChats(s.chats, { archived: true })).includes(id)), 'listed under Archived');
    assert.deepEqual(archivedSummary(s.chats), { total: 4, unread: 2 }, 'tanvi + goa have unread');

    s = reducer(s, { type: 'RESTORE_CHAT_FLAGS', snapshot }); // Undo
    assert.deepEqual(chatFlagsSnapshot(s, sel), snapshot);
    assert.equal(chat(s, 'goa')?.pinned, true);
    assert.deepEqual(ids(filterChats(s.chats)), ids(filterChats(s0.chats)), 'list order is back too');
  });

  it('unarchive from the Archived screen, with undo', () => {
    const s0 = initialState();
    assert.deepEqual(archivedSummary(s0.chats), { total: 2, unread: 1 });
    const snapshot = chatFlagsSnapshot(s0, ['tanvi', 'arjun']);
    let s = reducer(s0, { type: 'ARCHIVE_CHATS', ids: ['tanvi', 'arjun'], archived: false });
    assert.deepEqual(archivedSummary(s.chats), { total: 0, unread: 0 }, 'Archived row disappears');
    assert.ok(ids(filterChats(s.chats)).includes('tanvi'));
    s = reducer(s, { type: 'RESTORE_CHAT_FLAGS', snapshot });
    assert.deepEqual(archivedSummary(s.chats), { total: 2, unread: 1 });
  });

  it('"Keep chats archived" decides whether a new message unarchives', () => {
    let s = initialState();
    assert.equal(s.keepArchived, true);
    s = reducer(s, { type: 'ADD_MESSAGE', message: msg({ chatId: 'tanvi' }) });
    assert.equal(chat(s, 'tanvi')?.archived, true);
    s = reducer(s, { type: 'SET_KEEP_ARCHIVED', value: false });
    s = reducer(s, { type: 'ADD_MESSAGE', message: msg({ chatId: 'tanvi' }) });
    assert.equal(chat(s, 'tanvi')?.archived, false);
  });

  it('unknown ids are a no-op (same state object)', () => {
    const s = initialState();
    for (const a of [
      { type: 'ARCHIVE_CHATS', ids: ['ghost'], archived: true },
      { type: 'MUTE_CHATS', ids: ['ghost'], muted: true },
      { type: 'DELETE_CHATS', ids: ['ghost'] },
    ] satisfies Action[]) assert.equal(reducer(s, a), s);
  });
});

describe('pin / mute / read-unread from selection', () => {
  it(`pins at most ${MAX_PINNED} chats; unpin and re-pin work; archived chats can't be pinned`, () => {
    let s = initialState();
    assert.equal(s.chats.filter((c) => c.pinned).length, 2);
    assert.equal(canPin(s.chats, ['rohan', 'ananya']), false);
    assert.equal(reducer(s, { type: 'PIN_CHATS', ids: ['rohan', 'ananya'], pinned: true }), s, 'over the limit → no-op');
    s = reducer(s, { type: 'PIN_CHATS', ids: ['rohan'], pinned: true });
    assert.equal(chat(s, 'rohan')?.pinned, true);
    assert.equal(canPin(s.chats, ['priya']), true, 're-pinning an already pinned chat is fine');
    assert.equal(selectionState(s.chats, ['rohan', 'priya']).allPinned, true, 'bar shows Unpin');
    s = reducer(s, { type: 'PIN_CHATS', ids: ['rohan', 'priya'], pinned: false });
    assert.deepEqual(ids(s.chats.filter((c) => c.pinned)), ['goa']);
    s = reducer(s, { type: 'PIN_CHATS', ids: ['tanvi'], pinned: true });
    assert.equal(chat(s, 'tanvi')?.pinned, undefined);
  });

  it('mute / unmute a mixed selection', () => {
    let s = initialState();
    assert.equal(selectionState(s.chats, ['mom', 'rohan']).allMuted, false, 'mixed → bar shows Mute');
    s = reducer(s, { type: 'MUTE_CHATS', ids: ['mom', 'rohan'], muted: true });
    assert.equal(selectionState(s.chats, ['mom', 'rohan']).allMuted, true, 'now shows Unmute');
    s = reducer(s, { type: 'MUTE_CHATS', ids: ['mom', 'rohan'], muted: false });
    assert.ok(!chat(s, 'mom')?.muted && !chat(s, 'rohan')?.muted);
  });

  it('mark as unread shows a dot without inventing a count; mark as read / opening clears it', () => {
    let s = initialState();
    assert.equal(selectionState(s.chats, ['rohan']).anyUnread, false, 'menu offers "Mark as unread"');
    s = reducer(s, { type: 'MARK_CHATS', ids: ['rohan', 'mom'], read: false });
    assert.equal(chat(s, 'rohan')?.markedUnread, true);
    assert.equal(chat(s, 'rohan')?.unread, 0);
    assert.equal(chat(s, 'mom')?.unread, 2, 'real unread count untouched');
    assert.ok(isUnread(chat(s, 'rohan')!));
    assert.ok(ids(filterChats(s.chats, { filter: 'unread' })).includes('rohan'));
    assert.equal(selectionState(s.chats, ['rohan']).anyUnread, true, 'menu now offers "Mark as read"');
    s = reducer(s, { type: 'MARK_CHATS', ids: ['rohan', 'mom'], read: true });
    assert.ok(!isUnread(chat(s, 'rohan')!) && !isUnread(chat(s, 'mom')!));
    s = reducer(s, { type: 'MARK_CHATS', ids: ['rohan'], read: false });
    s = reducer(s, { type: 'MARK_READ', chatId: 'rohan' }); // opening the chat
    assert.equal(isUnread(chat(s, 'rohan')!), false);
  });

  it('sending a message clears "marked as unread"', () => {
    let s = reducer(initialState(), { type: 'MARK_CHATS', ids: ['rohan'], read: false });
    s = reducer(s, { type: 'ADD_MESSAGE', message: msg({ chatId: 'rohan' }) });
    assert.equal(chat(s, 'rohan')?.markedUnread, false);
  });

  it('favorites toggle', () => {
    let s = reducer(initialState(), { type: 'FAVORITE_CHATS', ids: ['rohan'], favorite: true });
    assert.ok(ids(filterChats(s.chats, { filter: 'favorites' })).includes('rohan'));
    s = reducer(s, { type: 'FAVORITE_CHATS', ids: ['rohan'], favorite: false });
    assert.ok(!ids(filterChats(s.chats, { filter: 'favorites' })).includes('rohan'));
  });
});

describe('delete / clear / exit', () => {
  it('deleting chats removes them and their queued messages', () => {
    let s = initialState();
    const queued = msg({ chatId: 'rohan' });
    s = reducer(s, { type: 'ADD_MESSAGE', message: queued });
    assert.ok(pendingMessages(s).some((m) => m.id === queued.id));
    s = reducer(s, { type: 'DELETE_CHATS', ids: ['rohan', 'goa'] });
    assert.equal(chat(s, 'rohan'), undefined);
    assert.equal(s.messages.rohan, undefined);
    assert.equal(s.messages.goa, undefined);
    assert.ok(!pendingMessages(s).some((m) => m.id === queued.id), 'nothing left to flush when back online');
    // a late transport ack for the deleted message is ignored
    assert.equal(reducer(s, { type: 'SET_STATUS', chatId: 'rohan', id: queued.id, status: 'read' }), s);
  });

  it('cancels in-flight deliveries for deleted chats only', () => {
    const cancelled: string[] = [];
    const flights = new Map<string, () => void>();
    for (const k of [flightKey('rohan', 'm1'), flightKey('rohan', 'm2'), flightKey('priya', 'm3')]) flights.set(k, () => cancelled.push(k));
    assert.equal(cancelChatDeliveries(flights, ['rohan']), 2);
    assert.deepEqual(cancelled, ['rohan:m1', 'rohan:m2']);
    assert.deepEqual([...flights.keys()], ['priya:m3']);
    assert.equal(cancelDeliveries(flights, (c, id) => c === 'priya' && id === 'nope'), 0);
  });

  it('a cancelled transport delivery stops mid-flight (no more ticks after delete)', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const flights = new Map<string, () => void>();
      const seen: string[] = [];
      const m = msg({ chatId: 'rohan' });
      flights.set(flightKey(m.chatId, m.id), mockTransport.send(m, (st) => seen.push(st)));
      mock.timers.tick(1000);
      cancelChatDeliveries(flights, ['rohan']);
      mock.timers.tick(10_000);
      assert.deepEqual(seen, ['sent']);
    } finally {
      mock.timers.reset();
    }
  });

  it('clear chat empties messages but can keep starred ones', () => {
    let s = initialState();
    const keep = msg({ chatId: 'rohan', status: 'read' });
    s = reducer(s, { type: 'ADD_MESSAGE', message: keep });
    s = reducer(s, { type: 'STAR', chatId: 'rohan', id: keep.id });
    const cleared = reducer(s, { type: 'CLEAR_CHAT', chatId: 'rohan', keepStarred: true });
    assert.deepEqual(ids(cleared.messages.rohan), [keep.id]);
    assert.equal(chat(cleared, 'rohan')?.preview, '');
    assert.ok(chat(cleared, 'rohan'), 'the chat itself stays');
    assert.deepEqual(reducer(s, { type: 'CLEAR_CHAT', chatId: 'rohan', keepStarred: false }).messages.rohan, []);
  });

  it('exit group: read-only, I am no longer a member, idempotent, groups only', () => {
    let s = initialState();
    s = reducer(s, { type: 'EXIT_GROUP', chatId: 'goa', at: 1 });
    const g = chat(s, 'goa')!;
    assert.equal(g.left, true);
    assert.equal(g.pinned, false);
    assert.ok(!g.memberIds.includes('me'));
    assert.equal(s.messages.goa.at(-1)?.text, 'You left');
    assert.equal(reducer(s, { type: 'EXIT_GROUP', chatId: 'goa', at: 2 }), s, 'second exit is a no-op');
    assert.equal(reducer(s, { type: 'EXIT_GROUP', chatId: 'rohan', at: 3 }), s, 'not a group');
    assert.deepEqual(ids(selectionState(s.chats, ['goa', 'core']).activeGroups), ['core'], 'delete dialog only exits active groups');
  });
});

describe('filter pills', () => {
  const s = initialState();
  it('All hides archived chats and keeps pinned first', () => {
    const all = filterChats(s.chats);
    assert.ok(all.every((c) => !c.archived));
    assert.equal(all.length, s.chats.length - 2);
    assert.deepEqual(ids(all.slice(0, 2)).sort(), ['goa', 'priya']);
  });
  it('Unread shows only chats with unread messages', () => {
    const unread = filterChats(s.chats, { filter: 'unread' });
    assert.ok(unread.length > 0 && unread.every(isUnread));
    assert.ok(!ids(unread).includes('tanvi'), 'archived unread stays in Archived');
  });
  it('Groups shows only groups', () => {
    const groups = filterChats(s.chats, { filter: 'groups' });
    assert.deepEqual(ids(groups).sort(), ['core', 'goa']);
  });
  it('Favorites + search narrow further, and an empty result is just []', () => {
    assert.deepEqual(ids(filterChats(s.chats, { filter: 'favorites' })).sort(), ['mom', 'priya']);
    assert.deepEqual(ids(filterChats(s.chats, { term: '  ROHAN ' })), ['rohan']);
    assert.deepEqual(filterChats(s.chats, { filter: 'groups', term: 'zzz-no-match' }), []);
  });
});
