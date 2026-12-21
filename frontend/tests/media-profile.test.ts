/// <reference types="node" />
/** Photo sizing, albums, document badges, profile-photo registry and the About list. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { clearLivePeople, getPerson, peopleVersion, registerPeople, subscribePeople } from '../src/data/people';
import type { Message } from '../src/data/types';
import { aboutRows, ABOUT_PRESETS } from '../src/lib/aboutList';
import { albumTiles, AVATAR, fitWithin, keepAsIs, STANDARD } from '../src/lib/imageSize';
import { ALBUM_GROUP_WINDOW_MS, docBadge, docExt, groupAlbums, MIN_ALBUM, shortFileName } from '../src/lib/mediaLayout';
import { initialState, reducer } from '../src/store/reducer';

describe('photo sizing before encrypt + upload', () => {
  test('long side capped at 1600 (standard), aspect kept, never upscaled', () => {
    assert.deepEqual(fitWithin(4000, 3000, STANDARD.maxSide), { width: 1600, height: 1200, resized: true });
    assert.deepEqual(fitWithin(3000, 4000, STANDARD.maxSide), { width: 1200, height: 1600, resized: true });
    assert.deepEqual(fitWithin(800, 600, STANDARD.maxSide), { width: 800, height: 600, resized: false });
    assert.deepEqual(fitWithin(9000, 100, STANDARD.maxSide), { width: 1600, height: 18, resized: true });
    assert.equal(fitWithin(0, 0, 1600).resized, false, 'unknown size: left to the manipulator');
    assert.equal(STANDARD.quality, 0.78);
    assert.equal(fitWithin(3024, 3024, AVATAR.maxSide).width, 640);
    assert.ok(keepAsIs('image/gif') && !keepAsIs('image/jpeg'));
  });
});

describe('albums', () => {
  let t = 1_000_000;
  const photo = (id: string, extra: Partial<Message> = {}): Message =>
    ({ id, chatId: 'c', senderId: 'me', kind: 'image', createdAt: (t += 1000), media: { mimeType: 'image/jpeg' }, ...extra }) as Message;
  const text = (id: string): Message => ({ id, chatId: 'c', senderId: 'me', kind: 'text', text: 'hi', createdAt: (t += 1000) }) as Message;
  const shape = (rows: ReturnType<typeof groupAlbums>) => rows.map((r) => (r.album ? r.album.map((m) => m.id).join('+') : r.message.id));

  const four = (p: string, extra: Partial<Message> = {}) => [1, 2, 3, 4].map((i) => photo(`${p}${i}`, extra));

  test('4+ photos sent one by one within 10 minutes become one album; 7 shows "+3"', () => {
    assert.equal(MIN_ALBUM, 4);
    const seven = [1, 2, 3, 4, 5, 6, 7].map((i) => photo(`p${i}`));
    // each one a few minutes after the last (still inside the window)
    seven.forEach((m, i) => { m.createdAt = 5_000_000 + i * 4 * 60_000; });
    const rows = groupAlbums(seven);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].album?.length, 7);
    assert.deepEqual(albumTiles(rows[0].album!.length), { shown: 4, more: 3 });
  });
  test('1–3 photos stay single bubbles', () => {
    assert.deepEqual(shape(groupAlbums([photo('a'), photo('b'), photo('c'), text('t'), photo('d')])), ['a', 'b', 'c', 't', 'd']);
    assert.deepEqual(shape(groupAlbums([...four('a'), text('t')])), ['a1+a2+a3+a4', 't']);
  });
  test('a gap over 10 minutes splits the run', () => {
    const run = [...four('a'), ...four('b')];
    run.forEach((m, i) => { m.createdAt = 9_000_000 + i * 1000; });
    for (let i = 4; i < 8; i++) run[i].createdAt += ALBUM_GROUP_WINDOW_MS; // b1 is 10 min + 1 s after a4
    assert.deepEqual(shape(groupAlbums(run)), ['a1+a2+a3+a4', 'b1+b2+b3+b4']);
    run[4].createdAt = run[3].createdAt + ALBUM_GROUP_WINDOW_MS; // exactly 10 min still joins
    run.slice(5).forEach((m, i) => { m.createdAt = run[4].createdAt + (i + 1) * 1000; });
    assert.deepEqual(shape(groupAlbums(run)).length, 1);
  });
  test('text, another sender, a caption, a call, a reply, a forward or a new day break the album', () => {
    const a = four('a');
    assert.deepEqual(shape(groupAlbums([a[0], a[1], text('t'), a[2], a[3]])), ['a1', 'a2', 't', 'a3', 'a4']);
    assert.deepEqual(shape(groupAlbums([...four('x'), ...four('y', { senderId: 'u1' })])), ['x1+x2+x3+x4', 'y1+y2+y3+y4']);
    assert.deepEqual(shape(groupAlbums([photo('a'), photo('b'), photo('c', { caption: 'hi' }), photo('d'), photo('e')])), ['a', 'b', 'c', 'd', 'e']);
    const call = { id: 'call', chatId: 'c', senderId: 'me', kind: 'call', createdAt: (t += 1000) } as Message;
    assert.deepEqual(shape(groupAlbums([photo('a'), photo('b'), call, photo('c'), photo('d')])).length, 5);
    assert.deepEqual(shape(groupAlbums([...four('r').slice(0, 3), photo('r4', { replyTo: { id: 'z', senderId: 'u1', text: 'q', kind: 'text' } })])).length, 4);
    assert.deepEqual(shape(groupAlbums([...four('f').slice(0, 3), photo('f4', { forwarded: true })])).length, 4);
    assert.deepEqual(shape(groupAlbums([photo('a'), photo('b'), photo('c', { dayLabel: 'Today' }), photo('d')])).length, 4);
    assert.deepEqual(shape(groupAlbums([photo('a'), photo('b', { deleted: true }), photo('c'), photo('d')])).length, 4);
  });
  test('a reaction keeps the photo in its album (it shows on the tile)', () => {
    const a = four('a');
    a[1] = { ...a[1], reactions: [{ emoji: '👍', count: 1 }] } as Message;
    assert.deepEqual(shape(groupAlbums(a)), ['a1+a2+a3+a4']);
  });
  test('grid: "+N" on the 4th tile counts the photos not shown', () => {
    assert.deepEqual(albumTiles(4), { shown: 4, more: 0 });
    assert.deepEqual(albumTiles(5), { shown: 4, more: 1 });
    assert.deepEqual(albumTiles(9), { shown: 4, more: 5 });
  });
});

describe('document bubble', () => {
  test('type badge from the name or the MIME type', () => {
    assert.equal(docBadge('Q3 report.pdf').label, 'PDF');
    assert.equal(docBadge('budget.XLSX').label, 'XLSX');
    assert.equal(docBadge('notes', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').label, 'DOCX');
    assert.equal(docBadge('deck.pptx').color, docBadge('old.ppt').color);
    assert.equal(docBadge('photos.zip').label, 'ZIP');
    assert.equal(docBadge('readme.txt').label, 'TXT');
    assert.equal(docExt(undefined, 'application/x-unknown'), '');
    assert.equal(docBadge(undefined, 'application/x-unknown').label, 'FILE');
  });
  test('long names keep their extension', () => {
    const s = shortFileName('Quarterly business review final version 2 (approved).pdf', 30);
    assert.ok(s.length <= 30 && s.endsWith('.pdf') && s.includes('…'), s);
    assert.equal(shortFileName('short.pdf'), 'short.pdf');
  });
});

describe('profile photo', () => {
  test('a new photo URL notifies avatars; the same one does not', () => {
    clearLivePeople();
    let calls = 0;
    const off = subscribePeople(() => calls++);
    const v = peopleVersion();
    registerPeople([{ id: 'u1', name: 'Asha', avatarUrl: 'https://res.cloudinary.com/x/image/upload/avatar/u1/a.jpg' }]);
    registerPeople([{ id: 'u1', name: 'Asha' }]);
    registerPeople([{ id: 'u1', avatarUrl: 'https://res.cloudinary.com/x/image/upload/avatar/u1/a.jpg' }]);
    assert.equal(calls, 1);
    assert.ok(peopleVersion() > v);
    assert.equal(getPerson('u1').avatarUrl, 'https://res.cloudinary.com/x/image/upload/avatar/u1/a.jpg', 'kept across partial updates');
    registerPeople([{ id: 'u1', avatarUrl: null }]);
    assert.equal(calls, 2, 'removed photo repaints too');
    off();
    clearLivePeople();
  });
  test('SET_AVATAR keeps name/about; SET_PROFILE keeps the photo', () => {
    let s = reducer(initialState({ live: true }), { type: 'SET_PROFILE', name: 'Ravi', about: 'Busy' });
    s = reducer(s, { type: 'SET_AVATAR', url: 'https://x/avatar/me.jpg' });
    s = reducer(s, { type: 'SET_PROFILE', name: 'Ravi K', about: 'At work' });
    assert.deepEqual(s.profile, { name: 'Ravi K', about: 'At work', avatarUrl: 'https://x/avatar/me.jpg' });
  });
});

describe('About list', () => {
  const h = (id: string, text: string, usedAt: string) => ({ id, text, usedAt });
  test('history newest first, then unused presets; duplicates collapse; current is marked', () => {
    const rows = aboutRows([h('1', 'Busy', '2026-01-01'), h('2', 'Coding 🚀', '2026-03-01'), h('3', 'busy ', '2026-02-01')], 'coding 🚀');
    assert.deepEqual(rows.slice(0, 2).map((r) => [r.text, r.historyId, r.current]), [['Coding 🚀', '2', true], ['busy', '3', false]]);
    assert.equal(rows.filter((r) => r.text.toLowerCase() === 'busy').length, 1, 'preset "Busy" not repeated');
    assert.ok(rows.some((r) => r.text === 'Battery about to die' && !r.historyId));
    assert.equal(rows.length, 2 + ABOUT_PRESETS.length - 1);
  });
  test('no history: just the presets, the current one checked', () => {
    const rows = aboutRows([], 'Available');
    assert.deepEqual(rows.map((r) => r.text), [...ABOUT_PRESETS]);
    assert.equal(rows.find((r) => r.current)?.text, 'Available');
  });
});

describe('media transfers (the loader never outlives the work)', () => {
  test('start → progress → end; ✕ calls cancel; listeners notified', async () => {
    const { transfers, withTimeout } = await import('../src/lib/transfers');
    let n = 0;
    const off = transfers.subscribe(() => n++);
    let cancelled = false;
    transfers.start('x', { cancel: () => { cancelled = true; } });
    assert.equal(transfers.get('x')?.progress, undefined, 'indeterminate first');
    transfers.progress('x', 0.5);
    transfers.progress('x', 0.505); // under 2%: no repaint
    assert.equal(transfers.get('x')?.progress, 0.5);
    transfers.progress('x', 7);
    assert.equal(transfers.get('x')?.progress, 1, 'clamped');
    transfers.cancel('x');
    assert.ok(cancelled);
    transfers.end('x');
    assert.equal(transfers.get('x'), undefined);
    transfers.progress('x', 0.9); // after the end: ignored
    assert.equal(transfers.get('x'), undefined);
    assert.equal(n, 4);
    off();
    await assert.rejects(withTimeout(new Promise(() => {}), 20, 'read_timeout'), /read_timeout/);
    assert.equal(await withTimeout(Promise.resolve(3), 50), 3);
  });
});

describe('photo viewer helpers', () => {
  test('time label: just now, today, yesterday', async () => {
    const { viewerTime } = await import('../src/services/api/mappers');
    const now = new Date(2026, 11, 20, 18, 0).getTime();
    assert.equal(viewerTime(now - 20_000, now), 'Just now');
    assert.match(viewerTime(new Date(2026, 11, 20, 17, 42).getTime(), now), /^Today, 5:42 pm$/i);
    assert.match(viewerTime(new Date(2026, 11, 19, 20, 10).getTime(), now), /^Yesterday, 8:10 pm$/i);
  });
  test('centred square crop and clockwise quarter turns', async () => {
    const { centerSquare, rotateCw } = await import('../src/lib/imageSize');
    assert.deepEqual(centerSquare(4000, 3000), { originX: 500, originY: 0, width: 3000, height: 3000 });
    assert.deepEqual(centerSquare(1080, 1920), { originX: 0, originY: 420, width: 1080, height: 1080 });
    assert.deepEqual([0, 90, 180, 270].map(rotateCw), [90, 180, 270, 0]);
  });
  test('group icon from the server reaches the avatar registry', async () => {
    const { toGroupAvatar } = await import('../src/services/api/mappers');
    assert.equal(toGroupAvatar({ id: 'g1', title: 'Trip', avatarUrl: 'https://x/avatar/u/a.jpg' }).avatarUrl, 'https://x/avatar/u/a.jpg');
    assert.equal('avatarUrl' in toGroupAvatar({ id: 'g1', title: 'Trip' }), false, 'unknown → keep what we had');
  });
});
