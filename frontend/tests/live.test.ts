/// <reference types="node" />
/**
 * Live mode: API DTO mappers and the reducer actions driven by server events (pure, no network).
 * The end-to-end version against a real backend is tests/e2e/live.e2e.ts (npm run test:e2e).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getPerson, registerPeople, clearLivePeople, gradientFor } from '@/data/people';
import type { Message } from '@/data/types';
import { dayLabelFor, formatStamp, labelDays, toChat, toMessage, toPoll, type ChatDTO, type MessageDTO } from '@/services/api/mappers';
import { initialState, reducer, type Action, type AppState } from '@/store/reducer';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const CHAT = '33333333-3333-4333-8333-333333333333';
const NOW = Date.parse('2026-12-19T15:00:00+05:30');

const dto = (over: Partial<MessageDTO> = {}): MessageDTO => ({
  id: '44444444-4444-4444-8444-444444444444', chatId: CHAT, senderId: BOB, clientMessageId: null, kind: 'text', text: 'hello',
  media: null, forwarded: false, createdAt: '2026-12-19T09:30:00.000Z', editedAt: null, deleted: false, expiresAt: null,
  replyTo: null, statusReply: null, reactions: [], starred: false, ...over,
});
const chatDto = (over: Partial<ChatDTO> = {}): ChatDTO => ({
  id: CHAT, type: 'direct', title: 'Bob', avatarUrl: null, description: null,
  peer: { id: BOB, name: 'Bob Rao', username: 'bob', about: 'hi', avatarUrl: null, online: true, lastSeenAt: null },
  memberCount: 2, role: 'member', left: false, pinned: false, muted: false, archived: false, markedUnread: false, favorite: false,
  unreadCount: 2, lastMessage: dto(), lastActivityAt: '2026-12-19T09:30:00.000Z', disappearingSeconds: 0, ...over,
});
const run = (s: AppState, ...actions: Action[]) => actions.reduce(reducer, s);
const live = () => initialState({ live: true });

describe('mappers', () => {
  it('maps my messages to senderId "me" with a status, others without', () => {
    const mine = toMessage(dto({ senderId: ME, status: 'delivered', clientMessageId: 'mabc123' }), ME);
    assert.equal(mine.senderId, 'me');
    assert.equal(mine.status, 'delivered');
    assert.equal(mine.clientId, 'mabc123');
    assert.equal(mine.server, true);
    const theirs = toMessage(dto(), ME);
    assert.equal(theirs.senderId, BOB);
    assert.equal(theirs.status, undefined);
    assert.equal(theirs.createdAt, Date.parse('2026-12-19T09:30:00.000Z'));
  });

  it('maps reactions (mine + userIds), polls (myVote), replies and deletions', () => {
    const m = toMessage(dto({
      reactions: [{ emoji: '👍', count: 2, userIds: [ME, BOB] }, { emoji: '😂', count: 1, userIds: [BOB] }],
      replyTo: { id: 'r1', senderId: ME, kind: 'text', text: 'orig', deleted: false },
    }), ME);
    assert.deepEqual(m.reactions, [
      { emoji: '👍', count: 2, mine: true, userIds: ['me', BOB] },
      { emoji: '😂', count: 1, mine: false, userIds: [BOB] },
    ]);
    assert.deepEqual(m.replyTo, { id: 'r1', senderId: 'me', text: 'orig', kind: 'text' });
    const poll = toPoll({ question: 'Q?', allowMultiple: false, options: [{ id: 'a', text: 'A', votes: 1, voterIds: [ME] }, { id: 'b', text: 'B', votes: 0, voterIds: [] }] }, ME);
    assert.equal(poll.myVote, 'a');
    assert.deepEqual(poll.options[0].voters, ['me']);
    const del = toMessage(dto({ deleted: true, text: null, reactions: [{ emoji: '👍', count: 1, userIds: [ME] }] }), ME);
    assert.equal(del.deleted, true);
    assert.equal(del.text, undefined);
    assert.deepEqual(del.reactions, []);
  });

  it('maps media kinds the UI does not render natively to readable text', () => {
    assert.equal(toMessage(dto({ kind: 'image', text: 'beach' }), ME).caption, 'beach');
    assert.equal(toMessage(dto({ kind: 'audio', text: null, media: { url: 'u', mimeType: 'audio/m4a', size: 1, durationSec: 7.4 } }), ME).durationSec, 7);
    // documents are a real file card now: kind + file name (no fake text)
    const doc = toMessage(dto({ kind: 'document', text: null, media: { url: 'u', mimeType: 'application/pdf', size: 1, fileName: 'plan.pdf' } }), ME);
    assert.equal(doc.kind, 'document');
    assert.equal(doc.media?.fileName, 'plan.pdf');
    assert.equal(doc.text, undefined);
    assert.equal(toMessage(dto({ kind: 'system', senderId: ME, text: 'changed the group name' }), ME).actorId, 'me');
  });

  it('maps a chat row: peer avatar, flags, unread, preview and time', () => {
    const c = toChat(chatDto({ pinned: true, favorite: true }), ME, NOW);
    assert.equal(c.avatarId, BOB);
    assert.deepEqual(c.memberIds, ['me', BOB]);
    assert.equal(c.unread, 2);
    assert.equal(c.pinned, true);
    assert.equal(c.favorite, true);
    assert.equal(c.preview, 'hello');
    assert.equal(c.previewFromMe, false);
    assert.match(c.time, /^\d{1,2}:\d{2} (am|pm)$|^Yesterday$/); // today in any timezone (or just past midnight)
    const g = toChat(chatDto({ type: 'group', peer: null, title: 'Trip', role: 'admin', lastMessage: null }), ME, NOW);
    assert.equal(g.avatarId, CHAT);
    assert.deepEqual(g.adminIds, ['me']);
    assert.equal(g.preview, '');
    assert.equal(g.time, '');
  });

  it('formats stamps and day labels relative to now', () => {
    assert.equal(formatStamp(NOW - 86_400_000, NOW), 'Yesterday');
    assert.equal(dayLabelFor(NOW, NOW), 'Today');
    assert.equal(dayLabelFor(NOW - 86_400_000, NOW), 'Yesterday');
    const list = labelDays([
      toMessage(dto({ id: 'a', createdAt: new Date(NOW - 86_400_000).toISOString() }), ME),
      toMessage(dto({ id: 'b', createdAt: new Date(NOW - 86_000_000).toISOString() }), ME),
      toMessage(dto({ id: 'c', createdAt: new Date(NOW).toISOString() }), ME),
    ], NOW);
    assert.deepEqual(list.map((m) => m.dayLabel), ['Yesterday', undefined, 'Today']);
  });

  it('people registry: live people override, stable gradients, reset on logout', () => {
    registerPeople([{ id: BOB, name: 'Bob Rao', username: 'bob' }]);
    assert.equal(getPerson(BOB).name, 'Bob Rao');
    assert.deepEqual(getPerson(BOB).gradient, gradientFor(BOB));
    registerPeople([{ id: BOB, about: 'busy' }]);
    assert.equal(getPerson(BOB).name, 'Bob Rao'); // merged, not replaced
    clearLivePeople();
    assert.equal(getPerson(BOB).name, 'PingUp user');
  });
});

describe('live reducer', () => {
  it('starts empty in live mode (no demo data)', () => {
    const s = live();
    assert.equal(s.live, true);
    assert.deepEqual(s.chats, []);
    assert.deepEqual(s.blocked, []);
    assert.ok(initialState().chats.length > 0);
  });

  it('HYDRATE_CHATS keeps loaded messages + typing for kept chats, drops removed ones', () => {
    let s = run(live(), { type: 'HYDRATE_CHATS', chats: [toChat(chatDto(), ME, NOW), toChat(chatDto({ id: 'gone' }), ME, NOW)] });
    s = run(s, { type: 'SET_MESSAGES', chatId: CHAT, messages: [toMessage(dto(), ME)], now: NOW }, { type: 'SET_MESSAGES', chatId: 'gone', messages: [], now: NOW });
    s = run(s, { type: 'TYPING_EVENT', chatId: CHAT, userId: BOB, isTyping: true });
    s = run(s, { type: 'HYDRATE_CHATS', chats: [toChat(chatDto({ muted: true }), ME, NOW)] });
    assert.equal(s.chats.length, 1);
    assert.equal(s.chats[0].muted, true);
    assert.equal(s.chats[0].typing, true);
    assert.equal(s.messages[CHAT].length, 1);
    assert.equal(s.messages.gone, undefined);
  });

  it('UPSERT_MESSAGE replaces my optimistic bubble by clientId (no duplicate) and keeps higher ticks', () => {
    let s = run(live(), { type: 'HYDRATE_CHATS', chats: [toChat(chatDto({ unreadCount: 0 }), ME, NOW)] });
    const local: Message = { id: 'mlocal1', clientId: 'mlocal1', chatId: CHAT, senderId: 'me', kind: 'text', text: 'yo', createdAt: NOW, status: 'pending', local: true };
    s = run(s, { type: 'ADD_MESSAGE', message: local });
    const server = toMessage(dto({ id: 'srv1', senderId: ME, clientMessageId: 'mlocal1', text: 'yo', status: 'sent', createdAt: new Date(NOW).toISOString() }), ME);
    s = run(s, { type: 'UPSERT_MESSAGE', message: server, now: NOW });
    assert.equal(s.messages[CHAT].length, 1);
    assert.equal(s.messages[CHAT][0].id, 'srv1');
    assert.equal(s.messages[CHAT][0].status, 'sent');
    s = run(s, { type: 'STATUS_BULK', chatId: CHAT, ids: ['srv1'], status: 'read' });
    // a late duplicate (e.g. my own message:new echo, or a resend ack) can't turn read back into sent
    s = run(s, { type: 'UPSERT_MESSAGE', message: server, now: NOW });
    assert.equal(s.messages[CHAT].length, 1);
    assert.equal(s.messages[CHAT][0].status, 'read');
    assert.equal(s.chats[0].unread, 0);
  });

  it('incoming messages bump unread once, clear the sender’s typing, respect keepArchived', () => {
    let s = run(live(), { type: 'HYDRATE_CHATS', chats: [toChat(chatDto({ unreadCount: 0, archived: true }), ME, NOW)] });
    s = run(s, { type: 'TYPING_EVENT', chatId: CHAT, userId: BOB, isTyping: true });
    const m = toMessage(dto({ id: 'in1' }), ME);
    s = run(s, { type: 'UPSERT_MESSAGE', message: m, now: NOW }, { type: 'UPSERT_MESSAGE', message: m, now: NOW });
    assert.equal(s.chats[0].unread, 1);
    assert.equal(s.chats[0].typing, false);
    assert.equal(s.chats[0].archived, true); // keepArchived defaults on
    s = run(s, { type: 'SET_KEEP_ARCHIVED', value: false }, { type: 'UPSERT_MESSAGE', message: { ...m, id: 'in2' }, now: NOW });
    assert.equal(s.chats[0].archived, false);
  });

  it('SET_MESSAGES merges server history with unsent local bubbles', () => {
    let s = run(live(), { type: 'HYDRATE_CHATS', chats: [toChat(chatDto(), ME, NOW)] });
    const pending: Message = { id: 'mq1', clientId: 'mq1', chatId: CHAT, senderId: 'me', kind: 'text', text: 'queued', createdAt: NOW + 5, status: 'pending', local: true };
    s = run(s, { type: 'ADD_MESSAGE', message: pending });
    s = run(s, { type: 'SET_MESSAGES', chatId: CHAT, messages: [toMessage(dto({ id: 'h1' }), ME)], now: NOW });
    assert.deepEqual(s.messages[CHAT].map((m) => m.id), ['h1', 'mq1']);
  });

  it('REACTION_EVENT is exact per user and idempotent', () => {
    let s = run(live(), { type: 'HYDRATE_CHATS', chats: [toChat(chatDto(), ME, NOW)] });
    s = run(s, { type: 'SET_MESSAGES', chatId: CHAT, messages: [toMessage(dto({ id: 'm1', reactions: [{ emoji: '😂', count: 1, userIds: [BOB] }] }), ME)], now: NOW });
    const r = (emoji: string | null, userId = 'me'): Action => ({ type: 'REACTION_EVENT', chatId: CHAT, id: 'm1', userId, emoji });
    s = run(s, r('😂'), r('😂')); // optimistic + server echo
    assert.deepEqual(s.messages[CHAT][0].reactions!.map((x) => [x.emoji, x.count, x.mine]), [['😂', 2, true]]);
    s = run(s, r('👍'));
    assert.deepEqual(s.messages[CHAT][0].reactions!.map((x) => [x.emoji, x.count, x.mine]), [['😂', 1, false], ['👍', 1, true]]);
    s = run(s, r(null), r(null, BOB));
    assert.deepEqual(s.messages[CHAT][0].reactions, []);
  });

  it('remote delete / hide / poll update / presence / blocked', () => {
    let s = run(live(), { type: 'HYDRATE_CHATS', chats: [toChat(chatDto(), ME, NOW)] });
    s = run(s, { type: 'SET_MESSAGES', chatId: CHAT, messages: [toMessage(dto({ id: 'm1' }), ME), toMessage(dto({ id: 'm2', createdAt: '2026-12-19T09:31:00.000Z' }), ME)], now: NOW });
    s = run(s, { type: 'REMOTE_DELETE', chatId: CHAT, id: 'm1' }, { type: 'REMOTE_HIDE', ids: ['m2'] });
    assert.equal(s.messages[CHAT].length, 1);
    assert.equal(s.messages[CHAT][0].deleted, true);
    s = run(s, { type: 'PRESENCE', userId: BOB, online: false, lastSeenAt: NOW });
    assert.deepEqual(s.presence[BOB], { online: false, lastSeenAt: NOW });
    assert.equal(run(s, { type: 'PRESENCE', userId: BOB, online: false, lastSeenAt: NOW }), s);
    s = run(s, { type: 'SET_BLOCKED', ids: [BOB] });
    assert.deepEqual(s.blocked, [BOB]);
  });

  it('MERGE_CHATS updates flags from the server and adds new chats on top', () => {
    let s = run(live(), { type: 'HYDRATE_CHATS', chats: [toChat(chatDto(), ME, NOW)] });
    s = run(s, { type: 'UPDATE_CHAT', chatId: CHAT, patch: { memberIds: ['me', BOB] } });
    s = run(s, { type: 'MERGE_CHATS', chats: [toChat(chatDto({ archived: true }), ME, NOW), toChat(chatDto({ id: 'new', title: 'New' }), ME, NOW)] });
    assert.deepEqual(s.chats.map((c) => c.id), ['new', CHAT]);
    assert.equal(s.chats[1].archived, true);
  });
});
