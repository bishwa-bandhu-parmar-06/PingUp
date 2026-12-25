/// <reference types="node" />
/** The small fixes: an unreadable keystore, refused logouts, wiped lists, old signing keys, released cameras, view-once
 *  photos, and texts in the app's language. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { setLocale, translate } from '@/i18n/core';
import type { Locale } from '@/i18n/locales';
import { onBackOnline, setConnectivity } from '@/lib/connectivity';
import { createE2ee, type KeysApi } from '@/lib/e2ee/client';
import type { PreKeyBundle } from '@/lib/e2ee/x3dh';
import { REASON_KEYS, REPORT_REASONS, REPORT_STATUS_KEYS } from '@/lib/legal';
import { createLocalStore, reloadLocalStores, type ExtrasDb } from '@/lib/localExtras';
import { formatCooldown } from '@/lib/pinLockout';
import { endStream, endTrack } from '@/lib/rtc/endMedia';
import { ApiError, createApiClient, type StoredSession, type TokenStorage } from '../src/services/api/client';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const src = (p: string) => read(`src/${p}`);
const LANGS: Locale[] = ['hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'ml', 'pa'];

describe('the session', () => {
  const answer = (status: number, body: unknown = null) => new Response(body === null ? null : JSON.stringify(body), { status });
  function setup(respond: () => Response) {
    let broken = false;
    let value: StoredSession | null = { refreshToken: 'r1', deviceId: 'd', userId: 'u1' };
    const storage: TokenStorage = {
      get: async () => { if (broken) throw new Error('keystore'); return value; },
      set: async (v) => { value = v; },
      clear: async () => { value = null; },
    };
    const ended: string[] = [];
    let queued: string[] = [];
    const api = createApiClient({
      baseUrl: 'http://api.test', storage, fetch: (async () => respond()) as unknown as typeof fetch, onSessionEnded: (r) => ended.push(r),
      revokeQueue: { get: async () => queued, set: async (t) => { queued = t; } },
    });
    return { api, ended, stored: () => value, queue: () => queued, breakIt: (on: boolean) => { broken = on; } };
  }

  it('a keystore that can’t be read just now is like being offline, never a sign-out', async () => {
    const t = setup(() => answer(200, { accessToken: 'a', refreshToken: 'r2', expiresIn: 1800, deviceId: 'd', user: { id: 'u1' } }));
    t.breakIt(true);
    const err = await t.api.request('/users/me').catch((e: unknown) => e);
    assert.ok(err instanceof ApiError && err.isNetwork);
    assert.equal(await t.api.hasSession(), true);
    assert.equal(await t.api.currentUserId(), undefined);
    assert.deepEqual([t.ended, t.stored()?.refreshToken], [[], 'r1']);
    t.breakIt(false);
    await t.api.request('/users/me');
    assert.equal(t.stored()?.refreshToken, 'r2');
  });

  it('a logout refused for too many requests is sent again later', async () => {
    let status = 429;
    const t = setup(() => (status === 204 ? answer(204) : answer(status, { error: { code: 'rate_limited', message: 'x' } })));
    await t.api.logout();
    assert.deepEqual([t.stored(), t.queue(), t.ended], [null, ['r1'], ['logged_out']]);
    await t.api.flushRevokes();
    assert.deepEqual(t.queue(), ['r1']);
    status = 204;
    await t.api.flushRevokes();
    assert.deepEqual(t.queue(), []);
  });
});

it('lists still in memory are forgotten once the database is wiped', async () => {
  const saved = new Map<string, string>();
  const db: ExtrasDb = { owner: 'u1', getExtra: async (k) => saved.get(k) ?? null, setExtra: async (k, v) => { if (v === null) saved.delete(k); else saved.set(k, v); } };
  const store = createLocalStore<string[]>('small', (r) => r as string[], [], () => db);
  await store.set(['old']);
  saved.clear();
  reloadLocalStores();
  assert.deepEqual(await store.loaded(), []);
  await store.set((cur) => [...cur, 'new']);
  assert.deepEqual(JSON.parse(saved.get('small')!), ['new']);
  const wipe = src('lib/accountWipe.ts');
  assert.ok(wipe.indexOf('reloadLocalStores()') > wipe.indexOf('DELETE FROM'));
});

describe('a first message scheduled weeks ahead', () => {
  const DAY = 86_400_000;
  function phones() {
    let now = 1_800_000_000_000;
    const keys = new Map<string, PreKeyBundle>();
    const phone = (id: string) => {
      const m = new Map<string, string>();
      const kv = { get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); }, list: async (p: string) => [...m.keys()].filter((k) => k.startsWith(p)) };
      const api: KeysApi = {
        uploadBundle: async (b) => { keys.set(id, { userId: id, registrationId: b.registrationId, identityKey: b.identityKey, signedPreKey: b.signedPreKey }); return { count: 100 }; },
        fetchBundle: async (u) => keys.get(u)!,
        count: async () => ({ count: 100, identityKey: keys.get(id)?.identityKey ?? null, signedPreKeyId: keys.get(id)?.signedPreKey.keyId ?? null }),
        identities: async (ids) => Object.fromEntries(ids.map((i) => [i, keys.get(i)?.identityKey ?? null])),
      };
      return { e2ee: createE2ee({ kv: kv as never, keys: api, myId: () => id, now: () => now } as never), raw: m };
    };
    return { alice: phone('alice'), bob: phone('bob'), pass: (days: number) => { now += days * DAY; } };
  }
  /** Alice writes, then Bob uses the app every 8 days (his key changes each time) for `days` */
  async function openedAfter(days: number) {
    const p = phones();
    await p.alice.e2ee.ensureKeys();
    await p.bob.e2ee.ensureKeys();
    const env = await p.alice.e2ee.encryptDirect('bob', { t: 'msg', chatId: 'c', id: 'm', kind: 'text', text: 'hello', at: 1 });
    for (let d = 0; d < days; d += 8) { p.pass(8); await p.bob.e2ee.ensureKeys(); }
    const got = await p.bob.e2ee.decrypt({ senderId: 'alice', chatId: 'c', type: env.type, body: env.body });
    return { got, bob: p.bob };
  }
  it('opens after 30 days of waiting to go out and nearly 30 more on the server', async () => {
    const { got } = await openedAfter(56);
    assert.equal(got?.t === 'msg' && got.text, 'hello');
  });
  it('but old keys aren’t kept for ever', async () => {
    await assert.rejects(openedAfter(120), /unknown_signed_prekey/);
  });
});

describe('camera and microphone', () => {
  const track = (log: string[], name: string, old = false) => ({ stop: () => log.push(`stop ${name}`), ...(old ? {} : { release: () => log.push(`release ${name}`) }) }) as never;
  it('are released, not only turned off', () => {
    const log: string[] = [];
    endTrack(track(log, 'a'));
    endTrack(track(log, 'old', true));
    const [mic, cam] = [track(log, 'mic'), track(log, 'cam')];
    endStream({ getTracks: () => [mic, cam], release: (tracks: boolean) => log.push(`stream ${tracks}`) } as never);
    assert.deepEqual(log, ['stop a', 'release a', 'stop old', 'stop mic', 'stop cam', 'stream true']);
  });
  it('a track that moved to the call’s own stream stays on', () => {
    const log: string[] = [];
    endStream({ getTracks: () => [track(log, 'cam')], release: (tracks: boolean) => log.push(`stream ${tracks}`) } as never, { tracks: false });
    assert.deepEqual(log, ['stream false']);
  });
  it('are released only after the connections closed', () => {
    const stop = src('lib/rtc/engine.ts').split('    stop() {\n')[1];
    assert.ok(stop.indexOf('pc?.close()') < stop.indexOf('endStream(local)'));
    const room = src('lib/groupCall.ts').split('function stopMedia() {')[1];
    assert.ok(room.indexOf('dropPeer(id)') < room.indexOf('endStream(local)'));
  });
  it('the screen share’s rotation sensor is turned off with it, in release builds too', () => {
    const kt = read('modules/pingup-pip/android/src/main/java/app/pingup/pip/PingUpScreenModule.kt');
    assert.match(kt.split('private fun stopAll()')[1].split('\n  }')[0], /rotation\?\.disable\(\)/);
    assert.match(read('modules/pingup-pip/android/consumer-rules.pro'), /-keep class com\.oney\.WebRTCModule\.ScreenCaptureController /);
  });
});

it('a view-once photo counts as opened while it shows; its file goes when the viewer closes', () => {
  const v = src('app/media-viewer.tsx');
  assert.match(v, /if \(onceShown && onceChat\) markOpened\(onceChat, onceShown\);/);
  // nothing that changes while it shows may run this clean-up
  assert.match(v, /return \(\) => void getMediaStore\(\)\?\.removeForMessage\(onceShown\)\.catch\(\(\) => \{\}\);\n  \}, \[onceShown\]\);/);
});

it('a forwarded sticker stays a sticker and a forwarded link keeps its preview', () => {
  const f = src('store/secure.ts').split('    forward(sources')[1].split('sent++')[0];
  assert.match(f, /sticker: s\.sticker, linkPreview: s\.linkPreview/);
});

it('back online is told once each time the connection returns', () => {
  let n = 0;
  const off = onBackOnline(() => { n++; });
  setConnectivity({ live: true, online: false });
  setConnectivity({ live: true, online: true });
  setConnectivity({ live: true, online: true });
  assert.equal(n, 1);
  setConnectivity({ live: true, online: false });
  off();
  setConnectivity({ live: true, online: true });
  assert.equal(n, 1);
});

it('My reports and the chat lock wait are in the app’s language', () => {
  try {
    const en = Object.values(REPORT_STATUS_KEYS).map((k) => translate(k, undefined, 'en'));
    for (const l of LANGS) {
      const own = Object.values(REPORT_STATUS_KEYS).map((k) => translate(k, undefined, l));
      assert.ok(own.every((x, i) => x && x !== en[i]), l);
    }
    for (const r of REPORT_REASONS) assert.equal(translate(REASON_KEYS[r.value][0], undefined, 'en').length > 0, true);
    setLocale('hi');
    assert.notEqual(formatCooldown(90_000), '1m 30s');
  } finally { setLocale('en'); }
});

it('Back closes a search or panel only on the screen in front', () => {
  for (const f of ['components/InputBar.tsx', 'app/create-group.tsx', 'app/new-chat.tsx', 'app/chat/[id].tsx', 'app/(tabs)/calls.tsx']) {
    const parts = src(f).split('BackHandler.addEventListener(').slice(0, -1);
    for (const p of parts) assert.ok(p.lastIndexOf('useFocusEffect(useCallback(') > p.lastIndexOf('  useEffect('), f);
  }
});
