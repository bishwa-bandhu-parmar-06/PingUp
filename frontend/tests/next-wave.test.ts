/// <reference types="node" />
/**
 * Next wave (unit): PingUp/ private storage (path guard, SQLite catalogue, media store with a real
 * temp-folder FileStore), media ACKs, log redaction + rotation, self chat + forwarding mappers,
 * call recording consent / screen-share state, Opus SDP tuning, adaptive quality, ICE env fallback.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { ActiveCall } from '@/data/types';
import { createLogger, redact, scrubString, type LogSink } from '@/lib/logger';
import { iceFromEnv, DEFAULT_STUN } from '@/lib/rtc/ice';
import { classify, QualityTracker, readStats, videoProfile, audioBitrate } from '@/lib/rtc/quality';
import { recordingLabel, recordingTransition, shouldAutoRecord } from '@/lib/rtc/recording';
import { opusParams, preferOpus } from '@/lib/rtc/sdp';
import { createCatalog, type SqlDb } from '@/lib/storage/catalog';
import { createMediaStore, type FileStore } from '@/lib/storage/mediaStore';
import { expiredLogs, isInsidePingUp, logFileName, mediaFileName, relPath, safeFileName } from '@/lib/storage/paths';
import { toChat, toMessage, type ChatDTO, type MessageDTO } from '@/services/api/mappers';
import { DEFAULT_CALL_PREFS, initialState, reducer } from '@/store/reducer';

/* ------------------------------------------------------------------ */
/* test doubles: expo-sqlite over node:sqlite, a FileStore over a temp dir */
/* ------------------------------------------------------------------ */
function sqlite(): SqlDb {
  const db = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql) => { db.exec(sql); },
    runAsync: async (sql, p) => {
      const r = db.prepare(sql).run(...p);
      return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
    },
    getAllAsync: async <T,>(sql: string, p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T,>(sql: string, p: (string | number | null)[]) => (db.prepare(sql).get(...p) as T | undefined) ?? null,
  };
}

const tmpRoots: string[] = [];
after(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });

function tempFiles(remote: Map<string, Buffer>): FileStore & { dir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-store-'));
  tmpRoots.push(base);
  const dir = path.join(base, 'PingUp');
  const abs = (rel: string) => path.join(dir, ...rel.split('/'));
  const rootUri = pathToFileURL(dir).href + '/';
  const fromUri = (uri: string) => (uri.startsWith('file:') ? new URL(uri).pathname.replace(/^\/([A-Za-z]:)/, '$1') : uri);
  return {
    dir,
    rootUri,
    ensureFolders: async () => { for (const f of ['Media/Sent', 'Media/Received', 'Recordings', 'Logs']) fs.mkdirSync(abs(f), { recursive: true }); },
    uriOf: (rel) => rootUri + rel,
    copyIn: async (src, rel) => { fs.copyFileSync(fromUri(src), abs(rel)); return { size: fs.statSync(abs(rel)).size }; },
    moveIn: async (src, rel) => { fs.renameSync(fromUri(src), abs(rel)); return { size: fs.statSync(abs(rel)).size }; },
    download: async (url, rel) => {
      const body = remote.get(url);
      if (!body) throw new Error('404');
      fs.writeFileSync(abs(rel), body);
      return { size: body.length };
    },
    remove: async (rel) => { fs.rmSync(abs(rel), { force: true }); },
    rename: async (rel, to) => { fs.renameSync(abs(rel), abs(to)); },
    exists: (rel) => fs.existsSync(abs(rel)),
    list: (rel) => (fs.existsSync(abs(rel)) ? fs.readdirSync(abs(rel)).map((name) => ({ name, size: fs.statSync(path.join(abs(rel), name)).size })) : []),
  };
}

/* ------------------------------------------------------------------ */
describe('PingUp/ folder paths', () => {
  const root = 'file:///data/user/0/app.pingup.mobile/files/PingUp/';
  it('accepts only files inside the private PingUp folder', () => {
    assert.equal(isInsidePingUp(root + 'Media/Sent/a.jpg', root), true);
    assert.equal(isInsidePingUp(root + 'Recordings/call.m4a', root), true);
    for (const bad of [
      root + '../secrets.db',
      root + 'Media/%2e%2e/%2e%2e/x',
      root + 'Media\\..\\x',
      'file:///data/user/0/app.pingup.mobile/files/PingUpEvil/a.jpg',
      'file:///sdcard/DCIM/Camera/a.jpg',
      'https://evil.example/PingUp/a.jpg',
      root + 'Media//a.jpg',
    ]) assert.equal(isInsidePingUp(bad, root), false, bad);
  });
  it('names files safely and dates logs', () => {
    assert.equal(relPath('sent', 'x.jpg'), 'Media/Sent/x.jpg');
    assert.equal(relPath('recordings', 'r.m4a'), 'Recordings/r.m4a');
    assert.match(mediaFileName('abc-123', 'image/jpeg'), /^abc-123\.jpg$/);
    assert.doesNotMatch(safeFileName('../../etc/passwd'), /[\\/]|\.\./);
    assert.equal(logFileName(new Date(2026, 11, 9)), 'pingup-2026-12-09.log');
    const now = new Date(2026, 11, 19);
    assert.deepEqual(expiredLogs(['pingup-2026-12-19.log', 'pingup-2026-12-12.log', 'pingup-2026-12-11.log', 'notes.txt'], now, 7), ['pingup-2026-12-12.log', 'pingup-2026-12-11.log'], 'keeps 7 daily files: today + the 6 before');
  });
});

describe('media store: SQLite catalogue + private files + ACK', () => {
  const remote = new Map<string, Buffer>([['https://cdn.example/m/photo.jpg', Buffer.alloc(1200, 7)], ['https://cdn.example/m/doc.pdf', Buffer.alloc(800, 3)]]);
  const setup = async () => {
    const files = tempFiles(remote);
    const acks: string[] = [];
    const catalog = createCatalog(sqlite());
    const store = createMediaStore({ files, catalog, ack: (id) => acks.push(id), now: () => 1_700_000_000_000 });
    await store.hydrate();
    return { files, catalog, store, acks };
  };

  it('keeps a sent copy in Media/Sent and links it to the server id and URL', async () => {
    const { files, store, catalog } = await setup();
    const pick = path.join(os.tmpdir(), `pick-${Date.now()}.jpg`);
    fs.writeFileSync(pick, Buffer.alloc(500, 1));
    const uri = await store.saveSent({ clientId: 'c1', chatId: 'chat', localUri: pathToFileURL(pick).href, mimeType: 'image/jpeg' });
    fs.rmSync(pick);
    assert.ok(uri.startsWith(files.rootUri + 'Media/Sent/'));
    assert.equal(store.localUri({ clientId: 'c1' }), uri);
    await store.linkSent('c1', 'msg-1', 'https://cdn.example/m/sent.jpg');
    assert.equal(store.localUri({ id: 'msg-1' }), uri);
    // a forwarded copy points at the same URL → found without re-downloading or re-uploading
    assert.equal(store.localUri({ id: 'fwd-9', url: 'https://cdn.example/m/sent.jpg' }), uri);
    assert.equal((await catalog.listMedia('sent')).length, 1);
  });

  it('downloads a received file once into Media/Received, records it and ACKs it', async () => {
    const { files, store, acks, catalog } = await setup();
    const input = { messageId: 'm-r1', chatId: 'chat', url: 'https://cdn.example/m/photo.jpg', mimeType: 'image/jpeg' };
    const [a, b] = await Promise.all([store.ensureReceived(input), store.ensureReceived(input)]);
    assert.equal(a, b);
    assert.ok(a?.startsWith(files.rootUri + 'Media/Received/'));
    assert.deepEqual(acks, ['m-r1']);
    const row = (await catalog.listMedia('received'))[0];
    assert.equal(row.size, 1200);
    assert.equal(row.mime_type, 'image/jpeg');
    assert.equal(row.status, 'done');
    // expired cloud copy and nothing local → nothing to show, no ACK
    assert.equal(await store.ensureReceived({ ...input, messageId: 'm-gone', url: 'https://cdn.example/m/gone.jpg', expired: true }), undefined);
    // a failed download leaves no partial file behind
    assert.equal(await store.ensureReceived({ ...input, messageId: 'm-404', url: 'https://cdn.example/m/404.jpg' }), undefined);
    assert.equal(files.list('Media/Received').length, 1);
    assert.deepEqual(acks, ['m-r1']);
  });

  it('delete for everyone removes the local file and its row; usage + clear folder', async () => {
    const { files, store, catalog } = await setup();
    await store.ensureReceived({ messageId: 'm1', chatId: 'c', url: 'https://cdn.example/m/photo.jpg', mimeType: 'image/jpeg' });
    await store.ensureReceived({ messageId: 'm2', chatId: 'c', url: 'https://cdn.example/m/doc.pdf', mimeType: 'application/pdf', fileName: 'Report.pdf' });
    let u = await store.usage();
    assert.equal(u.received.count, 2);
    assert.equal(u.received.bytes, 2000);
    assert.equal(await store.removeForMessage('m1'), true);
    assert.equal(store.localUri({ id: 'm1' }), undefined);
    assert.equal(files.list('Media/Received').length, 1);
    assert.equal((await catalog.listMedia()).length, 1);
    assert.equal(await store.clearFolder('received'), 1);
    u = await store.usage();
    assert.equal(u.total, 0);
    assert.equal((await catalog.listMedia()).length, 0);
  });

  it('call recordings live only in PingUp/Recordings with rename + delete', async () => {
    const { files, store } = await setup();
    const tmp = path.join(os.tmpdir(), `rec-${Date.now()}.m4a`);
    fs.writeFileSync(tmp, Buffer.alloc(3000, 9));
    const row = await store.saveRecording({ tempUri: pathToFileURL(tmp).href, callId: 'call-1', title: 'Call with Priya', peerName: 'Priya', media: 'voice', durationSec: 61.4, mimeType: 'audio/mp4' });
    assert.ok(row.rel_path.startsWith('Recordings/') && row.rel_path.endsWith('.m4a'));
    assert.equal(fs.existsSync(tmp), false, 'moved, not copied');
    assert.equal(row.duration_sec, 61);
    assert.ok(isInsidePingUp(store.recordingUri(row), files.rootUri));
    assert.equal(await store.renameRecording(row.id, '  Standup notes  '), true);
    assert.equal((await store.listRecordings())[0].title, 'Standup notes');
    assert.equal((await store.usage()).recordings.bytes, 3000);
    await store.deleteRecording(row.id);
    assert.equal((await store.listRecordings()).length, 0);
    assert.equal(files.list('Recordings').length, 0);
  });
});

describe('error log: redaction, rotation, size', () => {
  function memSink() {
    const files = new Map<string, string>();
    const sink: LogSink = {
      append: async (n, l) => { files.set(n, (files.get(n) ?? '') + l); },
      list: () => [...files].map(([name, s]) => ({ name, size: s.length })),
      remove: async (n) => { files.delete(n); },
      read: async (n) => files.get(n) ?? '',
      uriOf: (n) => `file:///PingUp/Logs/${n}`,
    };
    return { sink, files };
  }
  const SECRETS = ['hunter2-password', '482913', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlLXZhbHVl', 'priya@example.com', '+919876543210', '9876543210', 'meet me at 6 near the gate', 'sk_live_51Habc0123456789abcdef'];

  it('never writes passwords, OTPs, tokens, emails, phone numbers or message bodies', async () => {
    const { sink, files } = memSink();
    const log = createLogger({ sink, now: () => new Date(2026, 11, 19, 10) });
    log.error('login_failed', { password: SECRETS[0], otp: SECRETS[1], email: SECRETS[3], status: 401, errorCode: 'bad_credentials' });
    log.warn('api_failure', { url: `https://api.pingup.app/v1/auth?token=${SECRETS[2]}`, headers: { Authorization: `Bearer ${SECRETS[2]}` }, status: 500 });
    log.event('socket_disconnect', { reason: `transport close for ${SECRETS[4]} / ${SECRETS[5]}` });
    log.error('send_failed', { message: { text: SECRETS[6], body: SECRETS[6] }, apiKey: SECRETS[7], err: new Error(`failed for ${SECRETS[3]} code ${SECRETS[1]}`) });
    await log.flush();
    const text = [...files.values()].join('');
    for (const s of SECRETS) assert.equal(text.includes(s), false, `leaked: ${s}`);
    // what's useful stays
    for (const keep of ['login_failed', 'bad_credentials', '401', 'api_failure', '500', 'socket_disconnect', 'send_failed']) assert.ok(text.includes(keep), keep);
    assert.match(text, /\[redacted\]|\[jwt\]|\[email\]|\[phone\]/i);
  });

  it('redact/scrub helpers are deep, bounded and safe on odd input', () => {
    assert.doesNotMatch(scrubString(`otp is 123456 for a@b.co`), /123456|a@b\.co/);
    const deep = redact({ a: { b: { c: { d: { e: { f: { password: 'x' } } } } } } });
    assert.doesNotMatch(JSON.stringify(deep), /"x"/);
    const cyclic: Record<string, unknown> = { name: 'n' };
    cyclic.self = cyclic;
    assert.doesNotThrow(() => JSON.stringify(redact(cyclic)));
  });

  it('rotates daily files and deletes logs older than 7 days', async () => {
    const { sink, files } = memSink();
    files.set('pingup-2026-12-01.log', 'old\n');
    files.set('pingup-2026-12-15.log', 'recent\n');
    const log = createLogger({ sink, now: () => new Date(2026, 11, 19, 9) });
    log.warn('x');
    await log.flush();
    assert.deepEqual([...files.keys()].sort(), ['pingup-2026-12-15.log', 'pingup-2026-12-19.log']);
    const s = await log.summary();
    assert.equal(s.warnings, 1);
    await log.clear();
    assert.equal(files.size, 0);
  });
});

describe('self chat + forwarding (mappers / reducer)', () => {
  const me = 'u-me';
  const base: MessageDTO = { id: 'm1', chatId: 'c-self', senderId: me, kind: 'text', text: 'note to self', createdAt: new Date().toISOString(), status: 'sent', reactions: [] } as unknown as MessageDTO;
  it('self chat maps to "You" with only me as member', () => {
    const c = toChat({ id: 'c-self', type: 'direct', isSelf: true, title: 'You', members: [{ id: me }], lastMessage: null, unread: 0, updatedAt: new Date().toISOString() } as unknown as ChatDTO, me, Date.now());
    assert.equal(c.isSelf, true);
    assert.equal(c.avatarId, 'me');
    assert.deepEqual(c.memberIds, ['me']);
  });
  it('forwarded messages keep the flag and reuse the same media URL', () => {
    const fwd = toMessage({ ...base, id: 'm2', forwarded: true, kind: 'image', text: null, media: { url: 'https://cdn.example/m/sent.jpg', key: 'message/u/2026/12/x.jpg', mimeType: 'image/jpeg', size: 10 } } as unknown as MessageDTO, me);
    assert.equal(fwd.forwarded, true);
    assert.equal(fwd.media?.url, 'https://cdn.example/m/sent.jpg');
    const expired = toMessage({ ...base, id: 'm3', kind: 'image', media: { url: '', mimeType: 'image/jpeg', size: 10, expired: true } } as unknown as MessageDTO, me);
    assert.equal(expired.media?.expired, true);
    const doc = toMessage({ ...base, id: 'm4', kind: 'document', text: null, media: { url: 'https://cdn.example/m/d.pdf', mimeType: 'application/pdf', size: 1, fileName: 'Plan.pdf' } } as unknown as MessageDTO, me);
    assert.equal(doc.kind, 'document');
    assert.equal(doc.media?.fileName, 'Plan.pdf');
  });
  it('self-chat offline queue goes pending (clock) → sent', () => {
    let s = initialState({ live: true });
    s = reducer(s, { type: 'ADD_MESSAGE', message: { id: 'l1', clientId: 'l1', chatId: 'c-self', senderId: 'me', kind: 'text', text: 'x', createdAt: 1, status: 'pending', local: true } });
    assert.equal(s.messages['c-self'][0].status, 'pending');
    s = reducer(s, { type: 'UPSERT_MESSAGE', message: { id: 'srv-1', clientId: 'l1', chatId: 'c-self', senderId: 'me', kind: 'text', text: 'x', createdAt: 2, status: 'sent' }, now: 3 });
    assert.equal(s.messages['c-self'].length, 1);
    assert.equal(s.messages['c-self'][0].status, 'sent');
  });
});

describe('call recording consent + screen share state', () => {
  const call = (p: Partial<ActiveCall> = {}): ActiveCall => ({ personId: 'p', media: 'voice', startedAt: 0, callId: 'k1', phase: 'connected', ...p });
  const rec = (by: 'me' | 'peer', mode: 'manual' | 'auto' = 'manual') => ({ by, mode, startedAt: 1 });

  it('starts my recorder only for my recording; chime on both sides', () => {
    assert.deepEqual(recordingTransition(call(), call({ recording: rec('me') })), { recorder: 'start', chime: true });
    assert.deepEqual(recordingTransition(call(), call({ recording: rec('peer') })), { recorder: null, chime: true });
    assert.deepEqual(recordingTransition(call({ recording: rec('me') }), call({ recording: rec('me') })), { recorder: null, chime: false });
  });
  it('stop saves, decline discards, hang-up saves', () => {
    assert.equal(recordingTransition(call({ recording: rec('me') }), call({ recordingEnded: 'stopped' })).recorder, 'save');
    assert.equal(recordingTransition(call({ recording: rec('me') }), call({ recordingEnded: 'declined' })).recorder, 'discard');
    assert.equal(recordingTransition(call({ recording: rec('me') }), null).recorder, 'save');
    assert.equal(recordingTransition(call({ recording: rec('peer') }), call({ recordingEnded: 'declined' })).recorder, null);
  });
  it('auto-record: once per call, only when connected 1-to-1, never after a decline', () => {
    const auto = { ...DEFAULT_CALL_PREFS, recordingMode: 'auto' as const };
    assert.equal(DEFAULT_CALL_PREFS.recordingMode, 'manual');
    assert.equal(shouldAutoRecord(call(), DEFAULT_CALL_PREFS, new Set()), false);
    assert.equal(shouldAutoRecord(call(), auto, new Set()), true);
    assert.equal(shouldAutoRecord(call(), auto, new Set(['k1'])), false);
    assert.equal(shouldAutoRecord(call({ phase: 'ringing' }), auto, new Set()), false);
    assert.equal(shouldAutoRecord(call({ media: 'group' }), auto, new Set()), false);
    assert.equal(shouldAutoRecord(call({ recordingEnded: 'declined' }), auto, new Set()), false);
  });
  it('both sides see who is recording', () => {
    assert.match(recordingLabel(rec('peer'), 'Priya')!, /Priya/);
    assert.match(recordingLabel(rec('me'), 'Priya')!, /you/);
    assert.equal(recordingLabel(undefined, 'Priya'), null);
  });
  it('reducer keeps recording / screen-share / low data state per call', () => {
    let s = initialState({ live: true });
    s = reducer(s, { type: 'SET_CALL', call: call() });
    s = reducer(s, { type: 'PATCH_CALL', callId: 'k1', patch: { recording: rec('peer', 'auto'), screenShare: 'peer', lowData: true } });
    assert.equal(s.activeCall?.recording?.mode, 'auto');
    assert.equal(s.activeCall?.screenShare, 'peer');
    s = reducer(s, { type: 'PATCH_CALL', callId: 'other', patch: { screenShare: undefined } });
    assert.equal(s.activeCall?.screenShare, 'peer', 'a stale call id is ignored');
    s = reducer(s, { type: 'PATCH_CALL', callId: 'k1', patch: { recording: undefined, recordingEnded: 'declined', screenShare: undefined } });
    assert.equal(s.activeCall?.recording, undefined);
    assert.equal(s.activeCall?.recordingEnded, 'declined');
    s = reducer(s, { type: 'SET_CALL_PREFS', prefs: { lowData: true } });
    assert.deepEqual(s.callPrefs, { lowData: true, recordingMode: 'manual' });
  });
});

describe('low-bandwidth calls', () => {
  const SDP = [
    'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 103 111 9 0',
    'a=rtpmap:103 ISAC/16000', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=0', 'a=rtpmap:9 G722/8000', 'a=rtpmap:0 PCMU/8000',
    'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=rtpmap:96 VP8/90000', '',
  ].join('\r\n');
  it('puts Opus first with FEC + DTX + capped bitrate, video untouched', () => {
    const out = preferOpus(SDP, { maxAverageBitrate: 16_000 });
    assert.match(out, /m=audio 9 UDP\/TLS\/RTP\/SAVPF 111 103 9 0\r\n/);
    assert.deepEqual({ ...opusParams(out) }, { minptime: '10', useinbandfec: '1', usedtx: '1', maxaveragebitrate: '16000', stereo: '0', 'sprop-stereo': '0' });
    assert.ok(out.includes('m=video 9 UDP/TLS/RTP/SAVPF 96'));
    assert.ok(out.includes('\r\n') && !/[^\r]\n/.test(out));
    // no fmtp line yet → one is added; no Opus → unchanged
    const noFmtp = preferOpus(SDP.replace('a=fmtp:111 minptime=10;useinbandfec=0\r\n', ''));
    assert.equal(opusParams(noFmtp)?.useinbandfec, '1');
    const noOpus = SDP.replace('a=rtpmap:111 opus/48000/2\r\n', '');
    assert.equal(preferOpus(noOpus), noOpus);
  });
  it('classifies links and only recovers after sustained good samples', () => {
    assert.equal(classify({ lossPct: 0.5, rttMs: 80, jitterMs: 10 }), 'good');
    assert.equal(classify({ lossPct: 3, rttMs: 80, jitterMs: 10 }), 'fair');
    assert.equal(classify({ lossPct: 1, rttMs: 900, jitterMs: 10 }), 'poor');
    const t = new QualityTracker();
    assert.equal(t.push('poor'), 'poor');
    assert.equal(t.push('good'), 'poor');
    assert.equal(t.push('good'), 'poor');
    assert.equal(t.push('good'), 'fair');
    t.push('good'); t.push('good');
    assert.equal(t.push('good'), 'good');
  });
  it('reads loss from counter deltas and RTT from the nominated pair', () => {
    const snap = (lost: number, recv: number) => [
      { type: 'inbound-rtp', kind: 'audio', packetsLost: lost, packetsReceived: recv, jitter: 0.012 },
      { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.25 },
    ];
    const first = readStats(snap(0, 100));
    const second = readStats(snap(10, 190), first.counters);
    assert.equal(Math.round(second.sample.lossPct), 10);
    assert.equal(second.sample.rttMs, 250);
    assert.equal(second.sample.jitterMs, 12);
  });
  it('adapts video and keeps voice first; low data = audio-only', () => {
    assert.equal(videoProfile('good').enabled, true);
    assert.ok(videoProfile('poor').maxBitrate < videoProfile('fair').maxBitrate);
    assert.ok(videoProfile('poor').scaleResolutionDownBy > videoProfile('good').scaleResolutionDownBy);
    assert.equal(videoProfile('good', { lowData: true }).enabled, false);
    assert.ok(audioBitrate('poor') >= 16_000);
  });
  it('ICE fallback from env: valid STUN/TURN only, TURN needs credentials', () => {
    assert.deepEqual(iceFromEnv({}), [{ urls: DEFAULT_STUN }]);
    assert.deepEqual(iceFromEnv({ EXPO_PUBLIC_STUN_URL: 'stun:a.example:3478, http://bad' }), [{ urls: ['stun:a.example:3478'] }]);
    assert.equal(iceFromEnv({ EXPO_PUBLIC_TURN_URL: 'turn:t.example:3478' }).length, 1);
    assert.deepEqual(iceFromEnv({ EXPO_PUBLIC_TURN_URL: 'turns:t.example:5349', EXPO_PUBLIC_TURN_USERNAME: 'u', EXPO_PUBLIC_TURN_CREDENTIAL: 'p' })[1], { urls: ['turns:t.example:5349'], username: 'u', credential: 'p' });
  });
});
