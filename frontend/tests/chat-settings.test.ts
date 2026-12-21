/// <reference types="node" />
/**
 * Settings › Chat settings: saved settings (defaults + defensive parsing), font size, default reactions
 * (6 different single emoji, swap on duplicate), sticker suggestions, big-emoji messages, recent media
 * suggestions, gallery-saving rules (per-chat override, never view-once), Export chat text, and the
 * all-chats actions (archive / clear keeping starred / delete) on the store.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cleanReactions, DEFAULT_CHAT_SETTINGS, exportFileName, FONT_SCALE, fontLabel, formatChatExport, isSingleEmoji, jumboEmojiCount,
  parseChatSettings, recentMediaToSuggest, RECENT_MEDIA_WINDOW_MS, setReaction, shouldSaveToGallery, stickerSuggestionsFor,
} from '@/lib/chatSettingsCore';
import { QUICK_REACTIONS } from '@/lib/emoji';
import { initialState, reducer } from '@/store/reducer';

describe('chat settings: saved copy', () => {
  it('defaults: Enter is send off, media visibility on, medium font, the usual 6 reactions, suggestions on', () => {
    assert.deepEqual(parseChatSettings(null), DEFAULT_CHAT_SETTINGS);
    assert.equal(DEFAULT_CHAT_SETTINGS.enterIsSend, false);
    assert.equal(DEFAULT_CHAT_SETTINGS.mediaVisibility, true);
    assert.equal(DEFAULT_CHAT_SETTINGS.fontSize, 'medium');
    assert.deepEqual(DEFAULT_CHAT_SETTINGS.reactions, QUICK_REACTIONS);
    assert.equal(DEFAULT_CHAT_SETTINGS.stickerSuggestions, true);
    assert.equal(DEFAULT_CHAT_SETTINGS.recentMediaSuggestions, true);
  });
  it('round-trips every field', () => {
    const s = { enterIsSend: true, mediaVisibility: false, fontSize: 'large' as const, reactions: ['🔥', '❤️', '😂', '😮', '😢', '🙏'], stickerSuggestions: false, recentMediaSuggestions: false };
    assert.deepEqual(parseChatSettings(JSON.stringify(s)), s);
  });
  it('bad or tampered data falls back field by field', () => {
    assert.deepEqual(parseChatSettings('{oops'), DEFAULT_CHAT_SETTINGS);
    assert.deepEqual(parseChatSettings('null'), DEFAULT_CHAT_SETTINGS);
    const p = parseChatSettings(JSON.stringify({ enterIsSend: 'yes', fontSize: 'huge', reactions: 'x', mediaVisibility: false }));
    assert.equal(p.enterIsSend, false);
    assert.equal(p.fontSize, 'medium');
    assert.deepEqual(p.reactions, QUICK_REACTIONS);
    assert.equal(p.mediaVisibility, false);
  });
  it('font size scale and labels', () => {
    assert.ok(FONT_SCALE.small < FONT_SCALE.medium && FONT_SCALE.medium === 1 && FONT_SCALE.large > 1);
    assert.equal(fontLabel('large'), 'Large');
  });
});

describe('default reactions', () => {
  it('always exactly 6 different single emoji', () => {
    assert.deepEqual(cleanReactions(['🔥', '🔥', 'hello', '<b>', 42, '👍🏽']), ['🔥', '👍🏽', '👍', '❤️', '😂', '😮']);
    assert.equal(cleanReactions(['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂']).length, 6);
  });
  it('replacing a slot, and swapping when the emoji is already used', () => {
    const base = [...QUICK_REACTIONS];
    assert.deepEqual(setReaction(base, 0, '🔥'), ['🔥', '❤️', '😂', '😮', '😢', '🙏']);
    // 🙏 is in slot 5: putting it in slot 0 swaps 👍 to slot 5
    assert.deepEqual(setReaction(base, 0, '🙏'), ['🙏', '❤️', '😂', '😮', '😢', '👍']);
    assert.equal(setReaction(base, 9, '🔥'), base);
    assert.equal(setReaction(base, 0, 'abc'), base);
    assert.equal(new Set(setReaction(base, 2, '❤️')).size, 6);
  });
  it('single emoji detection (skin tones, ZWJ, flags, variation selectors)', () => {
    for (const e of ['👍', '❤️', '👍🏽', '🧑‍💻', '❤️‍🔥', '🇮🇳']) assert.ok(isSingleEmoji(e), e);
    for (const e of ['', 'a', '👍👍', '👍 ', 'hi👍']) assert.ok(!isSingleEmoji(e), e);
  });
});

describe('sticker suggestions & big emoji', () => {
  it('a single emoji offers it first plus up to 7 from the same group, no repeats', () => {
    const s = stickerSuggestionsFor('😂');
    assert.equal(s[0], '😂');
    assert.ok(s.length > 1 && s.length <= 8);
    assert.equal(new Set(s).size, s.length);
    assert.ok(stickerSuggestionsFor(' ❤️ ').includes('🧡'), 'hearts suggest hearts');
  });
  it('nothing for text, several emoji or empty', () => {
    assert.deepEqual(stickerSuggestionsFor('hello'), []);
    assert.deepEqual(stickerSuggestionsFor('😂😂'), []);
    assert.deepEqual(stickerSuggestionsFor(''), []);
  });
  it('1–3 emoji alone show big; anything else is normal text', () => {
    assert.equal(jumboEmojiCount('😂'), 1);
    assert.equal(jumboEmojiCount('❤️ 🔥'), 2);
    assert.equal(jumboEmojiCount('👍🏽🧑‍💻🇮🇳'), 3);
    assert.equal(jumboEmojiCount('😂😂😂😂'), 0);
    assert.equal(jumboEmojiCount('ok 😂'), 0);
    assert.equal(jumboEmojiCount(''), 0);
    assert.equal(jumboEmojiCount(undefined), 0);
  });
});

describe('recent media suggestions', () => {
  const now = 1_800_000_000_000;
  const a = (id: string, agoMs: number) => ({ id, creationTime: now - agoMs });
  it('only the last few minutes, newest first, not dismissed, at most 4', () => {
    const got = recentMediaToSuggest([a('old', RECENT_MEDIA_WINDOW_MS + 1), a('b', 60_000), a('c', 1000), a('gone', 2000), a('d', 3000), a('e', 4000), a('f', 5000)], now, new Set(['gone']));
    assert.deepEqual(got.map((x) => x.id), ['c', 'd', 'e', 'f']);
    assert.deepEqual(recentMediaToSuggest([a('x', -3_600_000)], now, new Set()), [], 'clock-skewed future files are ignored');
  });
});

describe('media visibility (save received media to the gallery)', () => {
  it('follows the setting, a chat’s own choice wins, view-once and non-media never', () => {
    assert.equal(shouldSaveToGallery({ global: true, kind: 'image' }), true);
    assert.equal(shouldSaveToGallery({ global: false, kind: 'video' }), false);
    assert.equal(shouldSaveToGallery({ global: false, chatChoice: 'on', kind: 'image' }), true);
    assert.equal(shouldSaveToGallery({ global: true, chatChoice: 'off', kind: 'image' }), false);
    assert.equal(shouldSaveToGallery({ global: true, chatChoice: 'default', kind: 'image' }), true);
    assert.equal(shouldSaveToGallery({ global: true, chatChoice: 'on', kind: 'image', viewOnce: true }), false);
    assert.equal(shouldSaveToGallery({ global: true, kind: 'voice' }), false);
    assert.equal(shouldSaveToGallery({ global: true, kind: 'document' }), false);
  });
});

describe('chat history: export chat', () => {
  const t = new Date(2026, 11, 21, 9, 5).getTime();
  it('oldest first, sender names, media left out, captions and deletions shown', () => {
    const out = formatChatExport('Rahul', [
      { createdAt: t + 60_000, sender: 'You', kind: 'image', caption: 'beach' },
      { createdAt: t, sender: 'Rahul', kind: 'text', text: 'hi there' },
      { createdAt: t + 120_000, sender: 'Rahul', kind: 'text', text: 'x', deleted: true },
      { createdAt: t + 180_000, sender: 'You', kind: 'document', fileName: 'plan.pdf' },
      { createdAt: t + 240_000, sender: 'You', kind: 'voice' },
      { createdAt: t + 300_000, sender: '', kind: 'system', system: true, text: 'Rahul turned on disappearing messages.' },
    ], t);
    const lines = out.split('\n');
    assert.equal(lines[0], 'PingUp chat with Rahul');
    assert.equal(lines[3], '21/12/2026, 09:05 - Rahul: hi there');
    assert.equal(lines[4], '21/12/2026, 09:06 - You: <Photo omitted> beach');
    assert.equal(lines[5], '21/12/2026, 09:07 - Rahul: This message was deleted');
    assert.equal(lines[6], '21/12/2026, 09:08 - You: plan.pdf <Document omitted>');
    assert.equal(lines[7], '21/12/2026, 09:09 - You: <Voice message omitted>');
    assert.equal(lines[8], '21/12/2026, 09:10 - Rahul turned on disappearing messages.');
  });
  it('safe file name', () => {
    assert.equal(exportFileName('Team: A/B?'), 'PingUp chat with Team AB.txt');
    assert.equal(exportFileName('***'), 'PingUp chat with chat.txt');
  });
});

describe('chat history: all-chats actions on the store', () => {
  it('archive all, clear all (keeping starred) and delete all', () => {
    let s = initialState();
    const ids = s.chats.map((c) => c.id);
    assert.ok(ids.length > 1, 'demo has chats');
    s = reducer(s, { type: 'ARCHIVE_CHATS', ids, archived: true });
    assert.ok(s.chats.every((c) => c.archived));

    const withMsgs = ids.filter((id) => (s.messages[id] ?? []).length);
    const star = withMsgs[0]!;
    const starredId = s.messages[star]![0]!.id;
    s = { ...s, messages: { ...s.messages, [star]: s.messages[star]!.map((m) => (m.id === starredId ? { ...m, starred: true } : m)) } };
    for (const chatId of ids) s = reducer(s, { type: 'CLEAR_CHAT', chatId, keepStarred: true });
    assert.deepEqual(s.messages[star]!.map((m) => m.id), [starredId]);
    for (const id of withMsgs.slice(1)) assert.equal(s.messages[id]!.length, 0);
    assert.equal(s.chats.length, ids.length, 'clearing keeps the chats');

    s = reducer(s, { type: 'DELETE_CHATS', ids });
    assert.equal(s.chats.length, 0);
  });
});
