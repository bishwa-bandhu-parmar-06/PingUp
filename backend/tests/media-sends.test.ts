/// <reference types="node" />
/** Media storage providers (local dev / Cloudinary / R2 validation), delete-before-send cancellation, history
 *  pagination and config aliases. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { loadConfig, parseDuration } from '../src/config/env.js';
import { statuses } from '../src/db/schema.js';
import { keyFromMediaUrl } from '../src/services/media.service.js';
import { purgeExpiredStatuses } from '../src/services/status.service.js';
import { auth, cid, connect, emitAck, expectNo, pair, send, signup, startTestServer, waitFor, type TestServer } from './helpers.js';

const mediaDir = mkdtempSync(path.join(tmpdir(), 'pingup-media-'));
let s: TestServer;
before(async () => { s = await startTestServer({ MEDIA_DIR: mediaDir }); });
after(async () => {
  await s.close();
  rmSync(mediaDir, { recursive: true, force: true });
});
const api = () => s.api;

/** PUT bytes to a local upload URL (path + query relative to the test server). */
const put = (uploadUrl: string, body: Buffer, type: string) => {
  const u = new URL(uploadUrl);
  return api().put(u.pathname + u.search).set('Content-Type', type).send(body);
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(996, 7)]);

describe('media: local dev storage (no keys needed)', { timeout: 20_000 }, () => {
  test('upload-url → PUT → readable at publicUrl → image message reaches the other person', async () => {
    const { a, b, chatId } = await pair(s);
    const t = await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'message', mimeType: 'image/jpeg', size: JPEG.length });
    assert.equal(t.status, 200);
    assert.equal(t.body.provider, 'local');
    assert.equal(t.body.method, 'PUT');
    assert.ok(t.body.publicUrl.startsWith('http://127.0.0.1:'), 'origin = the address the client used');
    assert.equal((await put(t.body.uploadUrl, JPEG, 'image/jpeg')).status, 201);

    const file = await api().get(new URL(t.body.publicUrl).pathname);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'image/jpeg');
    assert.equal(file.headers['x-content-type-options'], 'nosniff');
    assert.equal(Buffer.compare(file.body as Buffer, JPEG), 0);

    const sb = await connect(s, b);
    try {
      const incoming = waitFor(sb, 'message:new');
      const r = await send(s, a, chatId, 'beach 🏖️', { kind: 'image', media: { url: t.body.publicUrl, key: t.body.key, mimeType: 'image/jpeg', size: JPEG.length, width: 10, height: 10 } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const got = await incoming;
      assert.equal(got.kind, 'image');
      assert.equal(got.media.url, t.body.publicUrl);
      assert.equal(got.text, 'beach 🏖️');
    } finally {
      sb.close();
    }
  });

  test('voice note (audio/mp4) upload and send', async () => {
    const { a, chatId } = await pair(s);
    const audio = Buffer.alloc(2048, 1);
    const t = await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'message', mimeType: 'audio/mp4', size: audio.length });
    assert.equal(t.body.kind, 'audio');
    assert.equal((await put(t.body.uploadUrl, audio, 'audio/mp4')).status, 201);
    const r = await send(s, a, chatId, '', { kind: 'audio', text: undefined, media: { url: t.body.publicUrl, mimeType: 'audio/mp4', size: audio.length, durationSec: 4.2 } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.message.media.durationSec, 4.2);
  });

  test('validation: type allow-list, size caps, signature, exact size/type, single use', async () => {
    const a = await signup(s);
    const ticket = (body: object) => api().post('/api/v1/media/upload-url').set(auth(a)).send(body);
    assert.equal((await ticket({ purpose: 'message', mimeType: 'application/x-msdownload', size: 10 })).body.error.code, 'unsupported_type');
    assert.equal((await ticket({ purpose: 'message', mimeType: 'image/svg+xml', size: 10 })).body.error.code, 'unsupported_type');
    assert.equal((await ticket({ purpose: 'avatar', mimeType: 'video/mp4', size: 10 })).body.error.code, 'unsupported_type');
    assert.equal((await ticket({ purpose: 'status', mimeType: 'application/pdf', size: 10 })).body.error.code, 'unsupported_type');
    assert.equal((await ticket({ purpose: 'avatar', mimeType: 'image/png', size: 6 * 1024 * 1024 })).body.error.code, 'file_too_large');
    assert.equal((await ticket({ purpose: 'message', mimeType: 'image/png', size: 17 * 1024 * 1024 })).body.error.code, 'file_too_large');

    const t = (await ticket({ purpose: 'message', mimeType: 'image/jpeg', size: JPEG.length })).body;
    const tampered = t.uploadUrl.replace(/size=\d+/, 'size=2000');
    assert.equal((await put(tampered, Buffer.alloc(2000), 'image/jpeg')).body.error.code, 'invalid_signature');
    assert.equal((await put(t.uploadUrl, JPEG.subarray(0, 500), 'image/jpeg')).body.error.code, 'size_mismatch');
    assert.equal((await put(t.uploadUrl, JPEG, 'image/png')).body.error.code, 'media_mismatch');
    const traversal = t.uploadUrl.replace(/media\/local\/[^?]+/, 'media/local/message/..%2F..%2Fetc%2Fpasswd');
    assert.equal((await put(traversal, JPEG, 'image/jpeg')).status, 400);
    assert.equal((await put(t.uploadUrl, JPEG, 'image/jpeg')).status, 201);
    assert.equal((await put(t.uploadUrl, JPEG, 'image/jpeg')).status, 409, 'a signed URL uploads once');
  });

  test('messages and statuses can only reference PingUp-uploaded files', async () => {
    const { a, chatId } = await pair(s);
    const media = { url: 'https://evil.example.com/x.jpg', mimeType: 'image/jpeg', size: 10 };
    const r = await send(s, a, chatId, '', { kind: 'image', media });
    assert.equal(r.body.error.code, 'invalid_media_url');
    const notUploaded = { ...media, url: `${s.url}/media/message/${a.id}/2026/12/00000000-0000-4000-8000-000000000000.jpg` };
    assert.equal((await send(s, a, chatId, '', { kind: 'image', media: notUploaded })).body.error.code, 'invalid_media_url');
    const st = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'image', media });
    assert.equal(st.body.error.code, 'invalid_media_url');
    assert.equal((await send(s, a, chatId, '', { kind: 'audio', media: { ...media, mimeType: 'image/jpeg' } })).body.error.code, 'media_mismatch');
  });

  test('photo status: upload then post', async () => {
    const a = await signup(s);
    const t = (await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'status', mimeType: 'image/jpeg', size: JPEG.length })).body;
    await put(t.uploadUrl, JPEG, 'image/jpeg');
    const st = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'image', caption: 'sunset', media: { url: t.publicUrl, mimeType: 'image/jpeg', size: JPEG.length } });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    assert.equal(st.body.media.url, t.publicUrl);
  });

  test('deleting a status deletes its stored file; expiry purges the file too', async () => {
    const a = await signup(s);
    const upload = async () => {
      const t = (await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'status', mimeType: 'image/jpeg', size: JPEG.length })).body;
      await put(t.uploadUrl, JPEG, 'image/jpeg');
      const file = path.join(mediaDir, keyFromMediaUrl(t.publicUrl)!);
      assert.ok(existsSync(file));
      const st = (await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'image', media: { url: t.publicUrl, mimeType: 'image/jpeg', size: JPEG.length } })).body;
      return { id: st.id as string, file };
    };
    const one = await upload();
    assert.equal((await api().delete(`/api/v1/statuses/${one.id}`).set(auth(a))).status < 300, true);
    for (let i = 0; i < 50 && existsSync(one.file); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(existsSync(one.file), false, 'deleted with the status');

    const two = await upload();
    await s.ctx.db.update(statuses).set({ expiresAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(statuses.id, two.id));
    assert.equal(await purgeExpiredStatuses(s.ctx), 1);
    assert.equal(existsSync(two.file), false, 'expired status: file gone');
  });

  test('voice status: audio upload, keeps its colour and length; wrong type / too long refused', async () => {
    const a = await signup(s);
    const AUDIO = Buffer.alloc(1200, 7);
    const t = (await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'status', mimeType: 'audio/mp4', size: AUDIO.length })).body;
    assert.ok(t.uploadUrl, JSON.stringify(t));
    await put(t.uploadUrl, AUDIO, 'audio/mp4');
    const media = { url: t.publicUrl, mimeType: 'audio/mp4', size: AUDIO.length, durationSec: 6.4 };
    const st = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'voice', background: '#7C3AED', media });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    assert.equal(st.body.kind, 'voice');
    assert.equal(st.body.background, '#7C3AED');
    assert.equal(st.body.media.durationSec, 6.4);
    assert.equal((await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'image', media })).body.error.code, 'media_mismatch');
    assert.equal((await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'voice', media: { ...media, durationSec: 45 } })).body.error.code, 'voice_too_long');
  });

  test('photo status with music: song uploaded, title and the part that plays kept', async () => {
    const a = await signup(s);
    const SONG = Buffer.alloc(2400, 3);
    const ts = (await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'status', mimeType: 'audio/mpeg', size: SONG.length })).body;
    await put(ts.uploadUrl, SONG, 'audio/mpeg');
    const tp = (await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'status', mimeType: 'image/jpeg', size: JPEG.length })).body;
    await put(tp.uploadUrl, JPEG, 'image/jpeg');
    const music = { url: ts.publicUrl, mimeType: 'audio/mpeg', size: SONG.length, title: 'Zeher', artist: 'Praagya', startSec: 42, durationSec: 15 };
    const st = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'image', media: { url: tp.publicUrl, mimeType: 'image/jpeg', size: JPEG.length }, music });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    assert.deepEqual([st.body.music.title, st.body.music.startSec, st.body.music.durationSec], ['Zeher', 42, 15]);
    const outside = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'text', text: 'x', music: { ...music, url: 'https://evil.example/x.mp3' } });
    assert.equal(outside.body.error.code, 'invalid_media_url');
    const tooLong = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'text', text: 'x', music: { ...music, durationSec: 90 } });
    assert.equal(tooLong.status, 400);
  });

  test('video status: sticker layer, music and “allow sharing” kept; layer only on videos', async () => {
    const a = await signup(s);
    const up = async (mimeType: string, body: Buffer) => {
      const t = (await api().post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'status', mimeType, size: body.length })).body;
      await put(t.uploadUrl, body, mimeType);
      return { url: t.publicUrl as string, mimeType, size: body.length };
    };
    const video = await up('video/mp4', Buffer.alloc(3000, 1));
    const layer = await up('image/png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(500, 2)]));
    const song = await up('audio/mpeg', Buffer.alloc(2000, 3));
    const st = await api().post('/api/v1/statuses').set(auth(a)).send({
      kind: 'video', media: { ...video, durationSec: 12 }, overlay: layer, allowShare: true,
      music: { ...song, title: 'Zeher', startSec: 0, durationSec: 15 },
    });
    assert.equal(st.status, 201, JSON.stringify(st.body));
    assert.equal(st.body.allowShare, true);
    assert.equal(st.body.overlay.url, layer.url);
    assert.equal(st.body.music.title, 'Zeher');
    const plain = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'text', text: 'hi' });
    assert.equal(plain.body.allowShare, false, 'sharing is off unless asked for');
    const onText = await api().post('/api/v1/statuses').set(auth(a)).send({ kind: 'text', text: 'x', overlay: layer });
    assert.equal(onText.body.error.code, 'overlay_not_allowed');
  });
});

describe('media: Cloudinary signed uploads', { timeout: 20_000 }, () => {
  test('ticket is a signed POST with a server-chosen public id; only its URLs are accepted', async () => {
    const c = await startTestServer({ CLOUDINARY_CLOUD_NAME: 'demo-cloud', CLOUDINARY_API_KEY: '123456', CLOUDINARY_API_SECRET: 'cloud-secret' });
    try {
      const { a, chatId } = await pair(c);
      const t = (await c.api.post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'message', mimeType: 'audio/mp4', size: 3000 })).body;
      assert.equal(t.provider, 'cloudinary');
      assert.equal(t.method, 'POST');
      assert.equal(t.uploadUrl, 'https://api.cloudinary.com/v1_1/demo-cloud/video/upload', 'audio is a video resource');
      const expected = createHash('sha1').update(`filename_override=upload.m4a&public_id=${t.fields.public_id}&timestamp=${t.fields.timestamp}cloud-secret`).digest('hex');
      assert.equal(t.fields.signature, expected);
      // chat files are encrypted; Cloudinary refuses the ".bin" name older apps give them
      const enc = (await c.api.post('/api/v1/media/upload-url').set(auth(a)).send({ purpose: 'message', mimeType: 'application/octet-stream', size: 3000 })).body;
      assert.equal(enc.fields.filename_override, 'upload.enc');
      assert.equal(t.fields.api_key, '123456');
      assert.ok(t.publicUrl.startsWith(`https://res.cloudinary.com/demo-cloud/video/upload/message/${a.id}/`));
      assert.ok(t.publicUrl.endsWith('.m4a'));
      const ok = await send(c, a, chatId, '', { kind: 'audio', media: { url: t.publicUrl, mimeType: 'audio/mp4', size: 3000 } });
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      const bad = await send(c, a, chatId, '', { kind: 'audio', media: { url: 'https://res.cloudinary.com/other-cloud/video/upload/x.m4a', mimeType: 'audio/mp4', size: 3000 } });
      assert.equal(bad.body.error.code, 'invalid_media_url');
    } finally {
      await c.close();
    }
  });
});

describe('delete-before-send cancellation', { timeout: 20_000 }, () => {
  test('cancelled before the server saw it → a late send is refused and nobody receives it', async () => {
    const { a, b, chatId } = await pair(s);
    const sa = await connect(s, a);
    const sb = await connect(s, b);
    try {
      const clientMessageId = cid();
      const r = await api().post('/api/v1/messages/cancel').set(auth(a)).send({ clientMessageIds: [clientMessageId] });
      assert.deepEqual(r.body, { cancelled: 1, deleted: [] });
      const none = expectNo(sb, 'message:new');
      const late = await emitAck(sa, 'message:send', { chatId, clientMessageId, text: 'oops' });
      assert.equal(late.ok, false);
      assert.equal(late.error!.code, 'send_cancelled');
      await none;
      assert.equal((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b))).body.messages.length, 0);
    } finally {
      sa.close();
      sb.close();
    }
  });

  test('cancelled after the server stored it (ack lost) → deleted for everyone, resend stays refused', async () => {
    const { a, b, chatId } = await pair(s);
    const sb = await connect(s, b);
    try {
      const clientMessageId = cid();
      const sent = await send(s, a, chatId, 'sent while offline-ish', { clientMessageId });
      assert.equal(sent.status, 201);
      const gone = waitFor(sb, 'message:deleted', (p) => p.messageId === sent.body.message.id);
      const r = await api().post('/api/v1/messages/cancel').set(auth(a)).send({ clientMessageIds: [clientMessageId] });
      assert.deepEqual(r.body.deleted, [sent.body.message.id]);
      await gone;
      const list = (await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b))).body.messages;
      assert.equal(list[0].deleted, true);
      assert.equal(list[0].text, null);
      // the outbox retrying it gets the (deleted) original back, never a new copy
      const again = await send(s, a, chatId, 'sent while offline-ish', { clientMessageId });
      assert.equal(again.body.message.deleted, true);
      assert.equal((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(b))).body.messages.length, 1);
    } finally {
      sb.close();
    }
  });

  test('only my own sends; validation', async () => {
    const { a, b, chatId } = await pair(s);
    const clientMessageId = cid();
    const sent = await send(s, a, chatId, 'mine', { clientMessageId });
    const r = await api().post('/api/v1/messages/cancel').set(auth(b)).send({ clientMessageIds: [clientMessageId] });
    assert.deepEqual(r.body.deleted, [], "b can't cancel a's message");
    assert.equal((await api().get(`/api/v1/chats/${chatId}/messages`).set(auth(a))).body.messages[0].deleted, false);
    assert.equal(sent.status, 201);
    assert.equal((await api().post('/api/v1/messages/cancel').set(auth(a)).send({ clientMessageIds: ['../x'] })).status, 400);
    assert.equal((await api().post('/api/v1/messages/cancel').set(auth(a)).send({ clientMessageIds: [] })).status, 400);
  });
});

describe('history pagination', { timeout: 30_000 }, () => {
  test('cursor (`before`) pages walk back through all messages without gaps or repeats', async () => {
    const { a, chatId } = await pair(s);
    for (let i = 0; i < 25; i++) await send(s, a, chatId, `m${i}`);
    const seen: string[] = [];
    let before: string | undefined;
    let pages = 0;
    for (;;) {
      const r = await api().get(`/api/v1/chats/${chatId}/messages`).query({ limit: 10, ...(before ? { before } : {}) }).set(auth(a));
      assert.equal(r.status, 200);
      seen.unshift(...r.body.messages.map((m: { text: string }) => m.text));
      pages++;
      if (!r.body.hasMore) break;
      before = r.body.messages[0].id;
    }
    assert.equal(pages, 3);
    assert.deepEqual(seen, Array.from({ length: 25 }, (_, i) => `m${i}`));
  });
});

describe('config', () => {
  test('new variable names work (and win over the old ones)', () => {
    const c = loadConfig({
      CORS_ORIGIN: 'https://a.example, https://b.example', CORS_ORIGINS: '*',
      EMAIL_PROVIDER: 'smtp', SMTP_USER: 'me@gmail.com', SMTP_PASS: 'app-password', EMAIL_FROM: 'PingUp <hi@x.dev>',
      JWT_ACCESS_EXPIRES: '15m', JWT_REFRESH_EXPIRES: '180d',
      CLOUDINARY_CLOUD_NAME: 'n', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's',
      STORAGE_PROVIDER: '', DATABASE_URL: '',
    });
    assert.deepEqual(c.corsOrigins, ['https://a.example', 'https://b.example']);
    assert.equal(c.mail.provider, 'smtp');
    assert.equal(c.mail.from, 'PingUp <hi@x.dev>');
    assert.equal(c.jwt.accessTtlSeconds, 900);
    assert.equal(c.jwt.refreshTtlDays, 180);
    assert.equal(c.storage.provider, 'cloudinary', 'auto-picked from the keys');
    assert.equal(c.cloudinary?.cloudName, 'n');
    assert.equal(c.db.url, undefined, 'empty = not set');
  });

  test('durations and production safety', () => {
    assert.equal(parseDuration('30m', 'x'), 1800);
    assert.equal(parseDuration('365d', 'x'), 31_536_000);
    assert.equal(parseDuration('90', 'x'), 90);
    assert.throws(() => parseDuration('soon', 'x'));
    assert.throws(() => loadConfig({ JWT_ACCESS_EXPIRES: '3h' }), /between 1m and 1h/);
    assert.throws(() => loadConfig({ STORAGE_PROVIDER: 'cloudinary' }), /CLOUDINARY_CLOUD_NAME/);
    assert.throws(() => loadConfig({ STORAGE_PROVIDER: 'r2' }), /STORAGE_PROVIDER/, 'R2 is no longer supported');
    assert.throws(() => loadConfig({ EMAIL_PROVIDER: 'resend' }), /MAIL_PROVIDER/, 'Resend is no longer supported');
    assert.throws(() => loadConfig({ EMAIL_PROVIDER: 'smtp' }), /SMTP_USER and SMTP_PASS/);
    const prod = { NODE_ENV: 'production', DATABASE_URL: 'postgres://x', EMAIL_PROVIDER: 'smtp', SMTP_USER: 'me@gmail.com', SMTP_PASS: 'p', JWT_ACCESS_SECRET: 'a'.repeat(40), OTP_SECRET: 'b'.repeat(40) };
    const cloud = { CLOUDINARY_CLOUD_NAME: 'n', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' };
    assert.throws(() => loadConfig(prod), /Set up Cloudinary/);
    assert.throws(() => loadConfig({ ...prod, ...cloud }), /JWT_REFRESH_SECRET/);
    assert.equal(loadConfig({ ...prod, ...cloud, JWT_REFRESH_SECRET: 'c'.repeat(40) }).storage.provider, 'cloudinary');
  });
});
