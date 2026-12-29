/// <reference types="node" />
/** Messaging fixes from the 2026-12-24 bug hunt (H4–H8, H13 and the medium / low messaging items). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { Message } from '@/data/types';
import { setLocale } from '@/i18n/core';
import { resumableSend, withPerson, type BroadcastSend } from '@/lib/broadcasts';
import { chatDrafts, composerSchedule } from '@/lib/chatExtras';
import { createLocalStore } from '@/lib/localExtras';
import { cleanPreview, linkInText } from '@/lib/linkPreview';
import { scrubMp4Location } from '@/lib/mediaMeta';
import { noticeText, previewAfterEdit, senderLine, withEdit } from '@/lib/messageExtras';
import { cancelOutcome, mergeSynced, orphanItems, parseScheduled, reconcile, type ScheduledDTO, type ScheduledItem } from '@/lib/scheduledMessages';
import { contactText, locationText } from '@/lib/shareCards';
import { FORMAT_LIMIT, parseFormatted, plainPreview, wrapSelection } from '@/lib/textFormat';
import { reducer, initialState } from '@/store/reducer';

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------ H6: formatting parser ------------------------------ */
describe('H6: formatting stays fast on crafted text', () => {
  const crafted: [string, string][] = [
    ['unclosed stars', '*a '.repeat(21_800)],
    ['links and stars', 'https://x.com/a *b '.repeat(3_500)],
    ['spoiler pipes', '||a '.repeat(16_000)],
    ['every marker', '*_~||x '.repeat(9_000)],
    ['one long line of openers', `${'*x _y ~z '.repeat(7_200)}`],
  ];
  for (const [name, text] of crafted) {
    it(`${name}: ${text.length} chars parse in well under 1.5 s (no cap)`, () => {
      assert.ok(text.length >= 60_000);
      const t0 = performance.now();
      parseFormatted(text, Infinity);
      const ms = performance.now() - t0;
      assert.ok(ms < 1500, `${ms.toFixed(1)} ms`);
    });
  }

  it('the same results as before for ordinary messages', () => {
    assert.deepEqual(parseFormatted('2*3*4'), [{ text: '2*3*4' }]);
    assert.deepEqual(parseFormatted('*bold _it_* and ||sp|| ~x~'), [
      { bold: true, text: 'bold ' }, { bold: true, italic: true, text: 'it' }, { text: ' and ' }, { spoiler: 1, text: 'sp' }, { text: ' ' }, { strike: true, text: 'x' },
    ]);
    assert.deepEqual(parseFormatted('*https://x.com*'), [{ bold: true, text: 'https://x.com' }]);
    assert.deepEqual(parseFormatted('mail a_b_c@x.com and https://e.org/_x_'), [{ text: 'mail a_b_c@x.com and https://e.org/_x_' }]);
    assert.deepEqual(parseFormatted('*not\nacross* lines'), [{ text: '*not\nacross* lines' }]);
    assert.deepEqual(parseFormatted('||a|| ||b||').filter((r) => r.spoiler).map((r) => r.spoiler), [1, 2]);
    assert.deepEqual(parseFormatted('*हिंदी*'), [{ bold: true, text: 'हिंदी' }]);
    assert.deepEqual(parseFormatted('`*code*` *b*'), [{ code: true, text: '*code*' }, { text: ' ' }, { bold: true, text: 'b' }]);
  });

  it('text past the limit is shown plain (the whole text is kept)', () => {
    const text = `${'a'.repeat(FORMAT_LIMIT)} *not bold*`;
    const runs = parseFormatted(text);
    assert.equal(runs.map((r) => r.text).join(''), text);
    assert.ok(runs.every((r) => !r.bold));
  });

  it('a 65k crafted message renders (with the cap) fast, and the chat-list preview is memoised', () => {
    const text = '*_~||x '.repeat(9_400);
    const t0 = performance.now();
    parseFormatted(text);
    const p1 = plainPreview(text);
    const first = performance.now() - t0;
    const t1 = performance.now();
    for (let i = 0; i < 100; i++) assert.equal(plainPreview(text), p1);
    assert.ok(first < 1500 && performance.now() - t1 < 200);
    assert.equal(plainPreview('||secret||'), '▒▒▒');
  });

  it('the bubble memoises its parse', () => {
    assert.match(src('components/MessageBubble.tsx'), /useMemo\(\(\) => parseFormatted\(text\), \[text\]\)/);
  });
});

/* ------------------------------ H5: video location ------------------------------ */
describe('H5: removing a video’s location leaves no coordinates', () => {
  const box = (type: string, body: number[]) => {
    const size = body.length + 8;
    return [size >>> 24, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff, ...[...type].map((c) => c.charCodeAt(0)), ...body];
  };
  const bytes = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const u32 = (n: number) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  const COORD = '+48.8577+002.2950+035.000/';
  const COORD2 = '+51.5074-000.1278/';
  const has = (b: Uint8Array, s: string) => Buffer.from(b).toString('latin1').includes(s);
  /** QuickTime moov/meta: hdlr, keys (location + make), ilst items by key index */
  const qtMeta = () => {
    const key = (name: string) => [...u32(8 + name.length), ...bytes('mdta'), ...bytes(name)];
    const keys = box('keys', [0, 0, 0, 0, ...u32(2), ...key('com.apple.quicktime.make'), ...key('com.apple.quicktime.location.ISO6709')]);
    const data = (s: string) => box('data', [0, 0, 0, 1, 0, 0, 0, 0, ...bytes(s)]);
    const item = (index: number, s: string) => { const body = data(s); return [...u32(body.length + 8), ...u32(index), ...body]; };
    const ilst = box('ilst', [...item(1, 'Apple'), ...item(2, COORD)]);
    return box('meta', [...box('hdlr', [0, 0, 0, 0, ...bytes('mdirmdta'), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...keys, ...ilst]);
  };

  it('zeroes udta ©xyz (moov and track) and QuickTime location keys; nothing else changes', () => {
    const file = Uint8Array.from([
      ...box('ftyp', bytes('isom\u0000\u0000\u0000\u0000')),
      ...box('mdat', bytes(`frames ${COORD} are media data`)),
      ...box('moov', [
        ...box('udta', box('\u00a9xyz', [0, 18, 0x15, 0xc7, ...bytes(COORD2)])),
        ...box('trak', box('udta', box('loci', [0, 0, 0, 0, ...bytes(COORD2)]))),
        ...qtMeta(),
        // ISO udta/meta (full box) with an iTunes-style ©xyz item
        ...box('udta', box('meta', [0, 0, 0, 0, ...box('ilst', box('\u00a9xyz', box('data', [0, 0, 0, 1, 0, 0, 0, 0, ...bytes(COORD2)])))])),
      ]),
    ]);
    const len = file.length;
    assert.equal(scrubMp4Location(file), 4);
    assert.equal(file.length, len);
    const afterMdat = Buffer.from(file).toString('latin1').split('are media data')[1];
    assert.equal(afterMdat.includes(COORD), false, 'no QuickTime coordinates left');
    assert.equal(afterMdat.includes(COORD2), false);
    assert.ok(has(file, `frames ${COORD} are media data`), 'media data untouched');
    assert.ok(has(file, 'Apple'), 'other metadata kept');
    assert.ok(has(file, 'com.apple.quicktime.make'));
    assert.equal(scrubMp4Location(file), 0, 'nothing left to remove');
  });
});

/* ------------------------------ H8: saves before load ------------------------------ */
describe('H8: a save made before the stored value loads never overwrites it', () => {
  const fakeDb = (disk: Record<string, string>, delay = 5) => ({
    owner: 'u1',
    getExtra: (k: string) => new Promise<string | null>((r) => setTimeout(() => r(disk[k] ?? null), delay)),
    setExtra: (k: string, d: string | null) => new Promise<void>((r) => setTimeout(() => { if (d === null) delete disk[k]; else disk[k] = d; r(); }, 1)),
  });

  it('a change queued before the load is applied to the loaded list (the bug-hunt script)', async () => {
    const disk: Record<string, string> = { scheduled: JSON.stringify([{ id: 'a' }, { id: 'b' }]) };
    const db = fakeDb(disk);
    const s = createLocalStore<{ id: string }[]>('scheduled', (x) => x as { id: string }[], [], () => db);
    await s.set((cur) => cur.filter((x) => x.id !== 'zzz'));
    await sleep(20);
    assert.deepEqual(s.get().map((x) => x.id), ['a', 'b']);
    assert.deepEqual(JSON.parse(disk.scheduled).map((x: { id: string }) => x.id), ['a', 'b']);
  });

  it('several early changes apply in order; later ones apply at once', async () => {
    const disk: Record<string, string> = { packs: JSON.stringify(['one']) };
    const s = createLocalStore<string[]>('packs', (x) => x as string[], [], () => fakeDb(disk, 10));
    void s.set((cur) => [...cur, 'two']);
    const done = s.set((cur) => cur.filter((x) => x !== 'one'));
    assert.equal(s.isReady(), false);
    await done;
    assert.deepEqual(s.get(), ['two']);
    await s.set((cur) => [...cur, 'three']);
    await sleep(10);
    assert.deepEqual(JSON.parse(disk.packs), ['two', 'three']);
  });

  it('a whole-value set before the load still wins over what was stored (explicit replace)', async () => {
    const disk: Record<string, string> = { b: JSON.stringify(['old']) };
    const s = createLocalStore<string[]>('b', (x) => x as string[], [], () => fakeDb(disk));
    await s.set(['new']);
    await sleep(10);
    assert.deepEqual(JSON.parse(disk.b), ['new']);
  });
});

/* ------------------------------ H7: cancel / edit of a sent scheduled message ------------------------------ */
describe('H7: a scheduled message that already went out', () => {
  const err = (code: string, details?: object) => ({ ok: false as const, error: Object.assign(new Error(code), { code, details }) });
  it('409 already_sent {id, messageId, at} and already_sending both count as sent', () => {
    assert.deepEqual(cancelOutcome(err('already_sent', { id: 's1', messageId: 'm1', at: '2026-12-24T10:00:00.000Z' }), 'scheduled'), { kind: 'sent', at: Date.parse('2026-12-24T10:00:00.000Z') });
    assert.deepEqual(cancelOutcome(err('already_sent'), 'scheduled'), { kind: 'sent', at: undefined });
    assert.deepEqual(cancelOutcome(err('already_sending', { id: 's1', messageId: 'm1' }), 'scheduled'), { kind: 'sent', at: undefined });
    assert.deepEqual(cancelOutcome(err('not_found'), 'scheduled'), { kind: 'cancelled' });
    assert.equal(cancelOutcome(err('network'), 'scheduled').kind, 'error');
  });
  it('older servers: {cancelled:false} on a row this phone thought waiting means it went out', () => {
    assert.deepEqual(cancelOutcome({ ok: true, data: { cancelled: false } }, 'scheduled'), { kind: 'sent', at: undefined });
    assert.deepEqual(cancelOutcome({ ok: true, data: { cancelled: false, state: 'failed' } }, 'scheduled'), { kind: 'cancelled' });
    assert.deepEqual(cancelOutcome({ ok: true, data: { cancelled: false } }, 'failed'), { kind: 'cancelled' });
    assert.deepEqual(cancelOutcome({ ok: true, data: { cancelled: true } }, 'scheduled'), { kind: 'cancelled' });
  });
  it('the store keeps it as sent, never sends an edited copy, and says so in the app language', () => {
    const s = src('lib/scheduledStore.ts');
    assert.match(s, /o\.kind === 'sent'[\s\S]*keepAsSent[\s\S]*throw new ScheduledAlreadySent/);
    assert.match(s, /super\(t\('msgExtras\.alreadySent'\)\)/);
    assert.match(src('app/schedule-message.tsx'), /code === 'media_expired' \? t\('msgExtras\.mediaExpired'\) : errorText\(e,/);
    // edit: the old copy couldn't be cancelled → the new copy is cancelled (retried)
    assert.match(s, /catch \(e\) \{[\s\S]*cancelScheduled\(next\.id\)[\s\S]*throw e;/);
  });
});

/* ------------------------------ H4 / H13 and scheduled extras ------------------------------ */
describe('Scheduled messages: lining up with the server', () => {
  const item = (id: string, over: Partial<ScheduledItem> = {}): ScheduledItem => ({
    id, chatId: 'c1', sendAt: 2_000_000_000_000, recipients: [], state: 'scheduled', createdAt: 1,
    message: { id: `m-${id}`, chatId: 'c1', senderId: 'me', kind: 'text', text: id, createdAt: 1 }, ...over,
  });
  const row = (id: string, state: ScheduledDTO['state'] = 'scheduled'): ScheduledDTO => ({ id, chatId: 'c1', messageId: `m-${id}`, sendAt: new Date(2_000_000_000_000).toISOString(), state, error: null, releasedAt: null });

  it('keeps what was scheduled, changed or cancelled while the server answered, with its text', () => {
    const before = [item('stay'), item('cancelled'), item('changed'), item('lost')];
    const r = reconcile(before, [row('stay'), row('cancelled'), row('changed'), row('new'), row('elsewhere')]);
    const cur = [before[0], { ...before[2], error: 'x' }, before[3], item('new')];
    const out = mergeSynced(cur, before, r, new Set(), 5);
    assert.deepEqual(out.map((x) => [x.id, x.state, x.error, x.message.text, x.orphan]), [
      ['stay', 'scheduled', undefined, 'stay', undefined],
      ['changed', 'scheduled', 'x', 'changed', undefined],
      ['lost', 'failed', 'unknown', 'lost', undefined],
      ['new', 'scheduled', undefined, 'new', undefined],
      ['elsewhere', 'scheduled', undefined, undefined, true],
    ]);
  });
  it('one that went out leaves the list only once it is in the chat', () => {
    const before = [item('a'), item('b')];
    const r = reconcile(before, [row('a', 'sent'), row('b', 'sent')]);
    assert.deepEqual(mergeSynced(before, before, r, new Set(['a']), 5), [before[1]]);
  });
  it('a sync stops when another account signs in meanwhile', () => {
    const s = src('lib/scheduledStore.ts');
    assert.match(s, /'\/scheduled-messages'\);\s*if \(switched\(\)\) return;/);
    assert.match(s, /syncing\.owner === owner/);
    assert.doesNotMatch(s, /scheduledStore\.set\(\[/, 'never replaces the whole list');
  });
});

describe('H4 / H13: scheduling from the composer', () => {
  it('scheduled videos are compressed for the upload quality and lose their location, with the size check', () => {
    const s = src('app/schedule-message.tsx');
    assert.match(s, /prepareVideo\(picked\.uri, \{[^\n]*\bquality,/);
    assert.match(s, /fileBytes\(out\) > MAX_VIDEO_BYTES/);
    assert.doesNotMatch(s, /: \{ uri: picked\.uri, width: picked\.width/, 'never the raw picked video');
  });
  it('the reply quote goes along and the composer is cleared once scheduled', () => {
    const quote = { id: 'q1', senderId: 'asha', text: 'hi', kind: 'text' as const };
    chatDrafts.set('c1', 'later please');
    composerSchedule.open('c1', quote);
    assert.deepEqual(composerSchedule.replyFor('c1'), quote);
    const cleared: string[] = [];
    const off = composerSchedule.onDone((id) => cleared.push(id));
    composerSchedule.done('c1');
    composerSchedule.done('c1'); // only once
    off();
    assert.deepEqual(cleared, ['c1']);
    assert.equal(chatDrafts.get('c1'), '');
    const screen = src('app/schedule-message.tsx');
    assert.match(screen, /composerSchedule\.replyFor\(chat\.id\)/);
    assert.match(screen, /if \(fromComposer\) composerSchedule\.done\(chat\.id\)/);
    assert.match(src('app/chat/[id].tsx'), /composerSchedule\.onDone/);
  });
  it('@everyone in a scheduled message: flagged for admins and notified like a live one', () => {
    assert.match(src('app/schedule-message.tsx'), /everyone: \(admin && mentionsEveryone\(body\)\) \|\| undefined/);
    assert.match(src('store/secure.ts'), /payload\.everyone \? \{ notify: \{ kind: 'everyone' \} \}/);
  });
  it('"Send now" goes out as a normal message stamped with the real time', () => {
    const s = src('lib/scheduledStore.ts');
    assert.match(s, /bridge\.deliver\(\{ \.\.\.m, media, createdAt: at/);
    assert.match(src('store/live.ts'), /deliver: \(m\) => \{ dispatch\(\{ type: 'ADD_MESSAGE', message: m \}\); void sendOne\(m\); \}/);
  });
  it('after a reinstall, rows only the server has are listed (and can be cancelled)', () => {
    const dto = (id: string, state: ScheduledDTO['state']): ScheduledDTO => ({ id, chatId: 'c1', messageId: `m-${id}`, sendAt: '2027-01-01T09:00:00.000Z', state, error: null, releasedAt: null });
    const r = reconcile([], [dto('s1', 'scheduled'), dto('s2', 'sending'), dto('s3', 'sent')]);
    const items = orphanItems(r.unknown, 5);
    assert.deepEqual(items.map((x) => [x.id, x.orphan, x.sendAt, x.chatId]), [['s1', true, Date.parse('2027-01-01T09:00:00.000Z'), 'c1'], ['s2', true, Date.parse('2027-01-01T09:00:00.000Z'), 'c1']]);
    assert.equal(parseScheduled(JSON.parse(JSON.stringify(items))).length, 2, 'saved and read back');
    // once known, they aren't added twice
    assert.equal(reconcile(items as ScheduledItem[], [dto('s1', 'scheduled')]).unknown.length, 0);
    assert.match(src('app/scheduled.tsx'), /item\.orphan \? t\('msgExtras\.scheduledOnServer'\)/);
  });
});

/* ------------------------------ link previews ------------------------------ */
describe('Link previews', () => {
  it('a received card must be for a link the text shows', () => {
    const card = { url: 'https://bank.example.org/login', title: 'Your bank', siteName: 'Bank' };
    assert.equal(cleanPreview(card, 'see https://evil.example.net/x'), null);
    assert.equal(cleanPreview(card, 'no link at all'), null);
    assert.ok(cleanPreview(card, 'log in: https://Bank.Example.org/login/.'));
    assert.ok(cleanPreview(card), 'the sender side (no text) is unchanged');
    assert.equal(linkInText('https://a.org/x?y=1', 'go https://a.org/x?z=2'), true, 'origin + path match');
    assert.equal(linkInText('https://a.org/x', 'go https://a.org/xy'), false);
  });
  it('an edit that removes the link drops its card', () => {
    const m: Message = { id: 'm', chatId: 'c', senderId: 'me', kind: 'text', text: 'look https://a.org/p', createdAt: 1, server: true, linkPreview: { url: 'https://a.org/p', title: 'A' } };
    assert.equal(withEdit(m, 'never mind', 2).linkPreview, undefined);
    assert.ok(withEdit(m, 'look again https://a.org/p', 2).linkPreview);
    assert.equal(previewAfterEdit(m, 'https://b.org'), undefined);
    const s0 = reducer(initialState({ live: true }), { type: 'ADD_CHAT', chat: { id: 'c', type: 'direct', avatarId: 'x', title: 'x', memberIds: ['me', 'x'], unread: 0, preview: '', time: '' }, messages: [{ ...m, server: false }] } as never);
    const s1 = reducer(s0, { type: 'EDIT', chatId: 'c', id: 'm', text: 'gone' } as never);
    assert.equal(s1.messages.c?.find((x) => x.id === 'm')?.linkPreview, undefined);
  });
  it('a card message can be translated, in the bubble’s text size', () => {
    const b = src('components/MessageBubble.tsx');
    assert.match(b, /<LinkPreviewCard[\s\S]{0,200}<TranslatedBody m=\{m\} ink=\{ink\.text\} textStyle=\{textSize\}>/);
    assert.match(src('components/LanguageBits.tsx'), /variant="message" color=\{ink\} style=\{textStyle \?\?/);
  });
});

/* ------------------------------ broadcasts ------------------------------ */
describe('Broadcast lists', () => {
  const base: BroadcastSend = { id: 'bs1', kind: 'text', text: 'hi all', at: 1, sent: {}, skipped: [], left: ['p1', 'p2', 'p3'] };
  it('each person is recorded as their copy goes out; an interrupted send is finished by sending the same text', () => {
    const s1 = withPerson(base, 'p1', 'dm-p1');
    assert.deepEqual(s1.sent, { p1: 'dm-p1' });
    assert.deepEqual(s1.left, ['p2', 'p3']);
    const s2 = withPerson(s1, 'p2', null);
    assert.deepEqual(s2.skipped, ['p2']);
    assert.equal(resumableSend([s2], { kind: 'text', text: 'hi all' }), s2);
    assert.equal(resumableSend([s2], { kind: 'text', text: 'other' }), undefined);
    const s3 = withPerson(s2, 'p3', 'dm-p3');
    assert.equal(s3.left, undefined, 'finished');
    assert.equal(resumableSend([s3], { kind: 'text', text: 'hi all' }), undefined);
  });
  it('status comes from the message database, with date and progress shown', () => {
    const s = src('app/broadcast/[id].tsx');
    assert.match(s, /copyStatuses\(s\)/);
    assert.match(s, /saved\[sendId\]\?\.\[chatId\]/);
    assert.match(s, /recordPerson\(list\.id, sid, person/);
    assert.match(s, /t\('msgExtras\.sendingProgress'/);
    assert.match(s, /fmtDate\(at, \{ day: 'numeric', month: 'short' \}\)/);
    assert.match(src('lib/storage/messageDb.ts'), /async broadcastCopies\(sendId: string, chatIds: ChatId\[\]\)/);
  });
});

/* ------------------------------ privacy items ------------------------------ */
describe('Privacy fixes', () => {
  it('a stranger’s first media in a chat not yet listed never auto-downloads', () => {
    assert.match(src('store/secure.ts'), /const request = chatOf\(m\.chatId\) \? isRequest\(m\.chatId\) : !savedNameOf\(m\.senderId\);/);
  });
  it('the photo fallback never sends the original file', () => {
    const s = src('lib/imagePrep.ts');
    const fb = s.slice(s.indexOf('export async function fallbackImage'), s.indexOf('/** "Original quality"'));
    assert.doesNotMatch(fb, /\?\? \{ uri: img\.uri/);
    assert.match(fb, /throw new Error\(t\('msgExtras\.photoCleanFailed'\)\)/);
    assert.match(fb, /ImageManipulator\.manipulate\(img\.uri\)/);
  });
  it('message reminders: cancelled on sign-out, wipe and deletes; no message text in their data; owner checked on tap', () => {
    const r = src('lib/messageReminders.ts');
    assert.match(r, /export async function cancelMessageReminders/);
    assert.doesNotMatch(r, /r: JSON\.stringify\(r\)/);
    assert.match(r, /r: JSON\.stringify\(\{ chatId: r\.chatId, messageId: r\.messageId, at: r\.at, chatTitle: r\.chatTitle, sender: r\.sender, kind: r\.kind, owner: r\.owner \}\)/);
    assert.match(r, /d\.owner !== me/);
    assert.match(r, /r\.expiresAt && r\.at >= r\.expiresAt/);
    assert.match(src('lib/accountWipe.ts'), /cancelMessageReminders\(\)/);
    const app = src('store/AppStore.tsx');
    assert.match(app, /onSignedOut: [^\n]*cancelMessageReminders\(\)/);
    assert.match(app, /dispatch\(\{ type: 'DELETE', chatId, id, forEveryone \}\);\r?\n\s*reminderHooks\.gone\(chatId, \[id\]\);/);
    assert.match(src('store/secure.ts'), /reminderHooks\.gone\(chatId, \[p\.id\]\)/);
  });
  it('incognito keyboard on the schedule, broadcast and caption fields', () => {
    for (const f of ['app/schedule-message.tsx', 'app/broadcast/[id].tsx', 'app/media-preview.tsx', 'app/video-preview.tsx']) {
      assert.match(src(f), /useIncognitoInput\(/, f);
      assert.match(src(f), /autoCorrect=\{\w+\.autoCorrect\}/, f);
    }
  });
});

/* ------------------------------ text and UI details ------------------------------ */
describe('Messaging text', () => {
  it('the security-code notice is shown in the app language (old English notices too)', () => {
    const old = { notice: 'security_code_changed' as const, noticeFor: 'asha', text: 'Asha’s security code changed. Tap to verify.' };
    assert.equal(noticeText(old, () => 'Asha'), 'Asha’s security code changed. Tap to verify.');
    setLocale('hi');
    try {
      assert.equal(noticeText(old, () => 'Asha'), 'Asha का सुरक्षा कोड बदल गया है। जाँचने के लिए टैप करें।');
      assert.equal(contactText({ name: 'Asha', phones: [] }), 'संपर्क: Asha');
      assert.match(locationText({ lat: 1, lng: 2 }), /^लोकेशन: https:\/\/www\.google\.com\/maps/);
    } finally {
      setLocale('en');
    }
    assert.equal(noticeText({ text: 'other notice' }, () => ''), 'other notice');
  });
  it('schedule errors and the sticker-pack limit are translated', () => {
    const s = src('store/secure.ts');
    assert.doesNotMatch(s, /'Files can be up to 32 MB'|'This chat can’t have scheduled messages'|'Couldn’t encrypt this message/);
    assert.doesNotMatch(src('lib/stickerStore.ts'), /`A pack holds up to/);
  });
  it('group sender line: the whole saved name in one style, "~" only for people not saved', () => {
    // a saved name stays whole, in one style (testers: "Abhishek Ranjan (Neta)" was split into "Abhishek ~ Ranjan")
    assert.deepEqual(senderLine('Abhishek Ranjan (Neta)', true), { name: 'Abhishek Ranjan (Neta)', extra: '' });
    assert.deepEqual(senderLine('HARIOM  PRAKASH', true, 'Admin'), { name: 'HARIOM PRAKASH', extra: 'Admin' });
    // not saved: "~" before their own name; the grey part is only the label and role
    assert.deepEqual(senderLine('Asha Rao', false, 'Teacher · Admin'), { name: '~ Asha Rao', extra: 'Teacher · Admin' });
  });
  it('a Spoiler button in the formatting bar; mentions use the accent colour', () => {
    assert.deepEqual(wrapSelection('a secret here', { start: 2, end: 8 }, 'spoiler'), { text: 'a ||secret|| here', selection: { start: 4, end: 10 } });
    assert.match(src('components/InputBar.tsx'), /kind: 'spoiler'/);
    assert.doesNotMatch(src('components/MessageBubble.tsx'), /rgba\(224,87,127,0\.13\)/);
  });
  it('a bad sticker pack leaves no files and says it is invalid', () => {
    const s = src('lib/stickerStore.ts');
    assert.match(s, /else try \{ f\.delete\(\); \}/);
    assert.match(s, /return 'invalid';/);
    assert.match(src('components/ChatExtras.tsx'), /state === 'invalid' \? t\('msgExtras\.invalidPack'\)/);
  });
});
