/// <reference types="node" />
/** Server bug fixes from the 2026-12-24 bug hunt: two-step takeover, passkeys, scheduled messages (media, double
 *  delivery, cancel, blocks), control envelopes, status sharing and challenge reuse. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { passkeys, pendingMessages, relayMedia, scheduledMessages, scheduledStatuses, statuses, twoStepPins, users } from '../src/db/schema.js';
import { createLimiters } from '../src/middleware/rateLimit.js';
import { webauthn, MAX_PASSKEYS } from '../src/services/passkey.service.js';
import { cleanupRelayMedia } from '../src/services/relay.service.js';
import { releaseDueMessages } from '../src/services/scheduled.service.js';
import { publishDueStatuses } from '../src/services/status.service.js';
import { PIN_MAX_FAILURES } from '../src/services/twoStep.service.js';
import { PASSWORD, auth, cid, pair, signup, startTestServer, type TestServer, type TestUser } from './helpers.js';

let s: TestServer;
before(async () => {
  s = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false', PASSKEY_RP_ID: 'pingup.example' });
  webauthn.verifyRegistrationResponse = (async (o: { response: { id: string } }) => ({
    verified: true, registrationInfo: { credential: { id: o.response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] }, credentialBackedUp: true },
  })) as unknown as typeof webauthn.verifyRegistrationResponse;
});
after(async () => { await s.close(); });

const api = (method: 'get' | 'post' | 'put' | 'delete' | 'patch', p: string, body?: object, u?: { accessToken: string }) => {
  const r = s.api[method](`/api/v1${p}`);
  return (u ? r.set(auth(u)) : r).send(body ?? {});
};
const device = { name: 'Phone', platform: 'android' as const };
/** a new account with its email confirmed (two-step needs that) */
const proven = async () => {
  const u = await signup(s);
  await s.ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, u.id));
  return u;
};
const b64 = (n: number) => randomBytes(n).toString('base64');
const opaque = () => JSON.stringify({ v: 1, h: { dh: b64(32), pn: 0, n: 3 }, ct: b64(80) });
const groupBody = () => JSON.stringify({ v: 1, g: { kid: 1, it: 0, ct: b64(60), sig: b64(64) } });
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const b64url = (x: string) => Buffer.from(x).toString('base64url');
const fakeReg = (id: string) => ({ id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64url('{}'), attestationObject: b64url('att') } });

async function upload(u: TestUser, purpose: 'message' | 'status', mimeType: string, bytes: Buffer) {
  const t = await api('post', '/media/upload-url', { purpose, mimeType, size: bytes.length }, u);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const url = new URL(t.body.uploadUrl);
  assert.ok([200, 201].includes((await s.api.put(url.pathname + url.search).set('Content-Type', mimeType).send(bytes)).status));
  return { key: t.body.key as string, url: t.body.publicUrl as string, file: path.join(path.resolve(s.ctx.config.storage.mediaDir), t.body.key) };
}

async function loginChallenge(u: TestUser) {
  const r = await api('post', '/auth/login', { identifier: u.email, password: PASSWORD, device });
  assert.equal(r.body.error?.code, 'two_step_required', JSON.stringify(r.body));
  return r.body.error.details.challengeToken as string;
}

describe('H1: two-step needs re-authentication; Forgot PIN can always wait', { timeout: 120_000 }, () => {
  test('a session alone can’t turn the PIN on or set a recovery email', async () => {
    const u = await signup(s);
    const bare = await api('post', '/auth/two-step', { pin: '482913', email: `thief.${cid()}@example.com` }, u);
    assert.equal(bare.status, 403);
    assert.equal(bare.body.error.code, 'reauth_required');
    assert.equal((await api('post', '/auth/two-step', { pin: '482913', currentPassword: 'wrong-pass' }, u)).status, 401);
    assert.equal((await s.ctx.db.select().from(twoStepPins).where(eq(twoStepPins.userId, u.id))).length, 0);
    // a code to the account's own inbox works too
    assert.equal((await api('post', '/auth/reauth/code', {}, u)).status, 200);
    const on = await api('post', '/auth/two-step', { pin: '482913', code: s.mailer.lastCode(u.email) }, u);
    assert.equal(on.status, 200, JSON.stringify(on.body));
    // adding a recovery email: PIN plus proof
    const rec = `rec.${cid()}@example.org`;
    const noProof = await api('put', '/auth/two-step/email', { pin: '482913', email: rec }, u);
    assert.equal(noProof.body.error.code, 'reauth_required');
    const ok = await api('put', '/auth/two-step/email', { pin: '482913', email: rec, currentPassword: PASSWORD }, u);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    // removing it needs only the PIN
    assert.equal((await api('put', '/auth/two-step/email', { pin: '482913', email: null }, u)).status, 200);
  });

  test('with a verified recovery email, Forgot PIN still offers the 7-day wait', async () => {
    const u = await proven();
    const rec = `rec.${cid()}@example.org`;
    await api('post', '/auth/two-step', { pin: '482913', email: rec, currentPassword: PASSWORD }, u);
    await api('post', '/auth/two-step/email/verify', { code: s.mailer.lastCode(rec) }, u);
    const ch = await loginChallenge(u);
    const fast = await api('post', '/auth/two-step/forgot', { challengeToken: ch });
    assert.equal(fast.body.method, 'email');
    assert.equal(fast.body.waitAvailable, true);
    const wait = await api('post', '/auth/two-step/forgot', { challengeToken: ch, method: 'wait' });
    assert.equal(wait.body.method, 'wait');
    assert.ok(Date.parse(wait.body.resetAvailableAt) > Date.now());
    // after the wait, the PIN goes without the recovery inbox
    await s.ctx.db.update(twoStepPins).set({ resetRequestedAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(twoStepPins.userId, u.id));
    const done = await api('post', '/auth/two-step/reset', { challengeToken: ch, device });
    assert.equal(done.status, 200, JSON.stringify(done.body));
  });
});

describe('two-step small fixes', { timeout: 120_000 }, () => {
  test('a challenge signs in once, even with parallel right PINs', async () => {
    const u = await proven();
    await api('post', '/auth/two-step', { pin: '482913', currentPassword: PASSWORD }, u);
    const ch = await loginChallenge(u);
    const rs = await Promise.all([1, 2, 3].map(() => api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '482913', device })));
    assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => r.status).join(','));
    const again = await api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '482913', device });
    assert.equal(again.status, 401);
    assert.equal(again.body.error.code, 'two_step_expired');
  });

  test('sign-in guesses lock sign-in, not the owner’s own settings', async () => {
    const u = await proven();
    await api('post', '/auth/two-step', { pin: '482913', currentPassword: PASSWORD }, u);
    const ch = await loginChallenge(u);
    for (let i = 0; i < PIN_MAX_FAILURES; i++) await api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '000001', device });
    assert.equal((await api('post', '/auth/two-step/verify', { challengeToken: ch, pin: '482913', device })).status, 429, 'sign-in is locked');
    const own = await api('post', '/auth/two-step/disable', { pin: '482913' }, u);
    assert.equal(own.status, 200, JSON.stringify(own.body));
  });

  test('PIN and passkey sign-in steps have their own rate-limit buckets', () => {
    const l = createLimiters(s.ctx.config);
    assert.notEqual(l.twoStepVerify, l.login);
    assert.notEqual(l.passkeyLogin, l.login);
    assert.notEqual(l.passkeyLogin, l.twoStepVerify);
  });
});

describe('passkeys', { timeout: 120_000 }, () => {
  test('adding one needs re-authentication', async () => {
    const u = await signup(s);
    const bare = await api('post', '/auth/passkeys/register/options', {}, u);
    assert.equal(bare.status, 403);
    assert.equal(bare.body.error.code, 'reauth_required');
    const o = await api('post', '/auth/passkeys/register/options', { currentPassword: PASSWORD }, u);
    assert.equal(o.status, 200);
    assert.equal((await api('post', '/auth/passkeys', { challengeId: o.body.challengeId, credential: fakeReg(`k${cid()}`) }, u)).status, 201);
  });

  test('a password reset removes every passkey, and the reset email says so', async () => {
    const owner = await signup(s);
    await s.ctx.db.insert(passkeys).values({ userId: owner.id, credentialId: 'cred' + cid(), publicKey: 'AAAA', name: 'thief' });
    await api('post', '/auth/password/forgot', { identifier: owner.email });
    const mail = s.mailer.outbox.filter((m) => m.to === owner.email).at(-1)!;
    assert.match(mail.text, /removes the passkeys/);
    const v = await api('post', '/auth/password/verify', { identifier: owner.email, code: s.mailer.lastCode(owner.email) });
    const reset = await api('post', '/auth/password/reset', { resetToken: v.body.resetToken, newPassword: 'Another#2026x', device });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    assert.equal((await s.ctx.db.select().from(passkeys).where(eq(passkeys.userId, owner.id))).length, 0);
  });

  test('the 10-passkey limit holds for parallel registrations', async () => {
    const u = await signup(s);
    for (let i = 0; i < MAX_PASSKEYS - 1; i++) await s.ctx.db.insert(passkeys).values({ userId: u.id, credentialId: `pre${i}${cid()}`, publicKey: 'AAAA', name: 'k' });
    const o1 = await api('post', '/auth/passkeys/register/options', { currentPassword: PASSWORD }, u);
    const o2 = await api('post', '/auth/passkeys/register/options', { currentPassword: PASSWORD }, u);
    const rs = await Promise.all([o1, o2].map((o) => api('post', '/auth/passkeys', { challengeId: o.body.challengeId, credential: fakeReg(`p${cid()}`) }, u)));
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 400]);
    assert.equal((await s.ctx.db.select().from(passkeys).where(eq(passkeys.userId, u.id))).length, MAX_PASSKEYS);
  });
});

describe('scheduled messages', { timeout: 120_000 }, () => {
  test('H9: a file waiting in a scheduled message survives the TTL sweep, and a purged one is never released', async () => {
    const { a, b, chatId } = await pair(s);
    const f = await upload(a, 'message', 'application/octet-stream', Buffer.alloc(16, 1));
    const sendAt = new Date(Date.now() + 20 * 86_400_000);
    const sch = await api('post', '/scheduled-messages', { chatId, messageId: cid(), sendAt: sendAt.toISOString(), mediaKeys: [f.key], envelopes: [{ to: b.id, type: 'msg', body: opaque() }] }, a);
    assert.equal(sch.status, 201, JSON.stringify(sch.body));
    await cleanupRelayMedia(s.ctx, new Date(Date.now() + 15 * 86_400_000));
    let [row] = await s.ctx.db.select().from(relayMedia).where(eq(relayMedia.key, f.key));
    assert.equal(row.purgedAt, null);
    assert.ok(existsSync(f.file));
    await releaseDueMessages(s.ctx, new Date(sendAt.getTime() + 1000));
    const [sm] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, sch.body.id));
    assert.equal(sm.state, 'sent');
    // the TTL now counts from sending
    [row] = await s.ctx.db.select().from(relayMedia).where(eq(relayMedia.key, f.key));
    assert.ok(row.createdAt.getTime() > Date.now() - 60_000);

    // a key already purged: refused when scheduling, and failed (not sent) at release
    const g = await upload(a, 'message', 'application/octet-stream', Buffer.alloc(16, 2));
    const later = await api('post', '/scheduled-messages', { chatId, messageId: cid(), sendAt: inMinutes(5), mediaKeys: [g.key], envelopes: [{ to: b.id, type: 'msg', body: opaque() }] }, a);
    await s.ctx.db.update(relayMedia).set({ purgedAt: new Date() }).where(eq(relayMedia.key, g.key));
    const refused = await api('post', '/scheduled-messages', { chatId, messageId: cid(), sendAt: inMinutes(5), mediaKeys: [g.key], envelopes: [{ to: b.id, type: 'msg', body: opaque() }] }, a);
    assert.equal(refused.body.error?.code, 'media_expired');
    await releaseDueMessages(s.ctx, new Date(Date.now() + 10 * 60_000));
    const [lr] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, later.body.id));
    assert.equal(lr.state, 'failed');
    assert.equal(lr.error, 'media_expired');
    // the phone builds the text in its language; the chat's name comes along (hidden there when locked)
    await new Promise((r) => setTimeout(r, 150));
    const failPush = s.push.sent.find((x) => x.userId === a.id && x.payload.data?.type === 'scheduled_failed');
    assert.deepEqual(failPush?.payload.data, { type: 'scheduled_failed', chatId, chatName: b.name });
    assert.equal((await s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.messageId, later.body.messageId))).length, 0);
  });

  test('a row still in flight is not re-sent; a stale claim is retried once', async () => {
    const { a, b, chatId } = await pair(s);
    const sch = await api('post', '/scheduled-messages', { chatId, messageId: cid(), sendAt: inMinutes(2), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] }, a);
    // due 10 minutes ago, claimed just now by another loop
    await s.ctx.db.update(scheduledMessages).set({ state: 'sending', claimedAt: new Date(), sendAt: new Date(Date.now() - 10 * 60_000) }).where(eq(scheduledMessages.id, sch.body.id));
    await releaseDueMessages(s.ctx);
    const pending = () => s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.messageId, sch.body.messageId));
    assert.equal((await pending()).length, 0, 'in flight elsewhere: left alone');
    // that loop crashed 6 minutes ago: retried
    await s.ctx.db.update(scheduledMessages).set({ claimedAt: new Date(Date.now() - 6 * 60_000) }).where(eq(scheduledMessages.id, sch.body.id));
    await releaseDueMessages(s.ctx);
    assert.equal((await pending()).length, 1);
    const [p] = await pending();
    await api('post', '/relay/ack', { ids: [p.id] }, b);
    // sent rows are never reset, so an ACKed message is never delivered again
    await releaseDueMessages(s.ctx);
    await releaseDueMessages(s.ctx, new Date(Date.now() + 60 * 60_000));
    assert.equal((await pending()).length, 0);
  });

  test('cancelling one that is being sent answers 409 with its message id', async () => {
    const { a, b, chatId } = await pair(s);
    const sch = await api('post', '/scheduled-messages', { chatId, messageId: cid(), sendAt: inMinutes(5), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] }, a);
    await s.ctx.db.update(scheduledMessages).set({ state: 'sending', claimedAt: new Date() }).where(eq(scheduledMessages.id, sch.body.id));
    const r = await api('delete', `/scheduled-messages/${sch.body.id}`, undefined, a);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'already_sending');
    assert.equal(r.body.error.details.messageId, sch.body.messageId);
    assert.equal((await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, sch.body.id))).length, 1);
  });

  test('the recipient’s block is never revealed: no failure push, no refusal', async () => {
    const { a, b, chatId } = await pair(s);
    await api('put', `/users/${a.id}/block`, undefined, b);
    const sch = await api('post', '/scheduled-messages', { chatId, messageId: cid(), sendAt: inMinutes(5), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] }, a);
    assert.equal(sch.status, 201, JSON.stringify(sch.body));
    s.push.sent.length = 0;
    await releaseDueMessages(s.ctx, new Date(Date.now() + 10 * 60_000));
    const [row] = await s.ctx.db.select().from(scheduledMessages).where(eq(scheduledMessages.id, sch.body.id));
    assert.equal(row.state, 'sent');
    assert.equal(s.push.sent.filter((x) => x.userId === a.id).length, 0);
    assert.equal((await s.ctx.db.select().from(pendingMessages).where(eq(pendingMessages.messageId, sch.body.messageId))).length, 0);
  });

  test('the time window is 1 minute to 30 days, as the error says', async () => {
    const { a, b, chatId } = await pair(s);
    const at = (ms: number) => api('post', '/scheduled-messages', { chatId, messageId: cid(), sendAt: new Date(Date.now() + ms).toISOString(), envelopes: [{ to: b.id, type: 'msg', body: opaque() }] }, a);
    const soon = await at(40_000);
    assert.equal(soon.body.error?.code, 'invalid_send_at');
    assert.match(soon.body.error.message, /1 minute and 30 days/);
    assert.equal((await at(30.5 * 86_400_000)).body.error?.code, 'invalid_send_at');
    assert.equal((await at(29.9 * 86_400_000)).status, 201);
    assert.equal((await at(65_000)).status, 201);
  });
});

describe('control envelopes', { timeout: 120_000 }, () => {
  async function group() {
    const owner = await signup(s);
    const a = await signup(s);
    const b = await signup(s);
    const g = await api('post', '/groups', { title: 'G', memberIds: [a.id, b.id] }, owner);
    assert.equal(g.status, 201);
    return { owner, a, b, gid: g.body.chat.id as string };
  }
  const send = (u: TestUser, gid: string, to: TestUser[], extra: object = {}) =>
    api('post', '/relay/send', { chatId: gid, messageId: cid(), envelopes: to.map((t) => ({ to: t.id, type: 'group', body: groupBody() })), ...extra }, u);

  test('in an admin-only group a member’s control envelopes never push and are rate-limited', async () => {
    const { owner, a, b, gid } = await group();
    await api('patch', `/groups/${gid}`, { adminOnlyMessages: true }, owner);
    assert.equal((await send(a, gid, [owner, b])).body.error?.code, 'admins_only');
    const ctl = await send(a, gid, [owner, b], { control: true, notify: { kind: 'reaction', to: owner.id } });
    assert.equal(ctl.status, 200, JSON.stringify(ctl.body));
    const rows = await s.ctx.db.select().from(pendingMessages).where(and(eq(pendingMessages.chatId, gid), eq(pendingMessages.senderId, a.id)));
    assert.ok(rows.length >= 2);
    assert.ok(rows.every((r) => r.pushKind === null), 'no push for a member’s control envelope');
    // an admin's reaction still notifies its author
    const adm = await send(owner, gid, [a], { control: true, notify: { kind: 'reaction', to: a.id } });
    assert.equal(adm.status, 200);
    let limited = 0;
    for (let i = 0; i < s.ctx.config.e2ee.controlPerMinuteRestricted + 2; i++) if ((await send(b, gid, [owner], { control: true })).status === 429) limited++;
    assert.ok(limited >= 2, `limited ${limited}`);
    const r = await send(b, gid, [owner], { control: true });
    assert.equal(r.body.error.code, 'rate_limited');
  });
  test('CONTROL_RATE_PER_MIN and CONTROL_RATE_RESTRICTED_PER_MIN override the limits', async () => {
    const t = await startTestServer({ ALLOW_PLAINTEXT_MESSAGES: 'false', CONTROL_RATE_PER_MIN: '12', CONTROL_RATE_RESTRICTED_PER_MIN: '5' });
    try {
      assert.equal(t.ctx.config.e2ee.controlPerMinute, 12);
      const owner = await signup(t);
      const m = await signup(t);
      const g = await t.api.post('/api/v1/groups').set(auth(owner)).send({ title: 'G', memberIds: [m.id] });
      const gid = g.body.chat.id as string;
      const ctl = (u: TestUser, to: TestUser) => t.api.post('/api/v1/relay/send').set(auth(u))
        .send({ chatId: gid, messageId: cid(), control: true, envelopes: [{ to: to.id, type: 'group', body: groupBody() }] });
      const statuses = async (u: TestUser, to: TestUser, n: number) => { const out: number[] = []; for (let i = 0; i < n; i++) out.push((await ctl(u, to)).status); return out; };
      // normal: the 13th in a minute is refused
      const admin = await statuses(owner, m, 13);
      assert.deepEqual(admin.slice(0, 12), Array(12).fill(200));
      assert.equal(admin[12], 429);
      // restricted: a member of an admin-only group gets 5
      await t.api.patch(`/api/v1/groups/${gid}`).set(auth(owner)).send({ adminOnlyMessages: true });
      const member = await statuses(m, owner, 6);
      assert.deepEqual(member, [200, 200, 200, 200, 200, 429]);
    } finally { await t.close(); }
  });
});

describe('status sharing', { timeout: 120_000 }, () => {
  const img = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  test('someone else’s status file can only be reposted while it allows sharing', async () => {
    const { a, b } = await pair(s);
    const f = await upload(a, 'status', 'image/jpeg', img);
    const media = { url: f.url, key: f.key, mimeType: 'image/jpeg', size: 4 };
    const closed = await api('post', '/statuses', { kind: 'image', media, allowShare: false }, a);
    assert.equal(closed.status, 201, JSON.stringify(closed.body));
    const re = await api('post', '/statuses', { kind: 'image', media: { url: f.url, mimeType: 'image/jpeg', size: 4 } }, b);
    assert.equal(re.status, 403);
    assert.equal(re.body.error.code, 'share_not_allowed');
    const sch = await api('post', '/statuses/scheduled', { kind: 'image', media: { url: f.url, mimeType: 'image/jpeg', size: 4 }, publishAt: inMinutes(60) }, b);
    assert.equal(sch.status, 403);
    // a stranger who can't see it can't repost a shareable one either
    const g = await upload(a, 'status', 'image/jpeg', img);
    await api('post', '/statuses', { kind: 'image', media: { url: g.url, key: g.key, mimeType: 'image/jpeg', size: 4 }, allowShare: true }, a);
    const stranger = await signup(s);
    assert.equal((await api('post', '/statuses', { kind: 'image', media: { url: g.url, mimeType: 'image/jpeg', size: 4 } }, stranger)).status, 403);
    assert.equal((await api('post', '/statuses', { kind: 'image', media: { url: g.url, mimeType: 'image/jpeg', size: 4 } }, b)).status, 201);
  });

  test('the owner deleting a status removes the file and ends every copy', async () => {
    const { a, b } = await pair(s);
    const f = await upload(a, 'status', 'image/jpeg', img);
    const st = await api('post', '/statuses', { kind: 'image', media: { url: f.url, key: f.key, mimeType: 'image/jpeg', size: 4 }, allowShare: true }, a);
    const copy = await api('post', '/statuses', { kind: 'image', media: { url: f.url, mimeType: 'image/jpeg', size: 4 } }, b);
    assert.equal(copy.status, 201, JSON.stringify(copy.body));
    const later = await api('post', '/statuses/scheduled', { kind: 'image', media: { url: f.url, mimeType: 'image/jpeg', size: 4 }, publishAt: inMinutes(60) }, b);
    assert.equal(later.status, 201, JSON.stringify(later.body));
    assert.equal((await api('delete', `/statuses/${st.body.id}`, undefined, a)).status, 204);
    for (let i = 0; i < 20 && existsSync(f.file); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(existsSync(f.file), false, 'the file is gone');
    const [c] = await s.ctx.db.select().from(statuses).where(eq(statuses.id, copy.body.id));
    assert.ok(!c || c.expiresAt.getTime() <= Date.now(), 'the copy ended');
    assert.equal((await s.ctx.db.select().from(scheduledStatuses).where(eq(scheduledStatuses.id, later.body.id))).length, 0);
  });

  test('a scheduled repost is checked again when it is published', async () => {
    const { a, b } = await pair(s);
    const f = await upload(a, 'status', 'image/jpeg', img);
    const st = await api('post', '/statuses', { kind: 'image', media: { url: f.url, key: f.key, mimeType: 'image/jpeg', size: 4 }, allowShare: true }, a);
    const later = await api('post', '/statuses/scheduled', { kind: 'image', media: { url: f.url, mimeType: 'image/jpeg', size: 4 }, publishAt: inMinutes(60) }, b);
    assert.equal(later.status, 201);
    // the original is over (24 hours passed) by the time it's due
    await s.ctx.db.update(statuses).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(statuses.id, st.body.id));
    await publishDueStatuses(s.ctx, new Date(Date.now() + 2 * 3_600_000));
    assert.equal((await s.ctx.db.select().from(scheduledStatuses).where(eq(scheduledStatuses.id, later.body.id))).length, 0);
    assert.equal((await s.ctx.db.select().from(statuses).where(eq(statuses.userId, b.id))).length, 0, 'never published');
  });
});
