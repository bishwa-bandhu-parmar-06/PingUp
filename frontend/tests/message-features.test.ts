import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { SqlDb } from '../src/lib/storage/catalog';
import { createMessageDb } from '../src/lib/storage/messageDb';
import { parsePayload } from '../src/lib/e2ee/protocol';
import type { Message } from '../src/data/types';
import { mentionsEveryone, parseFormatted, plainPreview, wrapSelection, type FmtRun } from '../src/lib/textFormat';
import { applyKeep, countdown, editVersions, mayUnkeep, reminderChoices, slowModeWait, validReminderTime, withEdit, MAX_EDIT_VERSIONS } from '../src/lib/messageExtras';

const styled = (runs: FmtRun[]) => runs.map((r) => {
  const f = [r.bold && 'b', r.italic && 'i', r.strike && 's', r.code && 'c', r.mono && 'm', r.spoiler && `p${r.spoiler}`].filter(Boolean).join('');
  return f ? `[${f}:${r.text}]` : r.text;
}).join('');
const fmt = (t: string) => styled(parseFormatted(t));

describe('text formatting', () => {
  test('basic markers', () => {
    assert.equal(fmt('*bold* _it_ ~gone~ `x = 1` ||secret||'), '[b:bold] [i:it] [s:gone] [c:x = 1] [p1:secret]');
    assert.equal(fmt('```\nconst a = *b*\n```'), '[m:\nconst a = *b*\n]');
  });
  test('plain text stays one run', () => {
    assert.deepEqual(parseFormatted('hello there'), [{ text: 'hello there' }]);
    assert.deepEqual(parseFormatted(''), [{ text: '' }]);
  });
  test('only at word boundaries', () => {
    assert.equal(fmt('2*3*4'), '2*3*4');
    assert.equal(fmt('snake_case_name'), 'snake_case_name');
    assert.equal(fmt('a * b * c'), 'a * b * c');
    assert.equal(fmt('* not*'), '* not*');
    assert.equal(fmt('*not *'), '*not *');
    assert.equal(fmt('**double**'), '**double**');
    assert.equal(fmt('(*yes*)'), '([b:yes])');
    assert.equal(fmt('*yes*, ok'), '[b:yes], ok');
  });
  test('nesting, and crossing markers never break', () => {
    assert.equal(fmt('*bold _both_*'), '[b:bold ][bi:both]');
    assert.equal(fmt('_a *b_ c*'), '[i:a *b] c*');
    assert.equal(fmt('*a *b* c*'), '[b:a *b] c*');
    assert.equal(fmt('||one|| and ||two||'), '[p1:one] and [p2:two]');
  });
  test('never across lines', () => {
    assert.equal(fmt('*start\nend*'), '*start\nend*');
  });
  test('links, e-mails and mentions keep working', () => {
    assert.equal(fmt('https://x.com/a_b_c_d'), 'https://x.com/a_b_c_d');
    assert.equal(fmt('see https://x.com/*a*/b'), 'see https://x.com/*a*/b');
    assert.equal(fmt('*https://x.com*'), '[b:https://x.com]');
    assert.equal(fmt('mail first_last@ex.com now'), 'mail first_last@ex.com now');
    assert.equal(fmt('hi @rohan_k_ok'), 'hi @rohan_k_ok');
    assert.equal(fmt('_@rohan_'), '[i:@rohan]');
  });
  test('code is never formatted inside', () => {
    assert.equal(fmt('`*a*` *b*'), '[c:*a*] [b:b]');
  });
  test('preview strips markers and hides spoilers', () => {
    assert.equal(plainPreview('*Hi* _there_ ||the end||'), 'Hi there ▒▒▒');
    assert.equal(plainPreview('2*3*4'), '2*3*4');
    assert.equal(plainPreview('no markers'), 'no markers');
  });
  test('composer wraps and unwraps the selection', () => {
    assert.deepEqual(wrapSelection('say hello now', { start: 4, end: 9 }, 'bold'), { text: 'say *hello* now', selection: { start: 5, end: 10 } });
    assert.deepEqual(wrapSelection('say *hello* now', { start: 5, end: 10 }, 'bold'), { text: 'say hello now', selection: { start: 4, end: 9 } });
    assert.deepEqual(wrapSelection('say *hello* now', { start: 4, end: 11 }, 'bold'), { text: 'say hello now', selection: { start: 4, end: 9 } });
    assert.equal(wrapSelection('a b ', { start: 2, end: 4 }, 'italic').text, 'a _b_ ');
    assert.equal(wrapSelection('x', { start: 0, end: 1 }, 'mono').text, '```x```');
    assert.deepEqual(wrapSelection('abc', { start: 1, end: 1 }, 'bold'), { text: 'abc', selection: { start: 1, end: 1 } });
  });
  test('@everyone', () => {
    assert.equal(mentionsEveryone('Hey @everyone, meeting at 5'), true);
    assert.equal(mentionsEveryone('@Everyone'), true);
    assert.equal(mentionsEveryone('me@everyone.com'), false);
    assert.equal(mentionsEveryone('@everyones'), false);
    assert.equal(mentionsEveryone('`@everyone`'), false);
    assert.equal(mentionsEveryone(undefined), false);
  });
});

const msg = (over: Partial<Message> = {}): Message => ({ id: 'm1', chatId: 'c1', senderId: 'u1', kind: 'text', text: 'v1', createdAt: 1000, ...over });

describe('edit history', () => {
  test('keeps earlier versions, newest first in the list', () => {
    const a = withEdit(msg(), 'v2', 2000);
    const b = withEdit(a, 'v3', 3000);
    assert.equal(b.text, 'v3');
    assert.equal(b.edited, true);
    assert.deepEqual(b.editHistory, [{ text: 'v1', at: 1000 }, { text: 'v2', at: 2000 }]);
    assert.deepEqual(editVersions(b).map((v) => v.text), ['v3', 'v2', 'v1']);
    assert.equal(withEdit(b, 'v3', 4000), b, 'same text: no new version');
  });
  test('captions, and the history is capped', () => {
    const p = withEdit(msg({ kind: 'image', text: undefined, caption: 'a' }), 'b', 2);
    assert.equal(p.caption, 'b');
    let m = msg();
    for (let i = 0; i < MAX_EDIT_VERSIONS + 5; i++) m = withEdit(m, `t${i}`, 2000 + i);
    assert.equal(m.editHistory!.length, MAX_EDIT_VERSIONS);
  });
});

describe('keep in chat', () => {
  test('keeping removes the expiry; un-keeping puts it back', () => {
    const m = msg({ expiresAt: 9000 });
    const kept = applyKeep(m, 'u2', true, 5000)!;
    assert.equal(kept.expiresAt, undefined);
    assert.deepEqual(kept.kept, { by: 'u2', at: 5000, expiresAt: 9000 });
    assert.equal(applyKeep(kept, 'u3', true, 6000), null, 'already kept');
    const back = applyKeep(kept, 'u2', false, 7000)!;
    assert.equal(back.expiresAt, 9000);
    assert.equal(back.kept, undefined);
    assert.equal(applyKeep(msg(), 'u2', true, 1), null, 'not a disappearing message');
    assert.equal(applyKeep(msg({ expiresAt: 5, deleted: true }), 'u2', true, 1), null);
  });
  test('who may un-keep', () => {
    const kept = { kept: { by: 'u2', at: 1, expiresAt: 2 } };
    assert.equal(mayUnkeep(kept, 'u2', false), true);
    assert.equal(mayUnkeep(kept, 'u3', false), false);
    assert.equal(mayUnkeep(kept, 'u3', true), true);
    assert.equal(mayUnkeep({}, 'u2', true), false);
  });
});

describe('reminders and slow mode', () => {
  test('reminder choices', () => {
    const morning = new Date(2026, 11, 24, 10, 0).getTime();
    const c = reminderChoices(morning);
    assert.deepEqual(c.map((x) => x.key), ['hour', 'tonight', 'morning']);
    assert.equal(new Date(c[1].at).getHours(), 20);
    assert.equal(new Date(c[2].at).getDate(), 25);
    assert.equal(new Date(c[2].at).getHours(), 9);
    const late = new Date(2026, 11, 24, 19, 30).getTime();
    assert.deepEqual(reminderChoices(late).map((x) => x.key), ['hour', 'morning']);
    assert.equal(validReminderTime(late + 30_000, late), false);
    assert.equal(validReminderTime(late + 3_600_000, late), true);
  });
  test('slow mode wait', () => {
    assert.equal(slowModeWait(0, 1000, 2000), 0);
    assert.equal(slowModeWait(30, undefined, 2000), 0);
    assert.equal(slowModeWait(30, 1000, 2000), 29);
    assert.equal(slowModeWait(30, 1000, 31_000), 0);
    assert.equal(countdown(65), '1:05');
  });
});

function sqlite(): SqlDb {
  const db = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }; },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}

describe('kept messages and edit history on the phone', () => {
  test('a kept message survives the purge, an unkept one goes; both survive a backup round trip', async () => {
    let now = 10_000;
    const db = createMessageDb(sqlite(), () => now);
    db.setOwner('me1');
    const a = msg({ id: 'a', expiresAt: 20_000, status: 'read' });
    const b = applyKeep(withEdit(msg({ id: 'b', expiresAt: 20_000, status: 'read' }), 'v2', 11_000), 'u2', true, 12_000)!;
    await db.upsert([a, b]);
    now = 30_000;
    const gone = await db.purgeExpired();
    assert.deepEqual(gone.map((g) => g.id), ['a']);
    assert.deepEqual((await db.kept('c1')).map((m) => m.id), ['b']);
    const exported = await db.exportOwner('me1');
    const fresh = createMessageDb(sqlite(), () => now);
    fresh.setOwner('me1');
    await fresh.importOwner('me1', exported);
    const back = await fresh.get('c1', 'b');
    assert.deepEqual(back?.kept, { by: 'u2', at: 12_000, expiresAt: 20_000 });
    assert.deepEqual(back?.editHistory, [{ text: 'v1', at: 1000 }]);
    // unkept after its time: the next purge removes it
    await fresh.upsert([applyKeep(back!, 'u2', false, 31_000)!]);
    assert.deepEqual((await fresh.purgeExpired()).map((g) => g.id), ['b']);
  });
});

describe('encrypted payloads for the new features', () => {
  test('keep control, private-reply quote and @everyone are parsed strictly', () => {
    assert.deepEqual(parsePayload(JSON.stringify({ t: 'keep', chatId: 'c1', id: 'm1', keep: true })), { t: 'keep', chatId: 'c1', id: 'm1', keep: true });
    assert.equal(parsePayload(JSON.stringify({ t: 'keep', chatId: 'c1', id: 'm1', keep: 'yes' })), null);
    const base = { t: 'msg', chatId: 'c1', id: 'm1', kind: 'text', at: 1, text: 'hi' };
    const q = parsePayload(JSON.stringify({ ...base, replyTo: { id: 'g1', senderId: 'u1', text: 'x', kind: 'text', fromChat: 'grp1', fromTitle: 'Trip', extra: 'no' } }));
    assert.deepEqual(q && q.t === 'msg' ? q.replyTo : null, { id: 'g1', senderId: 'u1', text: 'x', kind: 'text', fromChat: 'grp1', fromTitle: 'Trip' });
    assert.equal(parsePayload(JSON.stringify({ ...base, replyTo: { id: 'g1', senderId: 'u1', text: 'x', kind: 'text', fromChat: 'bad id!' } })), null);
    assert.ok(parsePayload(JSON.stringify({ ...base, everyone: true })));
    assert.equal(parsePayload(JSON.stringify({ ...base, everyone: 1 })), null);
  });
});
