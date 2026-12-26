/// <reference types="node" />
/** Calls: media that outlives its call, one connection per person, rejoining after a network change, and the
 *  native build's screen-share switch. react-native-webrtc is replaced by a small fake. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';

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
  tracks: Track[];
  constructor(video: boolean) { this.tracks = [new Track('audio'), ...(video ? [new Track('video')] : [])]; }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
  toURL() { return 'stream'; }
}
let captures: { stream: Stream; allow: () => void; refuse: () => void }[] = [];
let auto = true;
let pcs: PC[] = [];
class PC {
  signalingState = 'stable';
  localDescription: { type: string; sdp: string } | null = null;
  closed = false;
  offers: unknown[] = [];
  constructor() { pcs.push(this); }
  connectionState = 'new';
  listeners: Record<string, ((e: object) => void)[]> = {};
  addEventListener(ev: string, cb: (e: object) => void) { (this.listeners[ev] ??= []).push(cb); }
  fire(ev: string, e: object = {}) { for (const l of this.listeners[ev] ?? []) l(e); }
  become(state: string) { this.connectionState = state; this.fire('connectionstatechange'); }
  addTrack() { return { getParameters: () => ({ encodings: [] }) }; }
  async createOffer(o: unknown) { this.offers.push(o); return { type: 'offer', sdp: `offer${this.offers.length}` }; }
  async createAnswer() { return { type: 'answer', sdp: 'answer' }; }
  async setLocalDescription(d: { type: string; sdp: string }) {
    if (d.type === 'rollback') { this.signalingState = 'stable'; this.localDescription = null; return; }
    this.localDescription = d;
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(d: { type: string }) { this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'; }
  async addIceCandidate() {}
  async getStats() { return new Map(); }
  close() { this.closed = true; }
}
class Plain { constructor(o: object) { Object.assign(this, o); } }
const webrtc = {
  RTCPeerConnection: PC, RTCSessionDescription: Plain, RTCIceCandidate: Plain,
  mediaDevices: {
    getUserMedia: (c: { video: unknown }) => new Promise<Stream>((resolve, reject) => {
      const stream = new Stream(!!c.video);
      captures.push({ stream, allow: () => resolve(stream), refuse: () => reject(new Error('denied')) });
      if (auto) resolve(stream);
    }),
  },
};
const fakes: Record<string, unknown> = {
  'react-native': { NativeModules: { WebRTCModule: {} }, Platform: { OS: 'android' } },
  'react-native-webrtc': webrtc,
  'expo-constants': { __esModule: true, default: { executionEnvironment: 'bare' }, ExecutionEnvironment: { StoreClient: 'storeClient' } },
};
type Loader = { _load: (id: string, ...rest: unknown[]) => unknown };
const loader = Module as unknown as Loader;
const original = loader._load;
loader._load = function (id, ...rest) { return id in fakes ? fakes[id] : original.call(this, id, ...rest); };

const { groupCall } = load('../src/lib/groupCall') as typeof import('../src/lib/groupCall');
const { createCallEngine } = load('../src/lib/rtc/engine') as typeof import('../src/lib/rtc/engine');

const ROOM = { roomId: 'room', media: 'voice' as const, hostId: 'm', chatId: null, linkCode: null, joined: ['m'], ringing: [], knocking: [] };
let sent: { event: string; data: Record<string, unknown> }[] = [];
let replies: Record<string, unknown> = {};
let fire: (event: string, data: Record<string, unknown>) => void = () => {};
let toasts: string[] = [];
let logs: { level: string; event: string; data?: Record<string, unknown> }[] = [];
const keep = (level: string) => (event: string, data?: Record<string, unknown>) => { logs.push({ level, event, data }); };
const logged = (event: string) => logs.filter((l) => l.event === event);
// open calls hold a 20-second timer
after(() => groupCall.leave());
const offersTo = (id: string) => sent.filter((s) => s.event === 'gcall:signal' && s.data.kind === 'offer' && s.data.to === id);

async function reset() {
  auto = true;
  await groupCall.leave();
  captures = []; pcs = []; sent = []; toasts = []; logs = [];
  replies = { 'gcall:start': { ok: true, data: ROOM } };
  groupCall.attach({
    emit: async (event, data) => { sent.push({ event, data }); return (replies[event] ?? { ok: true, data: {} }) as never; },
    on: (cb) => { fire = cb; return () => {}; },
  }, { myId: 'm', iceServers: async () => { await tick(); return []; }, toast: (m) => toasts.push(m), log: { warn: keep('warn'), event: keep('event') } });
}

describe('group call media', () => {
  beforeEach(reset);

  it('a call left while the permission box is open does not keep the microphone', async () => {
    auto = false;
    await groupCall.start({ userIds: ['a'], media: 'voice' });
    await groupCall.leave();
    captures[0].allow();
    await tick();
    assert.ok(captures[0].stream.tracks.every((t) => t.stopped));
    assert.equal(groupCall.getState().room, null);

    // the next call opens its own microphone, and keeps it
    await groupCall.start({ userIds: ['a'], media: 'voice' });
    captures[1].allow();
    await tick();
    assert.ok(captures[1].stream.tracks.every((t) => !t.stopped));
    assert.equal(groupCall.getState().room?.micOn, true);
  });

  it('several signals at once from one person share one connection', async () => {
    await groupCall.start({ userIds: ['a'], media: 'voice' });
    fire('gcall:signal', { roomId: 'room', from: 'a', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    for (let i = 0; i < 4; i++) fire('gcall:signal', { roomId: 'room', from: 'a', kind: 'ice', candidate: { candidate: `c${i}` } });
    await tick(); await tick(); await tick();
    assert.equal(pcs.length, 1);
    assert.equal(sent.filter((s) => s.data.kind === 'answer').length, 1);
  });

  it('someone who left while their connection was being set up gets none', async () => {
    await groupCall.start({ userIds: ['a'], media: 'voice' });
    fire('gcall:signal', { roomId: 'room', from: 'a', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    fire('gcall:left', { roomId: 'room', userId: 'a' });
    await tick(); await tick(); await tick();
    assert.equal(pcs.length, 0);
  });
});

describe('group call after a network change', () => {
  beforeEach(async () => {
    await reset();
    await groupCall.start({ userIds: ['a', 'z'], media: 'voice' });
    for (const from of ['a', 'z']) fire('gcall:signal', { roomId: 'room', from, kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    await tick(); await tick(); await tick();
    assert.equal(pcs.length, 2);
    sent = [];
  });

  it('restarts the connection to who is still there and drops who left', async () => {
    replies['gcall:rejoin'] = { ok: true, data: { ...ROOM, joined: ['m', 'a'], peers: ['a'] } };
    await groupCall.rejoin();
    // offers, answers and candidates for one person go through one queue
    await tick(); await tick();
    assert.equal(offersTo('a').length, 1);
    assert.equal(offersTo('z').length, 0);
    assert.equal(pcs.filter((p) => p.closed).length, 1);
    assert.equal(pcs.length, 2, 'no new connection');
    assert.deepEqual(pcs.find((p) => !p.closed)!.offers, [{ iceRestart: true }]);
    assert.deepEqual(groupCall.getState().room?.joined, ['m', 'a']);
  });

  it('ends the call and frees the microphone when the server says it is over', async () => {
    replies['gcall:rejoin'] = { ok: false, error: { code: 'call_not_found', message: '' } };
    await groupCall.rejoin();
    assert.equal(groupCall.getState().room, null);
    assert.ok(captures[0].stream.tracks.every((t) => t.stopped));
  });

  it('keeps the call when only the reply was lost', async () => {
    replies['gcall:rejoin'] = { ok: false, error: { code: 'offline', message: '' } };
    await groupCall.rejoin();
    assert.equal(groupCall.getState().room?.roomId, 'room');
  });

  it('both sides offering at once: exactly one side gives way', async () => {
    replies['gcall:rejoin'] = { ok: true, data: { ...ROOM, joined: ['m', 'a', 'z'], peers: ['a', 'z'] } };
    await groupCall.rejoin();
    // offers, answers and candidates for one person go through one queue
    await tick(); await tick();
    sent = [];
    for (const from of ['a', 'z']) fire('gcall:signal', { roomId: 'room', from, kind: 'offer', sdp: { type: 'offer', sdp: 'y' } });
    await tick(); await tick();
    // "m" gives way to "a" (answers), and holds its offer against "z" (sends it again)
    assert.deepEqual(sent.map((s) => [s.data.to, s.data.kind]).sort(), [['a', 'answer'], ['z', 'offer']]);
  });
});

describe('group call mesh signalling', () => {
  beforeEach(async () => {
    await reset();
    await groupCall.start({ userIds: ['a'], media: 'voice' });
    fire('gcall:signal', { roomId: 'room', from: 'a', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    await tick(); await tick();
    sent = [];
  });
  it('a resent copy of an offer I answered gets my answer again, without renegotiating', async () => {
    fire('gcall:signal', { roomId: 'room', from: 'a', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    await tick(); await tick();
    assert.deepEqual(sent.map((s) => s.data.kind), ['answer']);
    assert.equal(logged('gcall_signal_failed').length, 0);
  });
  it('a late answer (nothing of mine waiting) is dropped, not an error', async () => {
    fire('gcall:signal', { roomId: 'room', from: 'a', kind: 'answer', sdp: { type: 'answer', sdp: 'late' } });
    await tick(); await tick();
    assert.equal(pcs[0].signalingState, 'stable');
    assert.equal(logged('gcall_signal_failed').length, 0);
  });
  it('each person\'s connection state for their tile, gone when they leave', async () => {
    pcs[0].become('connected');
    assert.deepEqual(groupCall.getState().room?.peerState, { a: 'connected' });
    fire('gcall:left', { roomId: 'room', userId: 'a' });
    assert.deepEqual(groupCall.getState().room?.peerState, {});
  });
  it('signals still queued from someone who then left make no new connection', async () => {
    fire('gcall:signal', { roomId: 'room', from: 'a', kind: 'offer', sdp: { type: 'offer', sdp: 'again' } });
    fire('gcall:left', { roomId: 'room', userId: 'a' });
    await tick(); await tick();
    assert.equal(pcs.filter((p) => !p.closed).length, 0);
  });
});

describe('group call log', () => {
  beforeEach(async () => {
    await reset();
    await groupCall.start({ userIds: ['alice-id'], media: 'voice' });
    fire('gcall:signal', { roomId: 'room', from: 'alice-id', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    await tick(); await tick(); await tick();
  });

  it('says how a connection went, with the routes tried and without ids or addresses', () => {
    pcs[0].fire('icecandidate', { candidate: { candidate: 'candidate:1 1 udp 1 192.168.1.7 5000 typ host' } });
    pcs[0].fire('icecandidate', { candidate: { candidate: 'candidate:2 1 udp 1 203.0.113.9 5000 typ srflx' } });
    pcs[0].become('failed');
    const [f] = logged('gcall_connection_failed');
    assert.equal(f.level, 'warn');
    assert.equal(f.data?.peer, 'p1');
    assert.equal(f.data?.routes, 'host srflx');
    assert.equal(f.data?.answered, true);
    assert.doesNotMatch(JSON.stringify(logs), /alice|192\.168|203\.0/);
    pcs[0].become('connected');
    assert.equal(logged('gcall_connected').length, 1);
  });

  it('a connection we closed ourselves is not a failure', async () => {
    fire('gcall:left', { roomId: 'room', userId: 'alice-id' });
    pcs[0].become('failed');
    assert.equal(logged('gcall_connection_failed').length, 0);
  });

  it('records a refused microphone, a refused signal and why the call ended', async () => {
    assert.equal(logged('gcall_entered').length, 1);
    fire('gcall:ended', { roomId: 'room', reason: 'no_answer' });
    assert.equal(logged('gcall_ended')[0].data?.reason, 'no_answer');

    auto = false;
    replies['gcall:signal'] = { ok: false, error: { code: 'not_in_call', message: '' } };
    await groupCall.start({ userIds: ['bob-id'], media: 'voice' });
    captures.at(-1)!.refuse();
    fire('gcall:signal', { roomId: 'room', from: 'bob-id', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    await tick(); await tick(); await tick();
    assert.equal(logged('gcall_media_failed').length, 1);
    assert.equal(logged('gcall_signal_refused')[0].data?.errorCode, 'not_in_call');
  });
});

describe('one-to-one call media', () => {
  const opts = { media: 'voice' as const, outgoing: true, lowData: false, iceServers: [] };
  const make = () => {
    const e = createCallEngine();
    const signals: string[] = [];
    e.attach({ sendSignal: async (ev) => { signals.push(ev); }, onSignal: () => () => {} });
    return { e, signals };
  };
  beforeEach(() => { captures = []; pcs = []; auto = false; });

  it('a call that ended while the microphone was opening leaves nothing running', async () => {
    const { e, signals } = make();
    const p = e.start({ ...opts, callId: 'one' });
    e.stop();
    captures[0].allow();
    assert.equal(await p, true, 'not reported as a microphone failure');
    assert.ok(captures[0].stream.tracks.every((t) => t.stopped));
    assert.equal(pcs.length, 0);
    assert.deepEqual(signals, []);
    assert.equal(e.getState().error, null);
  });

  it('a refused microphone from the last call does not touch the next one', async () => {
    const { e, signals } = make();
    const first = e.start({ ...opts, callId: 'one' });
    e.stop();
    const second = e.start({ ...opts, callId: 'two' });
    captures[0].refuse();
    await first;
    captures[1].allow();
    assert.equal(await second, true);
    assert.equal(e.getState().callId, 'two');
    assert.equal(e.getState().micOn, true);
    assert.deepEqual(signals, ['call:offer']);
    e.stop();
    assert.ok(captures[1].stream.tracks.every((t) => t.stopped));
  });

  it('starting the same call twice reports a refused microphone to both', async () => {
    const { e } = make();
    const both = [e.start({ ...opts, callId: 'one' }), e.start({ ...opts, callId: 'one' })];
    captures[0].refuse();
    assert.deepEqual(await Promise.all(both), [false, false]);
    assert.equal(captures.length, 1);
  });

  it('the speaker is only forced over a headset when the person picked it', () => {
    const { e } = make();
    e.resetControls('video');
    assert.deepEqual([e.getState().speaker, e.getState().speakerPicked], [true, false]);
    e.setSpeaker(true);
    assert.equal(e.getState().speakerPicked, true);
  });
});

describe('call wiring', () => {
  it('call hosts wait for the live connection, not just for live mode', () => {
    // a child's effects run before AppProvider's: depending on state.live alone reads a missing connection once
    for (const f of ['CallMediaHost', 'GroupCallHost']) {
      const src = readFileSync(`src/components/${f}.tsx`, 'utf8');
      assert.doesNotMatch(src, /\[state\.live\]/, f);
      assert.match(src, /\[ready/, f);
    }
  });

  it('the native build turns on the screen-share service, once', () => {
    const { enableScreenShareService } = load('../plugins/withPingUpCalls.js') as { enableScreenShareService: (s: string) => string };
    const app = 'class A {\n  override fun onCreate() {\n    super.onCreate()\n    loadReactNative(this)\n  }\n}\n';
    const out = enableScreenShareService(app);
    assert.match(out, /super\.onCreate\(\)\n {4}com\.oney\.WebRTCModule\.WebRTCModuleOptions\.getInstance\(\)\.enableMediaProjectionService = true\n {4}loadReactNative/);
    assert.equal(enableScreenShareService(out), out);
    assert.throws(() => enableScreenShareService('class A {}'));
  });
});
