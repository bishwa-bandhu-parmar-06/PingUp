/// <reference types="node" />
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { callEvents, callLinks, reports, scheduledStatuses, statuses, users } from '../src/db/schema.js';
import { TERMS_VERSION } from '../src/legal.js';
import { keyFromMediaUrl } from '../src/services/media.service.js';
import { CONSENT, PASSWORD, auth, signup, startTestServer, type TestServer } from './helpers.js';

let s: TestServer;
const mediaDir = mkdtempSync(path.join(tmpdir(), 'pingup-compliance-'));
before(async () => { s = await startTestServer({ GRIEVANCE_EMAIL: 'grievance@pingup.test', MEDIA_DIR: mediaDir }); });
after(async () => { await s.close(); rmSync(mediaDir, { recursive: true, force: true }); });
const api = () => s.api;
const T = { timeout: 30_000 };

describe('consent at signup (DPDP)', T, () => {
  test('signup without the age confirmation is refused', async () => {
    const body = { name: 'Kid', username: 'kid_user_1', email: 'kid1@example.com', mobile: '+919800000101', password: PASSWORD };
    const none = await api().post('/api/v1/auth/signup').send(body);
    assert.equal(none.status, 400);
    assert.ok(none.body.error.details.fields.consent);
    const under = await api().post('/api/v1/auth/signup').send({ ...body, consent: { termsVersion: TERMS_VERSION, ageConfirmed: false } });
    assert.equal(under.status, 400);
  });

  test('consent is recorded and reported back; renewing it works', async () => {
    const u = await signup(s);
    const me = (await api().get('/api/v1/users/me').set(auth(u))).body;
    assert.equal(me.consent.termsVersion, CONSENT.termsVersion);
    assert.equal(me.consent.ageConfirmed, true);
    assert.equal(me.consent.needsConsent, CONSENT.termsVersion !== TERMS_VERSION);
    const renewed = await api().post('/api/v1/users/me/consent').set(auth(u)).send({ termsVersion: TERMS_VERSION, ageConfirmed: true });
    assert.equal(renewed.status, 200);
    assert.equal(renewed.body.consent.needsConsent, false);
  });

  test('only the current terms version can be accepted', async () => {
    const u = await signup(s);
    const old = await api().post('/api/v1/users/me/consent').set(auth(u)).send({ termsVersion: '2000-01-01', ageConfirmed: true });
    assert.equal(old.status, 409);
    assert.equal(old.body.error.code, 'terms_outdated');
    assert.equal(old.body.error.details.currentVersion, TERMS_VERSION);
  });
});

describe('account deletion (Play policy, right to erasure)', T, () => {
  test('needs re-authentication; wrong password is refused', async () => {
    const u = await signup(s);
    assert.equal((await api().delete('/api/v1/users/me').set(auth(u)).send({})).status, 400);
    const wrong = await api().delete('/api/v1/users/me').set(auth(u)).send({ password: 'Nope#12345' });
    assert.equal(wrong.status, 403, 'a failed re-auth is not a dead session');
    assert.equal(wrong.body.error.code, 'invalid_password');
    assert.equal((await api().get('/api/v1/users/me').set(auth(u))).status, 200, 'still there');
  });

  test('with the password: profile gone, sessions dead, groups handed over, identifiers reusable', async () => {
    const owner = await signup(s);
    const member = await signup(s);
    const gid = (await api().post('/api/v1/groups').set(auth(owner)).send({ title: 'Handover', memberIds: [member.id] })).body.chat.id;
    await api().put(`/api/v1/users/${member.id}/block`).set(auth(owner));

    const res = await api().delete('/api/v1/users/me').set(auth(owner)).send({ password: owner.password });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.deleted, true);

    assert.equal((await api().get('/api/v1/users/me').set(auth(owner))).status, 401, 'access token stops working at once');
    assert.equal((await api().post('/api/v1/auth/refresh').send({ refreshToken: owner.refreshToken })).status, 401);
    assert.equal((await api().post('/api/v1/auth/login').send({ identifier: owner.email, password: owner.password })).status, 401);
    const rows = await s.ctx.db.select({ id: users.id }).from(users).where(eq(users.id, owner.id));
    assert.equal(rows.length, 0);

    const info = await api().get(`/api/v1/groups/${gid}`).set(auth(member));
    assert.equal(info.status, 200);
    assert.equal(info.body.myRole, 'admin', 'the remaining member became admin');
    assert.equal(info.body.members.length, 1);

    // the same email / username / number can sign up again
    const again = await api().post('/api/v1/auth/signup').send({ name: 'Back', username: owner.username, email: owner.email, mobile: owner.mobile, password: PASSWORD, consent: CONSENT });
    assert.equal(again.status, 201);
  });

  test('with an emailed code (Google-only accounts)', async () => {
    const u = await signup(s);
    const first = await api().post('/api/v1/users/me/delete-code').set(auth(u));
    assert.equal(first.status, 200);
    assert.equal(first.body.sent, true);
    const mail = s.mailer.outbox.at(-1)!;
    assert.equal(mail.to, u.email);
    assert.match(mail.subject, /delet/i);
    const code = s.mailer.lastCode(u.email)!;
    assert.equal((await api().delete('/api/v1/users/me').set(auth(u)).send({ code: code === '000000' ? '111111' : '000000' })).status, 403);
    const ok = await api().delete('/api/v1/users/me').set(auth(u)).send({ code });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  test('every file behind a status (photo, song, sticker layer) and call covers go too', async () => {
    const u = await signup(s);
    const file = (purpose: string, ext: string, owner = u.id) => {
      const key = `${purpose}/${owner}/2026/12/${randomUUID()}.${ext}`;
      const at = path.join(mediaDir, key);
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, 'x');
      return { key, at, url: `http://localhost/media/${key}` };
    };
    const [media, music, overlay, cover, someoneElses] = [file('status', 'mp4'), file('status', 'mp3'), file('status', 'png'), file('avatar', 'jpg'), file('status', 'jpg', randomUUID())];
    await s.ctx.db.insert(statuses).values({
      userId: u.id, kind: 'video', expiresAt: new Date(Date.now() + 3600_000),
      media: { url: media.url, key: media.key, mimeType: 'video/mp4', size: 1 },
      music: { url: music.url, key: music.key, mimeType: 'audio/mpeg', size: 1, title: 'Song', startSec: 0, durationSec: 5 },
      overlay: { url: overlay.url, key: overlay.key, mimeType: 'image/png', size: 1 },
    });
    await s.ctx.db.insert(callLinks).values({ code: 'compliancecover1', creatorId: u.id, media: 'video' });
    await s.ctx.db.insert(callEvents).values({ hostId: u.id, title: 'Call', cover: cover.url, startsAt: new Date(), endsAt: new Date(Date.now() + 3600_000), linkCode: 'compliancecover1' });

    assert.equal((await api().delete('/api/v1/users/me').set(auth(u)).send({ password: u.password })).status, 200);
    for (const [name, f] of Object.entries({ media, music, overlay, cover })) assert.equal(existsSync(f.at), false, `${name} deleted`);
    assert.equal(existsSync(someoneElses.at), true, 'other people’s files are untouched');
  });

  test('files of a scheduled status go too, but not a reshared file owned by someone else', async () => {
    const u = await signup(s);
    const file = (ext: string, owner = u.id) => {
      const key = `status/${owner}/2026/12/${randomUUID()}.${ext}`;
      const at = path.join(mediaDir, key);
      mkdirSync(path.dirname(at), { recursive: true });
      writeFileSync(at, 'x');
      return { key, at, url: `http://localhost/media/${key}` };
    };
    const [media, music, sticker, reshared] = [file('jpg'), file('mp3'), file('png'), file('mp4', randomUUID())];
    const at = new Date(Date.now() + 3600_000);
    await s.ctx.db.insert(scheduledStatuses).values([
      { userId: u.id, publishAt: at, clientId: 'del1', payload: {
        kind: 'photo',
        media: { url: media.url, key: media.key, mimeType: 'image/jpeg', size: 1 },
        music: { url: music.url, key: music.key, mimeType: 'audio/mpeg', size: 1, title: 'Song', startSec: 0, durationSec: 5 },
        overlay: { url: sticker.url, key: sticker.key, mimeType: 'image/png', size: 1 },
      } },
      { userId: u.id, publishAt: at, clientId: 'del2', payload: { kind: 'video', media: { url: reshared.url, key: reshared.key, mimeType: 'video/mp4', size: 1 } } },
    ]);
    assert.equal((await api().delete('/api/v1/users/me').set(auth(u)).send({ password: u.password })).status, 200);
    for (const [name, f] of Object.entries({ media, music, sticker })) assert.equal(existsSync(f.at), false, `${name} deleted`);
    assert.equal(existsSync(reshared.at), true, 'someone else’s file is untouched');
  });

  test('a login code cannot be used to delete', async () => {
    const u = await signup(s);
    await api().post('/api/v1/auth/otp/request').send({ identifier: u.email });
    const loginCode = s.mailer.lastCode(u.email)!;
    assert.equal((await api().delete('/api/v1/users/me').set(auth(u)).send({ code: loginCode })).status, 403);
  });

  test('public web page: email → code → deleted, no account enumeration', async () => {
    const page = await api().get('/account/delete');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /html/);
    assert.match(page.text, /What gets deleted/);

    const unknown = await api().post('/account/delete/request').type('form').send({ email: 'nobody-here@example.com' });
    const u = await signup(s);
    const known = await api().post('/account/delete/request').type('form').send({ email: u.email });
    assert.equal(unknown.status, 200);
    assert.equal(known.status, 200);
    assert.equal(unknown.text.replaceAll('nobody-here@example.com', 'X'), known.text.replaceAll(u.email, 'X'), 'same page either way');

    const bad = await api().post('/account/delete/confirm').type('form').send({ email: u.email, code: '12' });
    assert.equal(bad.status, 400);
    const code = s.mailer.lastCode(u.email)!;
    const done = await api().post('/account/delete/confirm').type('form').send({ email: u.email, code });
    assert.equal(done.status, 200);
    assert.match(done.text, /has been deleted/);
    assert.equal((await api().get('/api/v1/users/me').set(auth(u))).status, 401);
  });

  test('escapes what the visitor typed', async () => {
    const r = await api().post('/account/delete/request').type('form').send({ email: '<script>x</script>' });
    assert.equal(r.status, 400);
    assert.ok(!r.text.includes('<script>x'));
  });
});

describe('abuse reports (IT Rules grievance mechanism)', T, () => {
  test('report a user (and block them) → reference + 24 h / 7 day promise + grievance email', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const before = s.mailer.outbox.length;
    const r = await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'user', targetUserId: b.id, reason: 'harassment', details: 'Keeps messaging me', block: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.reference, /^PU-[A-Z0-9]{6}$/);
    assert.match(r.body.message, /24 hours/);
    assert.match(r.body.message, /7 days/);
    const blocked = (await api().get('/api/v1/users/me/blocked').set(auth(a))).body.users.map((u: { id: string }) => u.id);
    assert.ok(blocked.includes(b.id), 'block: true also blocked them');
    const mail = s.mailer.outbox.slice(before).find((m) => m.to === 'grievance@pingup.test');
    assert.ok(mail, 'grievance officer notified');
    assert.ok(!mail.text.includes('Keeps messaging me'), 'no report content in the email');

    const mine = (await api().get('/api/v1/reports/mine').set(auth(a))).body.reports;
    assert.equal(mine[0].reference, r.body.reference);
    assert.equal(mine[0].status, 'open');
  });

  test('message reports carry only what the reporter attached, from a chat they are in', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const outsider = await signup(s);
    const chatId = (await api().post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id })).body.id;
    const ev = [{ messageId: 'm_1', senderId: b.id, sentAt: new Date().toISOString(), kind: 'text', text: 'Send me money or else' }];

    const noEv = await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'message', chatId, targetUserId: b.id, reason: 'scam', evidence: [] });
    assert.equal(noEv.status, 400);
    const ownOnly = await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'message', chatId, targetUserId: b.id, reason: 'scam', evidence: [{ ...ev[0], senderId: a.id }] });
    assert.equal(ownOnly.status, 403);
    const notMine = await api().post('/api/v1/reports').set(auth(outsider)).send({ targetType: 'message', chatId, targetUserId: b.id, reason: 'scam', evidence: ev });
    assert.equal(notMine.status, 404, 'cannot report inside a chat you are not in');

    const ok = await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'message', chatId, targetUserId: b.id, messageId: 'm_1', reason: 'scam', evidence: ev });
    assert.equal(ok.status, 201);
    const [row] = await s.ctx.db.select().from(reports).where(eq(reports.id, ok.body.id));
    assert.equal(row.evidence.length, 1);
    assert.equal(row.evidence[0].text, 'Send me money or else');
  });

  test('group reports need membership; exitGroup leaves it; you cannot report yourself', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const gid = (await api().post('/api/v1/groups').set(auth(b)).send({ title: 'Spammy', memberIds: [a.id] })).body.chat.id;
    assert.equal((await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'group', reason: 'spam' })).status, 400, 'chatId required');
    const r = await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'group', chatId: gid, reason: 'spam', exitGroup: true });
    assert.equal(r.status, 201);
    const info = await api().get(`/api/v1/groups/${gid}`).set(auth(b));
    assert.ok(!info.body.members.some((m: { user: { id: string } }) => m.user.id === a.id), 'reporter left the group');
    assert.equal((await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'user', targetUserId: a.id, reason: 'spam' })).status, 400);
    assert.equal((await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'user', targetUserId: b.id, reason: 'not_a_reason' })).status, 400);
  });

  test('reports survive the reporter deleting their account; closed ones expire after 180 days', async () => {
    const a = await signup(s);
    const b = await signup(s);
    const r = (await api().post('/api/v1/reports').set(auth(a)).send({ targetType: 'user', targetUserId: b.id, reason: 'spam' })).body;
    await api().delete('/api/v1/users/me').set(auth(a)).send({ password: a.password });
    const [kept] = await s.ctx.db.select().from(reports).where(eq(reports.id, r.id));
    assert.ok(kept, 'kept for the grievance / legal-hold period');
    assert.equal(kept.reporterId, null);

    await s.ctx.db.update(reports).set({ status: 'dismissed', resolvedAt: new Date(Date.now() - 181 * 86_400_000) }).where(eq(reports.id, r.id));
    await s.cleanup();
    assert.equal((await s.ctx.db.select().from(reports).where(eq(reports.id, r.id))).length, 0);
  });
});

describe('public legal pages', T, () => {
  test('every page Play Console links to is served as HTML', async () => {
    for (const slug of ['privacy', 'terms', 'community-guidelines', 'grievance', 'account-deletion']) {
      const r = await api().get(`/legal/${slug}`);
      assert.equal(r.status, 200, slug);
      assert.match(r.headers['content-type'], /html/);
      assert.ok(!r.text.includes('{{'), `${slug}: no unfilled tokens`);
    }
    const privacy = await api().get('/legal/privacy');
    assert.match(privacy.text, /Grievance Officer/);
    assert.match(privacy.text, /end-to-end encrypted/);
    assert.equal((await api().get('/legal/__proto__')).status, 404);
    assert.equal((await api().get('/legal')).status, 200);
  });
});

describe('media key helper', () => {
  test('keys only from our own upload URL shapes', () => {
    const key = 'avatar/0b6f1a52-6a65-4bb4-9f2c-2f6b5b4d1c11/2026/12/8e7f2c1e-1a7c-4bde-9a55-0e2b1b3a4c5d.jpg';
    assert.equal(keyFromMediaUrl(`https://res.cloudinary.com/demo/image/upload/${key}`), key);
    assert.equal(keyFromMediaUrl(`https://res.cloudinary.com/demo/image/upload/v1712/${key}`), key);
    assert.equal(keyFromMediaUrl(`http://localhost:4000/media/${key}`), key);
    assert.equal(keyFromMediaUrl('https://evil.example/upload/../../etc/passwd'), undefined);
    assert.equal(keyFromMediaUrl(null), undefined);
  });
});
