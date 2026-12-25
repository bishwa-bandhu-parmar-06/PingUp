/// <reference types="node" />
/** Two-step PIN rules, home-screen widget snapshot, Share → PingUp planning, Drive backup rules, share plugin. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createRequire } from 'node:module';
import {
  newPinProblem, parseReminder, reminderDue, reminderPassed, reminderSnoozed, reminderStart, REMINDER_STEPS_MS, twoStepFromError, waitLeft, weakTwoStepPin,
} from '@/lib/twoStepCore';
import { buildWidgetSnapshot, createWidgetPusher, initialOf, type WidgetChat } from '@/lib/widgetCore';
import { classifyShared, planShare, sharedText, shareLabel, SHARE_MAX_BYTES } from '@/lib/share/shareCore';
import {
  driveFileName, driveFilesToPrune, driveUploadDue, emailFromIdToken, ownDriveBackups, parseDriveSettings, DEFAULT_DRIVE, type DriveFile,
} from '@/lib/backup/driveCore';

const DAY = 86_400_000;

describe('two-step PIN rules', () => {
  it('refuses weak and mismatched PINs', () => {
    for (const p of ['000000', '123456', '654321', '345678', '987654']) assert.equal(weakTwoStepPin(p), true, p);
    for (const p of ['482915', '120934', '111112']) assert.equal(weakTwoStepPin(p), false, p);
    assert.equal(newPinProblem('12345', '12345'), 'Enter 6 digits');
    assert.equal(newPinProblem('12a456', '12a456'), 'Enter 6 digits');
    assert.match(newPinProblem('111111', '111111') ?? '', /harder/);
    assert.match(newPinProblem('482915', '482916') ?? '', /match/);
    assert.equal(newPinProblem('482915', '482915'), null);
  });
  it('reads the sign-in challenge only from two_step_required', () => {
    assert.equal(twoStepFromError({ code: 'invalid_credentials' }), null);
    assert.equal(twoStepFromError({ code: 'two_step_required', details: {} }), null);
    assert.deepEqual(twoStepFromError({ code: 'two_step_required', details: { challengeToken: 't', recoveryEmail: 'a***@x.com', resetAvailableAt: 5 } }),
      { challengeToken: 't', recoveryEmail: 'a***@x.com', resetAvailableAt: null });
  });
  it('reminds after 3 days, then 1 week, 2 weeks, monthly; Not now = a day later', () => {
    const t0 = 1_000_000;
    let s = reminderStart(t0);
    assert.equal(s.dueAt, t0 + 3 * DAY);
    assert.equal(reminderDue(s, t0 + 3 * DAY - 1), false);
    assert.equal(reminderDue(s, t0 + 3 * DAY), true);
    s = reminderPassed(s, t0);
    assert.equal(s.dueAt - t0, 7 * DAY);
    s = reminderSnoozed(s, t0);
    assert.equal(s.dueAt - t0, DAY);
    assert.equal(s.step, 1);
    for (let i = 0; i < 6; i++) s = reminderPassed(s, t0);
    assert.equal(s.dueAt - t0, REMINDER_STEPS_MS[REMINDER_STEPS_MS.length - 1]);
    assert.equal(reminderDue(null, t0), false);
  });
  it('parses stored reminders defensively', () => {
    assert.equal(parseReminder(null), null);
    assert.equal(parseReminder('{bad'), null);
    assert.equal(parseReminder('{"step":"1","dueAt":5}'), null);
    assert.deepEqual(parseReminder('{"step":99,"dueAt":5}'), { step: REMINDER_STEPS_MS.length - 1, dueAt: 5 });
  });
  it('words the Forgot PIN wait', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    assert.equal(waitLeft('2026-01-07T12:00:00Z', now), 'in 6 days');
    assert.equal(waitLeft('2026-01-01T02:30:00Z', now), 'in 3 hours');
    assert.equal(waitLeft('2025-12-31T00:00:00Z', now), 'now');
  });
});

describe('home-screen widget snapshot', () => {
  const chats: WidgetChat[] = [
    { id: 'a', title: 'Asha', unread: 2, lastActivity: 10 },
    { id: 'secret', title: 'Hidden', unread: 9, lastActivity: 50 },
    { id: 'arch', title: 'Archived', unread: 4, archived: true, lastActivity: 60 },
    { id: 'left', title: 'Old group', unread: 1, left: true, lastActivity: 70 },
    { id: 'b', title: 'Bikram', unread: 0, lastActivity: 40 },
    { id: 'c', title: '  ', unread: 1, lastActivity: 30 },
    { id: 'd', title: 'Devi', unread: 0, markedUnread: true, lastActivity: 20 },
    { id: 'e', title: 'Esha', unread: 0, lastActivity: 5 },
    { id: 'bad id!', title: 'Injected', unread: 3, lastActivity: 99 },
  ];
  const locked = new Set(['secret']);
  it('shows unread chats first, at most 4, never locked / archived / left ones, and no message text', () => {
    const s = buildWidgetSnapshot(chats, { locked, appLockOn: false, signedIn: true });
    assert.equal(s.mode, 'list');
    if (s.mode !== 'list') return;
    assert.equal(s.total, 3);
    assert.deepEqual(s.chats.map((c) => c.id), ['c', 'd', 'a', 'b']);
    assert.deepEqual(s.chats[0], { id: 'c', initial: 'C', name: 'Chat', unread: 1 });
    const json = JSON.stringify(s);
    for (const bad of ['Hidden', 'Archived', 'Old group', 'Injected', 'preview']) assert.equal(json.includes(bad), false, bad);
  });
  it('App lock on: only the total; signed out: empty', () => {
    assert.deepEqual(buildWidgetSnapshot(chats, { locked, appLockOn: true, signedIn: true }), { v: 1, mode: 'total', total: 3, skip: ['arch'] });
    assert.deepEqual(buildWidgetSnapshot(chats, { locked, appLockOn: false, signedIn: false }), { v: 1, mode: 'empty' });
  });
  it('initials handle emoji and blanks', () => {
    assert.equal(initialOf('  émile'), 'É');
    assert.equal(initialOf('😀 fun'), '😀');
    assert.equal(initialOf(''), '#');
  });
  it('debounces and skips unchanged snapshots', () => {
    const pushed: string[] = [];
    const queue: (() => void)[] = [];
    const timers = { set: ((fn: () => void) => { queue.push(fn); return queue.length as unknown as ReturnType<typeof setTimeout>; }) as unknown as typeof setTimeout, clear: (() => { queue.length = 0; }) as unknown as typeof clearTimeout };
    const p = createWidgetPusher((j) => pushed.push(j), 1000, timers);
    p.update({ v: 1, mode: 'total', total: 1 });
    p.update({ v: 1, mode: 'total', total: 2 });
    assert.equal(queue.length, 1);
    queue.shift()!();
    assert.deepEqual(pushed.map((j) => JSON.parse(j).total), [2]);
    p.update({ v: 1, mode: 'total', total: 2 });
    queue.shift()!();
    assert.equal(pushed.length, 1);
    p.reset();
    p.update({ v: 1, mode: 'total', total: 2 });
    queue.shift()!();
    assert.equal(pushed.length, 2);
  });
});

describe('Share → PingUp', () => {
  const f = (mimeType: string, size = 1000, uri = 'file:///data/cache/share-in/x/0_a') => ({ uri, name: 'a', mimeType, size });
  it('sends every kind of file except apps and programs, within 32 MB', () => {
    assert.equal(classifyShared(f('image/jpeg'))?.kind, 'image');
    assert.equal(classifyShared(f('video/mp4'))?.kind, 'video');
    assert.equal(classifyShared(f('audio/mpeg'))?.kind, 'document');
    assert.equal(classifyShared(f('application/pdf'))?.kind, 'document');
    // any other file goes as a document: contacts, spreadsheets, archives, unknown types
    for (const m of ['image/svg+xml', 'text/x-vcard', 'text/csv', 'application/vnd.ms-excel', 'application/vnd.rar', 'application/epub+zip', 'application/octet-stream', 'video/x-msvideo', '', 'bad type']) {
      assert.equal(classifyShared(f(m))?.kind, 'document', m);
    }
    assert.equal(classifyShared(f('image/jpg'))?.mimeType, 'image/jpeg');
    assert.equal(classifyShared(f('image/jpg'))?.kind, 'image');
    assert.equal(classifyShared(f(''))?.mimeType, 'application/octet-stream');
    // apps and programs never, by type or by name
    assert.equal(classifyShared(f('application/vnd.android.package-archive')), null);
    for (const name of ['game.apk', 'setup.EXE', 'run.sh', 'photo.jpg.bat', 'a.apk ']) assert.equal(classifyShared({ ...f('application/octet-stream'), name }), null, name);
    assert.equal(classifyShared(f('application/x-msdownload')), null);
    assert.equal(classifyShared(f('image/png', SHARE_MAX_BYTES + 1)), null);
    assert.equal(classifyShared(f('image/png', 0)), null);
    assert.equal(classifyShared(f('image/png', 10, 'content://evil/x')), null);
  });
  it('joins subject and text, and plans the send', () => {
    assert.equal(sharedText({ subject: 'Title', text: 'https://x.y' }), 'Title\nhttps://x.y');
    assert.equal(sharedText({ subject: 'https://x.y', text: 'see https://x.y' }), 'see https://x.y');
    const p = planShare({ id: 'i', text: 'hi', files: [f('image/jpeg'), f('application/x-sh')], skipped: [{ name: 'big', reason: 'size' }] });
    assert.equal(p.items.length, 1);
    assert.equal(p.rejected, 2);
    assert.equal(shareLabel(p), 'Photo');
    assert.equal(shareLabel(planShare({ id: 'i', text: 'hi', files: [], skipped: [] })), 'Text');
  });
});

describe('Google Drive backup rules', () => {
  const tag = 'a'.repeat(32);
  const file = (at: number, owner = tag): DriveFile => ({ id: `id${at}`, name: driveFileName(owner, at), appProperties: { owner, createdAt: String(at) } });
  it('is due by frequency, only when linked and (if asked) on Wi-Fi', () => {
    const s = { ...DEFAULT_DRIVE, frequency: 'daily' as const, wifiOnly: true, lastUploadAt: 0 };
    assert.equal(driveUploadDue(s, { now: DAY, linked: true, onWifi: true }), true);
    assert.equal(driveUploadDue(s, { now: DAY, linked: true, onWifi: false }), false);
    assert.equal(driveUploadDue({ ...s, wifiOnly: false }, { now: DAY, linked: true, onWifi: false }), true);
    assert.equal(driveUploadDue(s, { now: DAY, linked: false, onWifi: true }), false);
    assert.equal(driveUploadDue({ ...s, lastUploadAt: 1 }, { now: DAY, linked: true, onWifi: true }), false);
    assert.equal(driveUploadDue({ ...s, frequency: 'off' }, { now: DAY * 99, linked: true, onWifi: true }), false);
    assert.equal(driveUploadDue({ ...s, frequency: 'weekly', lastUploadAt: null }, { now: 1, linked: true, onWifi: true }), true);
  });
  it('keeps the newest 2 of this account only', () => {
    const files = [file(1), file(3), file(2), file(9, 'b'.repeat(32)), { id: 'x', name: 'other.txt', appProperties: { owner: tag } }];
    assert.deepEqual(ownDriveBackups(files, tag).map((x) => x.id), ['id3', 'id2', 'id1']);
    assert.deepEqual(driveFilesToPrune(files, tag).map((x) => x.id), ['id1']);
  });
  it('parses settings defensively and reads the email from an ID token', () => {
    assert.deepEqual(parseDriveSettings('{"frequency":"hourly","wifiOnly":"no"}'), DEFAULT_DRIVE);
    assert.deepEqual(parseDriveSettings('{"frequency":"monthly","wifiOnly":false,"lastUploadAt":5}'), { ...DEFAULT_DRIVE, frequency: 'monthly', wifiOnly: false, lastUploadAt: 5 });
    const payload = Buffer.from(JSON.stringify({ email: 'me@example.com' })).toString('base64url');
    assert.equal(emailFromIdToken(`h.${payload}.s`), 'me@example.com');
    assert.equal(emailFromIdToken('garbage'), null);
  });
});

describe('share intent config plugin', () => {
  const req = createRequire(__filename);
  const root = join(__dirname, '..');
  it('adds SEND and SEND_MULTIPLE once, without READ_MEDIA permissions', () => {
    const plugin = req('../plugins/withShareIntents.js') as { SEND_TYPES: string[] };
    assert.ok(plugin.SEND_TYPES.includes('image/*') && plugin.SEND_TYPES.includes('application/pdf') && plugin.SEND_TYPES.includes('text/plain'));
    const src = readFileSync(join(root, 'plugins/withShareIntents.js'), 'utf8');
    // offered for every kind of file, one or many
    assert.ok(plugin.SEND_TYPES.includes('*/*'));
    assert.match(src, /SEND_MULTIPLE', SEND_TYPES/);
    assert.match(src, /filter\(\(f\) => !isOurs\(f\)\)/);
    assert.doesNotMatch(src, /READ_MEDIA|READ_EXTERNAL_STORAGE/);
    const kt = readFileSync(join(root, 'modules/pingup-share/android/src/main/java/app/pingup/share/ShareIntake.kt'), 'utf8');
    assert.match(kt, /MAX_BYTES = 32L \* 1024 \* 1024/);
    assert.match(kt, /SCHEME_CONTENT/);
  });
});
