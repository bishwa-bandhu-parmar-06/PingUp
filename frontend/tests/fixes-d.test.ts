/// <reference types="node" />
/** Calls: only one of microphone / camera allowed, ringing that never ends, broken group connections, reminders of
 *  scheduled calls, calls after a crash. react-native-webrtc and expo-notifications are small fakes. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import type { CallEvent } from '../src/lib/callLinks';

const load = createRequire(__filename);
const tick = () => new Promise<void>((r) => setTimeout(r, 5));

class Track {
  enabled = true;
  stopped = false;
  constructor(public kind: 'audio' | 'video') {}
  stop() { this.stopped = true; }
  addEventListener() {}
}
class Stream {
  constructor(public tracks: Track[]) {}
  getTracks() { return this.tracks; }
  addTrack(t: Track) { this.tracks.push(t); }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
  toURL() { return 'stream'; }
}
/** what the person allowed: like the real library, a capture succeeds with whatever is left */
let allowed = { audio: true, video: true };
let streams: Stream[] = [];
let pcs: PC[] = [];
/** the permission box stays open until this resolves */
let asking: Promise<void> | null = null;
let captures = 0;
class PC {
  tracks: Track[] = [];
  signalingState = 'stable';
  connectionState = 'new';
  localDescription: unknown = null;
  offers: Record<string, unknown>[] = [];
  listeners: Record<string, ((e: object) => void)[]> = {};
  constructor() { pcs.push(this); }
  addEventListener(ev: string, cb: (e: object) => void) { (this.listeners[ev] ??= []).push(cb); }
  become(state: string) { this.connectionState = state; for (const l of this.listeners.connectionstatechange ?? []) l({}); }
  addTrack(t: Track) { this.tracks.push(t); return { getParameters: () => ({ encodings: [] }) }; }
  async createOffer(o: Record<string, unknown>) { this.offers.push(o); return { type: 'offer', sdp: 'offer' }; }
  async createAnswer() { return { type: 'answer', sdp: 'answer' }; }
  async setLocalDescription(d: { type: string }) { this.localDescription = d; this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'; }
  async setRemoteDescription(d: { type: string }) { this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'; }
  async addIceCandidate() {}
  async getStats() { return new Map(); }
  close() {}
}
class Plain { constructor(o: object) { Object.assign(this, o); } }

let alarms: string[] = [];
const fakes: Record<string, unknown> = {
  'react-native': { NativeModules: { WebRTCModule: {} }, Platform: { OS: 'android' }, TurboModuleRegistry: { get: () => null } },
  'react-native-webrtc': {
    RTCPeerConnection: PC, RTCSessionDescription: Plain, RTCIceCandidate: Plain,
    mediaDevices: {
      getUserMedia: async (c: { audio: unknown; video: unknown }) => {
        captures += 1;
        await asking;
        const tracks = (['audio', 'video'] as const).filter((k) => c[k] && allowed[k]).map((k) => new Track(k));
        if (!tracks.length) throw new Error('denied');
        const s = new Stream(tracks);
        streams.push(s);
        return s;
      },
    },
  },
  'expo-constants': { __esModule: true, default: { executionEnvironment: 'bare' }, ExecutionEnvironment: { StoreClient: 'storeClient' } },
  './notificationsLib': {
    notificationsLib: () => ({
      SchedulableTriggerInputTypes: { DATE: 'date' },
      scheduleNotificationAsync: async (n: { identifier: string }) => { await tick(); alarms.push(n.identifier); },
      getAllScheduledNotificationsAsync: async () => alarms.map((identifier) => ({ identifier })),
      cancelScheduledNotificationAsync: async (id: string) => { alarms = alarms.filter((a) => a !== id); },
    }),
  },
  './notifySettings': { notifySettings: { get: () => ({}) } },
  './notifySettingsCore': { channelSpecs: () => [] },
};
type Loader = { _load: (id: string, ...rest: unknown[]) => unknown };
const loader = Module as unknown as Loader;
const original = loader._load;
loader._load = function (id, ...rest) { return id in fakes ? fakes[id] : original.call(this, id, ...rest); };

const { groupCall } = load('../src/lib/groupCall') as typeof import('../src/lib/groupCall');
const { createCallEngine } = load('../src/lib/rtc/engine') as typeof import('../src/lib/rtc/engine');
const { createCallReminders } = load('../src/lib/callEventReminders') as typeof import('../src/lib/callEventReminders');
const alarmsLib = load('../src/lib/callEventAlarms') as typeof import('../src/lib/callEventAlarms');
const { endCallsAfterCrash, noteDirectCall } = load('../src/lib/rtc/crashEnd') as typeof import('../src/lib/rtc/crashEnd');
const { crashEntries } = load('../src/lib/crashReport') as typeof import('../src/lib/crashReport');
const { errorName, formatLine } = load('../src/lib/logger') as typeof import('../src/lib/logger');

let sent: { event: string; data: Record<string, unknown> }[] = [];
let toasts: string[] = [];
let fire: (event: string, data: Record<string, unknown>) => void = () => {};
let media: 'voice' | 'video' = 'voice';
after(() => groupCall.leave());

async function reset(me = 'm') {
  allowed = { audio: true, video: true };
  asking = null;
  captures = 0;
  await groupCall.leave();
  groupCall.stopRinging(groupCall.getState().incoming?.roomId);
  streams = []; pcs = []; sent = []; toasts = [];
  groupCall.attach({
    emit: async (event, data) => {
      sent.push({ event, data });
      const room = { roomId: 'room', media, hostId: me, chatId: null, linkCode: null, joined: [me], ringing: [], knocking: [] };
      return { ok: true, data: event === 'gcall:start' ? room : {} } as never;
    },
    on: (cb) => { fire = cb; return () => {}; },
  }, { myId: me, iceServers: async () => [], toast: (m) => toasts.push(m) });
}
const offerFrom = async (from: string) => {
  fire('gcall:signal', { roomId: 'room', from, kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
  await tick(); await tick();
};

describe('95: only the microphone or only the camera was allowed', () => {
  const start = async (kind: 'voice' | 'video') => {
    const e = createCallEngine();
    e.attach({ sendSignal: async () => {}, onSignal: () => () => {} });
    const ok = await e.start({ callId: 'c', media: kind, outgoing: true, lowData: false, iceServers: [] });
    return { e, ok };
  };
  beforeEach(() => reset());

  it('one-to-one: no microphone ends the call and frees the camera', async () => {
    allowed.audio = false;
    const { e, ok } = await start('video');
    assert.equal(ok, false);
    assert.equal(e.getState().mediaError, 'mic');
    assert.ok(streams.every((s) => s.tracks.every((t) => t.stopped)));
  });

  it('one-to-one: no camera goes on with sound, says so, and still asks for their video', async () => {
    allowed.video = false;
    const { e, ok } = await start('video');
    assert.equal(ok, true);
    assert.deepEqual([e.getState().mediaError, e.getState().cameraOff, e.getState().micOn], ['camera', true, true]);
    assert.deepEqual(pcs[0].offers, [{ offerToReceiveVideo: true }]);
    e.stop();
  });

  it('group: no microphone shows as muted, here and to the others, and can’t be unmuted', async () => {
    media = 'video';
    allowed.audio = false;
    await groupCall.start({ userIds: ['a'], media });
    await tick();
    const room = groupCall.getState().room!;
    assert.deepEqual([room.muted, room.micOn, room.video], [true, false, true]);
    assert.deepEqual(sent.filter((s) => s.event === 'gcall:media').map((s) => s.data), [{ roomId: 'room', muted: true, video: true, screen: false, lowData: false }]);
    assert.match(toasts[0], /can’t hear you/);
    groupCall.setMuted(false);
    await tick();
    assert.equal(groupCall.getState().room!.muted, true);
    assert.equal(toasts.length, 2);
  });

  it('group: no camera shows as camera off', async () => {
    media = 'video';
    allowed.video = false;
    await groupCall.start({ userIds: ['a'], media });
    await tick();
    const room = groupCall.getState().room!;
    assert.deepEqual([room.muted, room.micOn, room.video, room.localUrl], [false, true, false, null]);
  });
});

describe('group: allowed in Settings during the call', () => {
  const answer = async (from: string) => { fire('gcall:signal', { roomId: 'room', from, kind: 'answer', sdp: { type: 'answer', sdp: 'x' } }); await tick(); };
  const kinds = (pc: PC) => pc.tracks.map((t) => t.kind);
  const told = () => sent.filter((s) => s.event === 'gcall:media').map((s) => [s.data.muted, s.data.video]);
  const start = async (audio: boolean, video: boolean) => {
    media = 'video';
    allowed = { audio, video };
    await groupCall.start({ userIds: ['a', 'z'], media });
    await tick();
  };
  beforeEach(() => reset());

  it('unmuting opens the microphone and offers it to everyone, and to later joiners', async () => {
    await start(false, false);
    await offerFrom('a');
    await offerFrom('z');
    assert.equal(captures, 1, 'newcomers don’t ask for the microphone again');
    allowed.audio = true;
    sent = [];
    groupCall.setMuted(false);
    groupCall.setMuted(false);
    await tick(); await tick();
    assert.equal(captures, 2, 'a double tap asks once');
    assert.deepEqual(pcs.map((p) => [kinds(p), p.offers.length]), [[['audio'], 1], [['audio'], 1]]);
    const room = groupCall.getState().room!;
    assert.deepEqual([room.muted, room.micOn, room.video], [false, true, false]);
    assert.deepEqual(told(), [[false, false]]);
    assert.equal(sent.at(-1)!.event, 'gcall:media', 'the news comes after the offers');
    await offerFrom('late');
    assert.deepEqual(kinds(pcs[2]), ['audio']);
    assert.equal(captures, 2);
  });

  it('the camera joins the microphone already in use', async () => {
    await start(true, false);
    await offerFrom('a');
    allowed.video = true;
    groupCall.setVideo(true);
    await tick(); await tick();
    assert.deepEqual(kinds(pcs[0]), ['audio', 'video']);
    assert.deepEqual([groupCall.getState().room!.video, groupCall.getState().room!.localUrl], [true, 'stream']);
    assert.deepEqual(told().at(-1), [false, true]);
  });

  it('a call that ended while the phone was asking leaves nothing running', async () => {
    await start(false, true);
    allowed.audio = true;
    let allow = () => {};
    asking = new Promise((r) => { allow = r; });
    groupCall.setMuted(false);
    await groupCall.leave();
    allow();
    await tick();
    assert.equal(streams.length, 2);
    assert.ok(streams.every((s) => s.tracks.every((t) => t.stopped)));
    assert.equal(groupCall.getState().room, null);
  });

  it('both offer at once: the side that gives way offers its track again', async () => {
    await start(false, true);
    await offerFrom('a');
    await offerFrom('z');
    allowed.audio = true;
    groupCall.setMuted(false);
    await tick(); await tick();
    assert.deepEqual(pcs.map((p) => p.signalingState), ['have-local-offer', 'have-local-offer']);
    await offerFrom('a');
    await offerFrom('z');
    // "a" wins over "m", so mine goes out again; "m" wins over "z" and only repeats its offer
    assert.deepEqual(pcs.map((p) => p.offers.length), [2, 1]);
    await answer('a');
    await answer('z');
    await offerFrom('a');
    assert.deepEqual(pcs.map((p) => p.offers.length), [2, 1], 'an accepted offer isn’t repeated');
  });

  it('waits for an offer that is still unanswered', async () => {
    await start(false, true);
    await offerFrom('z');
    pcs[0].become('failed');
    await tick();
    assert.equal(pcs[0].signalingState, 'have-local-offer');
    allowed.audio = true;
    groupCall.setMuted(false);
    await tick(); await tick();
    assert.equal(pcs[0].offers.length, 1);
    await answer('z');
    assert.equal(pcs[0].offers.length, 2);
  });

  it('someone who joins later hears that I’m muted or have no camera on', async () => {
    await start(true, true);
    sent = [];
    fire('gcall:joined', { roomId: 'room', userId: 'a' });
    assert.deepEqual(told(), []);
    groupCall.setMuted(true);
    sent = [];
    fire('gcall:joined', { roomId: 'other', userId: 'a' });
    assert.deepEqual(told(), []);
    fire('gcall:joined', { roomId: 'room', userId: 'a' });
    assert.deepEqual(told(), [[true, true]]);
    await offerFrom('a');
    assert.deepEqual(told(), [[true, true], [true, true]], 'and once more when they are surely in the room');
    await offerFrom('a');
    assert.equal(told().length, 2);
    // after they lost and got back their network, they hear it again
    for (const name of ['one', 'one', 'two']) {
      fire('gcall:signal', { roomId: 'room', from: 'a', kind: 'offer', sdp: { type: 'offer', sdp: `a=ice-ufrag:${name}` } });
      await tick(); await tick(); await tick();
    }
    assert.equal(told().length, 3);
    groupCall.setMuted(false);
    groupCall.setVideo(false);
    sent = [];
    fire('gcall:joined', { roomId: 'room', userId: 'b' });
    assert.deepEqual(told(), [[false, false]]);
  });

  it('one-to-one: a camera allowed after that call ended isn’t added to the next one', async () => {
    const e = createCallEngine();
    e.attach({ sendSignal: async () => {}, onSignal: () => () => {} });
    const opts = { media: 'voice' as const, outgoing: true, lowData: false, iceServers: [] };
    await e.start({ ...opts, callId: 'one' });
    let allow = () => {};
    asking = new Promise((r) => { allow = r; });
    const p = e.upgradeToVideo();
    e.stop();
    asking = null;
    await e.start({ ...opts, callId: 'two' });
    allow();
    assert.equal(await p, 'unavailable');
    assert.ok(streams.at(-1)!.getVideoTracks().every((t) => t.stopped));
    assert.deepEqual(kinds(pcs[1]), ['audio']);
    e.stop();
  });
});

describe('129: a broken group connection', () => {
  beforeEach(async () => { media = 'voice'; await reset(); await groupCall.start({ userIds: ['a', 'z'], media }); });

  it('is restarted by exactly one side', async () => {
    await offerFrom('a');
    await offerFrom('z');
    for (const pc of pcs) pc.become('failed');
    await tick();
    // "m" restarts towards "z"; "a" restarts towards "m"
    assert.deepEqual(pcs.map((p) => p.offers), [[], [{ iceRestart: true }]]);
  });

  it('is given up after 5 tries, and starts counting again once it worked', async () => {
    await offerFrom('z');
    // each restart is answered (a restart now waits for its answer before the next one)
    const answer = async () => { fire('gcall:signal', { roomId: 'room', from: 'z', kind: 'answer', sdp: { type: 'answer', sdp: 'y' } }); await tick(); await tick(); };
    for (let i = 0; i < 8; i++) { pcs[0].become('failed'); await tick(); await answer(); }
    assert.equal(pcs[0].offers.length, 5);
    pcs[0].become('connected');
    pcs[0].become('failed');
    await tick();
    assert.equal(pcs[0].offers.length, 6);
  });

  it('the other side tries once too when it is still broken after 10 seconds', async (t) => {
    await offerFrom('a');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
    const [pc] = pcs;
    pc.become('failed');
    pc.become('connected');
    t.mock.timers.tick(11_000);
    await settle();
    assert.equal(pc.offers.length, 0, 'repaired meanwhile');
    pc.become('failed');
    t.mock.timers.tick(9_000);
    await settle();
    assert.equal(pc.offers.length, 0);
    t.mock.timers.tick(2_000);
    await settle();
    assert.deepEqual(pc.offers.map((o) => o.iceRestart), [true]);
    pc.become('failed');
    t.mock.timers.tick(20_000);
    await settle();
    assert.equal(pc.offers.length, 1, 'once');
    pc.become('connected');
    pc.become('failed');
    await groupCall.leave();
    t.mock.timers.tick(20_000);
    await settle();
    assert.equal(pc.offers.length, 1, 'not after the call');
  });
});

describe('47 / 93: ringing ends without news from the server', () => {
  const ring = (roomId: string) => fire('gcall:incoming', { roomId, media: 'voice', from: { id: 'a' }, chatId: 'g', participants: [] });
  beforeEach(() => reset());

  it('stops by itself after 45 seconds', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    ring('one');
    t.mock.timers.tick(44_000);
    assert.equal(groupCall.getState().incoming?.roomId, 'one');
    t.mock.timers.tick(2_000);
    assert.equal(groupCall.getState().incoming, null);
  });

  it('the limit of an earlier call doesn’t stop the next one, nor does an answer about another call', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    ring('one');
    t.mock.timers.tick(30_000);
    fire('gcall:ended', { roomId: 'one' });
    ring('two');
    t.mock.timers.tick(20_000);
    groupCall.stopRinging('one');
    assert.equal(groupCall.getState().incoming?.roomId, 'two');
    groupCall.stopRinging('two');
    assert.equal(groupCall.getState().incoming, null);
  });
});

describe('94 / 74: reminders of scheduled calls', () => {
  const NOW = Date.UTC(2026, 11, 24, 10);
  const ev = (id: string, inMin: number) => ({
    id, title: id, startsAt: new Date(NOW + inMin * 60_000).toISOString(), endsAt: new Date(NOW + 3 * 3600_000).toISOString(),
    media: 'voice', reminderMinutes: null, cancelled: false, going: true, isHost: true, host: null, guests: [],
  }) as unknown as CallEvent;
  let active = true;
  let server: CallEvent[] | Error = [];
  let phone: string[] | null = null;
  const make = () => createCallReminders({
    load: async () => { if (server instanceof Error) throw server; return server; },
    schedule: async (events) => { phone = events.map((e) => e.id); },
    cancel: async () => { phone = []; },
    isActive: () => active, banner: () => {}, now: () => NOW,
  });
  beforeEach(() => { active = true; server = []; phone = null; });

  it('a call I just scheduled is handed to the phone when I leave the app', async () => {
    const r = make();
    await r.plan();
    server = [ev('new', 60)];
    await r.changed('new');
    active = false;
    r.appStateChanged();
    assert.deepEqual(phone, ['new']);
    r.stop();
  });

  it('a cancelled call is forgotten even when the new list can’t be loaded', async () => {
    const r = make();
    server = [ev('a', 60), ev('b', 90)];
    await r.plan();
    active = false;
    server = new Error('offline');
    await r.changed('a', 'cancelled');
    assert.deepEqual(phone, ['b']);
    r.stop();
  });

  it('opening the app offline keeps the reminders saved earlier', async () => {
    const r = make();
    server = new Error('offline');
    await r.plan();
    active = false;
    r.appStateChanged();
    assert.equal(phone, null);
    r.stop();
  });

  it('an answer that arrives after signing out plans nothing', async () => {
    const r = make();
    active = false;
    server = [ev('a', 60)];
    const p = r.plan();
    r.stop();
    await p;
    assert.equal(phone, null);
  });

  it('cancelling while reminders are still being added leaves none', async () => {
    alarms = [];
    const adding = alarmsLib.scheduleCallEventAlarms([ev('a', 60), ev('b', 90)], NOW);
    await tick();
    await Promise.all([adding, alarmsLib.cancelCallEventAlarms()]);
    assert.deepEqual(alarms, []);
  });
});

describe('98: after a crash', () => {
  it('tells the server about both kinds of call and frees the phone, also when offline', () => {
    const steps: string[] = [];
    const end = (roomId: string | null) => endCallsAfterCrash({
      roomId, emit: async (event, d) => { steps.push(`${event} ${String(Object.values(d)[0])}`); throw new Error('offline'); },
      stopMedia: () => { steps.push('media'); }, releasePhone: () => { steps.push('phone'); },
    });
    noteDirectCall('c1');
    end(null);
    end('r1');
    assert.deepEqual(steps, ['call:end c1', 'media', 'phone', 'gcall:leave r1', 'media', 'phone']);
  });
});

describe('128: error names in the crash log', () => {
  const line = (error: string) => crashEntries(JSON.stringify([{ reason: 'crash', time: 0, error }]), 0).map((c) => formatLine(c.level, c.event, c.data, new Date(0))).join();
  it('long class names stay readable', () => {
    for (const n of ['java.lang.IndexOutOfBoundsException', 'java.util.ConcurrentModificationException', 'android.app.ForegroundServiceStartNotAllowedException', 'expo.modules.Foo$BarException']) assert.ok(line(n).includes(n), n);
  });
  it('anything else is still scrubbed', () => {
    assert.match(line('AbCdEfGhIjKlMnOpQrStUvWxYz012345'), /\[b64\]/);
    assert.match(line('java.lang.Error: call a@b.co'), /\[email\]/);
    assert.equal(errorName(undefined), undefined);
  });
});

describe('Android build', () => {
  const dir = 'modules/pingup-notify/android/src/main/java/app/pingup/notify/';
  const kt = (f: string) => readFileSync(`${dir}${f}.kt`, 'utf8');

  it('17: the call service runs the task the app registers', () => {
    const name = /TASK = "(\w+)"/.exec(kt('PingUpCallService'))![1];
    assert.ok(readFileSync('src/lib/rtc/callTask.ts', 'utf8').includes(`registerHeadlessTask('${name}'`));
    assert.match(readFileSync('src/components/CallMediaHost.tsx', 'utf8'), /import '@\/lib\/rtc\/callTask'/);
  });

  it('91: nothing stops the call service from outside', () => {
    for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(dir + f, 'utf8'), /stopService\(/, f);
  });

  it('74: a change pushed to a closed app looks for the same alarm ids the app saves', () => {
    assert.match(kt('PingUpMessagingService'), /"call-event:\$eventId:"/);
    assert.match(readFileSync('src/lib/callEventAlarms.ts', 'utf8'), /PREFIX = 'call-event:'[\s\S]*`\$\{PREFIX\}\$\{p\.ev\.id\}:/);
  });

  it('94: a changed start time moves the saved alarms; anything else keeps them', () => {
    const k = kt('PingUpMessagingService');
    assert.match(k, /kind == "cancelled" \|\| kind == "removed"/);
    assert.match(k, /if \(startsAt == null\) return/);
    assert.match(k, /d\["startsAt"\]\?\.toLongOrNull\(\)/);
    assert.match(k, /optLong\("startsAt", startsAt\)/);
    assert.match(readFileSync('src/lib/callEventAlarms.ts', 'utf8'), /startsAt: Date\.parse\(p\.ev\.startsAt\)/);
  });

  it('80: https links open the app only for pages our own site has', () => {
    const { expo } = JSON.parse(readFileSync('app.json', 'utf8')) as { expo: { android: { intentFilters: { data: { scheme: string; host: string; pathPrefix: string }[] }[] } } };
    const links = expo.android.intentFilters.flatMap((f) => f.data);
    assert.deepEqual(links.map((l) => `${l.scheme}://${l.host}${l.pathPrefix}`), ['g', 'c', 'l', 'u'].map((p) => `https://ping-up-five-psi.vercel.app/${p}/`));
    for (const p of ['g', 'c', 'l', 'u']) assert.ok(readdirSync(`../frontend-website/src/app/${p}`).length, p);
  });
});
