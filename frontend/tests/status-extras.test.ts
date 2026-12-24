/// <reference types="node" />
/** Text status looks, the scheduling window, and the phone-only status archive. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { cleanStatusStyle, nextAlign, STATUS_BACKGROUNDS, STATUS_FONTS, STATUS_GRADIENTS, STATUS_LOOKS, statusFontStyle, styleToSend } from '@/lib/statusStyle';
import { clampSchedule, defaultScheduleTime, scheduledLabel, scheduleProblem, sendAt, toScheduled, SCHEDULE_MAX_MS, SCHEDULE_MIN_MS } from '@/lib/statusSchedule';
import { createStatusArchive, type ArchiveFiles } from '@/lib/storage/statusArchive';
import type { SqlDb } from '@/lib/storage/catalog';
import { toStatusFeed, type StatusFeedDTO } from '@/services/api/mappers';

function sqlite(raw = new DatabaseSync(':memory:')): SqlDb {
  return {
    execAsync: async (sql) => { raw.exec(sql); },
    runAsync: async (sql, p) => { const r = raw.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => raw.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (raw.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}

describe('text status looks', () => {
  it('fonts: the handwriting face is Android’s own; unknown fonts fall back to bold', () => {
    assert.ok(STATUS_FONTS.includes('script'));
    assert.equal(statusFontStyle('script').fontFamily, 'cursive');
    assert.deepEqual(statusFontStyle('comic-sans'), statusFontStyle('bold'));
  });
  it('gradients come after the solid colours and send their first colour as the background', () => {
    assert.equal(STATUS_LOOKS.length, STATUS_BACKGROUNDS.length + STATUS_GRADIENTS.length);
    const g = STATUS_LOOKS[STATUS_BACKGROUNDS.length];
    assert.equal(g.background, g.gradient![0]);
  });
  it('only what differs from plain is sent; anything odd from the network is dropped', () => {
    assert.equal(styleToSend(STATUS_LOOKS[0], 'center'), undefined);
    assert.deepEqual(styleToSend(STATUS_LOOKS[0], 'left'), { align: 'left' });
    const g = STATUS_LOOKS[STATUS_BACKGROUNDS.length];
    assert.deepEqual(styleToSend(g, 'center'), { gradient: g.gradient });
    assert.equal(cleanStatusStyle({ gradient: ['red', '#000000'], align: 'justify' }), undefined);
    assert.deepEqual(cleanStatusStyle({ gradient: ['#111111', '#222222', '#333333'], align: 'right', extra: 1 }), { align: 'right' });
    assert.equal(cleanStatusStyle('x'), undefined);
    assert.equal(nextAlign('center'), 'left');
    assert.equal(nextAlign('right'), 'center');
  });
  it('the feed carries the style and my own clientId', () => {
    const base = { userId: 'u1', kind: 'text' as const, text: 'hi', caption: null, media: null, background: '#7C3AED', createdAt: new Date(0).toISOString(), expiresAt: new Date(86_400_000).toISOString() };
    const dto: StatusFeedDTO = {
      mine: [{ ...base, id: 's1', style: { gradient: ['#7C3AED', '#DB2777'], align: 'left' }, clientId: 'st_1', viewCount: 0, reactionCount: 0 }],
      updates: [{ user: { id: 'u2', name: 'B', username: 'b', avatarUrl: null } as never, muted: false, allViewed: false, lastAt: base.createdAt, statuses: [{ ...base, id: 's2', userId: 'u2', style: { align: 'nope' }, viewed: false, myReaction: null }] }],
    };
    const f = toStatusFeed(dto, 1000);
    assert.deepEqual(f.mine[0].style, { gradient: ['#7C3AED', '#DB2777'], align: 'left' });
    assert.equal(f.mine[0].clientId, 'st_1');
    assert.equal(f.updates[0].items![0].style, undefined, 'older / odd style → plain look');
  });
});

describe('scheduling window', () => {
  const now = new Date(2026, 11, 24, 10, 2).getTime();
  it('at least 5 minutes, at most 7 days ahead', () => {
    assert.match(scheduleProblem(now + 4 * 60_000, now)!, /5 minutes/);
    assert.equal(scheduleProblem(now + SCHEDULE_MIN_MS, now), null);
    assert.equal(scheduleProblem(now + SCHEDULE_MAX_MS, now), null);
    assert.match(scheduleProblem(now + SCHEDULE_MAX_MS + 60_000, now)!, /7 days/);
    assert.ok(scheduleProblem(Number.NaN, now));
  });
  it('suggests an hour on, on the 5 minutes; picks are kept in range', () => {
    const d = defaultScheduleTime(now);
    assert.equal(new Date(d).getMinutes() % 5, 0);
    assert.ok(d - now >= 3_600_000 && d - now < 3_600_000 + 5 * 60_000);
    assert.equal(scheduleProblem(clampSchedule(now, now), now), null);
    assert.equal(clampSchedule(now + 10 * SCHEDULE_MAX_MS, now), now + SCHEDULE_MAX_MS);
  });
  it('labels', () => {
    assert.equal(scheduledLabel(new Date(2026, 11, 24, 21, 41).getTime(), now), 'Scheduled · Today, 9:41 pm');
    assert.equal(scheduledLabel(new Date(2026, 11, 25, 8, 0).getTime(), now), 'Scheduled · Tomorrow, 8:00 am');
    assert.match(scheduledLabel(new Date(2026, 11, 28, 19, 30).getTime(), now), /^Scheduled · .*28.*, 7:30 pm$/);
  });
  it('a queued post whose time has (nearly) come goes up now', () => {
    assert.equal(sendAt(undefined, now), undefined);
    assert.equal(sendAt(now + 60_000, now), undefined);
    assert.equal(sendAt(now + 3_600_000, now), now + 3_600_000);
  });
  it('server rows → the list', () => {
    const s = toScheduled({ id: 'x', clientId: 'st_9', kind: 'image', caption: 'soon', media: { url: 'https://h/a.jpg', mimeType: 'image/jpeg' }, audience: 'close_friends', publishAt: new Date(now).toISOString(), style: { align: 'bad' } });
    assert.equal(s.publishAt, now);
    assert.equal(s.mediaUrl, 'https://h/a.jpg');
    assert.equal(s.closeFriends, true);
    assert.equal(s.style, undefined);
  });
});

describe('status archive (on this phone only)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-archive-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const abs = (rel: string) => path.join(dir, ...rel.split('/'));
  let failNext = false;
  const files: ArchiveFiles = {
    async copyIn(src, rel) {
      if (failNext) { failNext = false; throw new Error('disk full'); }
      fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
      fs.copyFileSync(src, abs(rel));
    },
    async remove(rel) { fs.rmSync(abs(rel), { force: true }); },
    uriOf: (rel) => `file://${abs(rel)}`,
  };
  const src = (name: string) => { const p = path.join(dir, name); fs.writeFileSync(p, name); return p; };

  it('keeps copies of the files, per account, newest first; scheduled ones appear at their time', async () => {
    const a = createStatusArchive(sqlite(), files);
    await a.add('me', { id: 'st_1', kind: 'text', at: 1000, text: 'hello', background: '#7C3AED', font: 'script', style: { align: 'left' } });
    const photo = src('cam.jpg');
    const e = await a.add('me', { id: 'st_2', kind: 'image', at: 2000, caption: 'sea', mediaMime: 'image/jpeg' }, { media: photo });
    await a.add('me', { id: 'st_3', kind: 'video', at: 9000, mediaMime: 'video/mp4', music: { mimeType: 'audio/mpeg', title: 'Song', startSec: 3, durationSec: 15 } }, { media: src('v.mp4'), overlay: src('l.png'), music: src('s.mp3') });
    await a.add('other', { id: 'st_x', kind: 'text', at: 1500, text: 'not mine' });
    fs.rmSync(photo); // the original (a cache file) goes away; the archive keeps its own copy
    assert.ok(fs.existsSync(abs(e.media!.path)));
    assert.deepEqual((await a.list('me', 5000)).map((x) => x.id), ['st_2', 'st_1']);
    assert.equal((await a.list('me', 5000))[1].font, 'script');
    assert.deepEqual((await a.list('me', 10_000)).map((x) => x.id), ['st_3', 'st_2', 'st_1']);
    assert.equal(await a.count('other', 10_000), 1);
    // rescheduled later: hidden again until then
    await a.setAt('me', 'st_3', 20_000);
    assert.equal(await a.count('me', 10_000), 2);
    const v = await a.get('me', 'st_3');
    assert.equal(v!.at, 20_000);
    assert.ok(v!.overlay && v!.music && fs.existsSync(abs(v!.music.path)));
    // delete one: its files go too
    assert.equal(await a.remove('me', 'st_3'), true);
    assert.ok(!fs.existsSync(abs(v!.media!.path)) && !fs.existsSync(abs(v!.overlay!.path)) && !fs.existsSync(abs(v!.music!.path)));
    assert.equal(await a.remove('me', 'st_3'), false);
    // delete all: only this account's
    assert.equal(await a.clear('me'), 2);
    assert.ok(!fs.existsSync(abs(e.media!.path)));
    assert.equal(await a.count('me', 1e15), 0);
    assert.equal(await a.count('other', 1e15), 1);
  });

  it('a failed copy keeps nothing half-saved', async () => {
    const a = createStatusArchive(sqlite(), files);
    failNext = false;
    const media = src('ok.mp4');
    // the second copy (overlay) fails → the first is removed again
    let calls = 0;
    const flaky: ArchiveFiles = { ...files, copyIn: async (s, rel) => { if (calls++ === 1) throw new Error('disk full'); return files.copyIn(s, rel); } };
    const b = createStatusArchive(sqlite(), flaky);
    await assert.rejects(b.add('me', { id: 'st_f', kind: 'video', at: 1, mediaMime: 'video/mp4' }, { media, overlay: src('o.png') }));
    assert.ok(!fs.existsSync(abs('StatusArchive/st_f.mp4')));
    assert.equal(await b.count('me', 10), 0);
    assert.equal(await a.count('me', 10), 0);
  });
});
