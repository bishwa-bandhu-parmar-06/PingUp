/// <reference types="node" />
/** Call fixes from the 2026-12-24 bug hunt: no camera the person didn't turn on, early offers per call, hold covers
 *  a new camera, handover cleanup, TURN refresh, error texts. react-native-webrtc is replaced by a small fake. */
import assert from 'node:assert/strict';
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
  constructor(audio: boolean, video: boolean) { this.tracks = [...(audio ? [new Track('audio')] : []), ...(video ? [new Track('video')] : [])]; }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
  addTrack(t: Track) { this.tracks.push(t); }
  removeTrack(t: Track) { this.tracks = this.tracks.filter((x) => x !== t); }
  toURL() { return 'stream'; }
}
let captures: { video: boolean; stream: Stream }[] = [];
let pcs: PC[] = [];
class PC {
  signalingState = 'stable';
  localDescription: { type: string; sdp: string } | null = null;
  closed = false;
  configs: object[] = [];
  constructor() { pcs.push(this); }
  connectionState = 'new';
  listeners: Record<string, ((e: object) => void)[]> = {};
  addEventListener(ev: string, cb: (e: object) => void) { (this.listeners[ev] ??= []).push(cb); }
  fire(ev: string, e: object = {}) { for (const l of this.listeners[ev] ?? []) l(e); }
  become(state: string) { this.connectionState = state; this.fire('connectionstatechange'); }
  addTrack() { return { getParameters: () => ({ encodings: [] }), replaceTrack: async () => {} }; }
  setConfiguration(c: object) { this.configs.push(c); }
  async createOffer() { return { type: 'offer', sdp: 'offer' }; }
  async createAnswer() { return { type: 'answer', sdp: 'answer' }; }
  async setLocalDescription(d: { type: string; sdp: string }) { this.localDescription = d; this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'; }
  async setRemoteDescription(d: { type: string }) { this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'; }
  async addIceCandidate() {}
  async getStats() { return new Map(); }
  close() { this.closed = true; }
}
class Plain { constructor(o: object) { Object.assign(this, o); } }
const webrtc = {
  RTCPeerConnection: PC, RTCSessionDescription: Plain, RTCIceCandidate: Plain,
  mediaDevices: {
    getUserMedia: async (c: { audio: unknown; video: unknown }) => {
      const stream = new Stream(!!c.audio, !!c.video);
      captures.push({ video: !!c.video, stream });
      return stream;
    },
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
const { createCallEngine, keepPending, HANDOVER_LIMIT_MS, OFFER_AGAIN_MS } = load('../src/lib/rtc/engine') as typeof import('../src/lib/rtc/engine');
const { createCallPair } = load('../src/lib/rtc/callPair') as typeof import('../src/lib/rtc/callPair');
const { cacheIce, freshIce, fallbackIce, stunOnly } = load('../src/lib/rtc/ice') as typeof import('../src/lib/rtc/ice');
const { shouldResumeGroup } = load('../src/lib/groupHoldCore') as typeof import('../src/lib/groupHoldCore');
const { callErrorText } = load('../src/lib/rtc/callErrors') as typeof import('../src/lib/rtc/callErrors');
const { memberTag, roleBadge } = load('../src/lib/groupRoles') as typeof import('../src/lib/groupRoles');
const { initialState, reducer } = load('../src/store/reducer') as typeof import('../src/store/reducer');
type AppState = import('../src/store/reducer').AppState;

after(() => groupCall.leave());
let sent: { event: string; data: Record<string, unknown> }[] = [];
async function attach() {
  await groupCall.leave();
  captures = []; pcs = []; sent = [];
  groupCall.attach({
    emit: async (event, data) => { sent.push({ event, data }); return { ok: true, data: {} } as never; },
    on: () => () => {},
  }, { myId: 'b', iceServers: async () => [], toast: () => {} });
}
const ROOM = { roomId: 'r1', media: 'video' as const, hostId: 'a', chatId: null, linkCode: null, joined: ['a', 'b'], ringing: ['c'], knocking: [], peers: [] };

describe('add participant: only a camera the person really had on', () => {
  beforeEach(attach);

  it('declined video: the room opens the microphone only, never the camera', async () => {
    groupCall.adopt({ ...ROOM, video: { a: true, b: false } }, { startedAt: 1, muted: false, video: false, speaker: true });
    await tick();
    assert.equal(captures.length, 1);
    assert.equal(captures[0].video, false, 'no camera hardware');
    const room = groupCall.getState().room!;
    assert.equal(room.video, false);
    assert.deepEqual(room.peerMedia.a, { muted: false, video: true });
    // and it says so to the others: camera off
    assert.ok(sent.some((s) => s.event === 'gcall:media' && s.data.video === false));
  });

  it('a camera that was on comes along', async () => {
    groupCall.adopt({ ...ROOM, video: { a: false, b: true } }, { startedAt: 1, muted: false, video: true, speaker: true });
    await tick();
    assert.equal(captures[0].video, true);
    assert.equal(groupCall.getState().room!.peerMedia.a?.video, false);
  });

  it('a camera turned on in a voice call stays on while the room keeps changing', async () => {
    groupCall.adopt({ ...ROOM, media: 'voice' }, { startedAt: 1, muted: false, video: false, speaker: false });
    await tick();
    groupCall.setVideo(true);
    for (let i = 0; i < 30; i++) { groupCall.setSpeaker(i % 2 === 0); await Promise.resolve(); }
    await tick();
    const room = groupCall.getState().room!;
    assert.equal(room.video, true);
    assert.ok(room.localUrl);
    assert.equal(captures.at(-1)!.video, true);
    assert.ok(captures.at(-1)!.stream.getVideoTracks().every((t) => !t.stopped));
  });

  it('a voice room never opens a camera', async () => {
    groupCall.adopt({ ...ROOM, media: 'voice' }, { startedAt: 1, muted: false, video: false, speaker: false });
    await tick();
    assert.equal(captures[0].video, false);
  });
});

describe('1-to-1 engine', () => {
  const opts = { media: 'voice' as const, outgoing: false, lowData: false, iceServers: [] };
  type Sig = 'call:offer' | 'call:answer' | 'call:ice-candidate';
  const make = () => {
    const e = createCallEngine();
    const signals: { ev: string; callId: string }[] = [];
    let push: (ev: Sig, d: { callId: string; sdp?: unknown; candidate?: unknown }) => void = () => {};
    e.attach({ sendSignal: async (ev, d) => { signals.push({ ev, callId: d.callId }); }, onSignal: (cb) => { push = cb; return () => {}; } });
    return { e, signals, push: (ev: Sig, d: { callId: string; sdp?: unknown; candidate?: unknown }) => push(ev, d) };
  };
  beforeEach(() => { captures = []; pcs = []; });

  it('a voice call starts with the camera off, so nothing carries a camera into a room', async () => {
    const { e } = make();
    e.resetControls('voice');
    assert.equal(e.getState().cameraOff, true);
    await e.start({ ...opts, callId: 'one' });
    assert.equal(e.cameraLive(), false);
    e.resetControls('video');
    assert.equal(e.getState().cameraOff, false);
    e.stop();
  });

  it('an early offer survives signals for another call arriving after it', async () => {
    const { e, signals, push } = make();
    push('call:offer', { callId: 'one', sdp: { type: 'offer', sdp: 'x' } });
    push('call:ice-candidate', { callId: 'two', candidate: { candidate: 'c' } });
    await e.start({ ...opts, callId: 'one' });
    assert.deepEqual(signals.filter((s) => s.ev === 'call:answer').map((s) => s.callId), ['one']);
    e.stop();
  });

  it('an offer nobody answered is sent again until the answer comes', async (c) => {
    const { e, signals, push } = make();
    const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
    const offers = () => signals.filter((s) => s.ev === 'call:offer').length;
    c.mock.timers.enable({ apis: ['setTimeout'] });
    await e.start({ ...opts, outgoing: true, callId: 'one' });
    await flush();
    assert.equal(offers(), 1);
    c.mock.timers.tick(OFFER_AGAIN_MS);
    await flush();
    assert.equal(offers(), 2);
    push('call:answer', { callId: 'one', sdp: { type: 'answer', sdp: 'y' } });
    await flush();
    c.mock.timers.tick(OFFER_AGAIN_MS * 2);
    await flush();
    assert.equal(offers(), 2);
    e.stop();
  });

  it('keepPending keeps each call’s signals and only a few calls', () => {
    let m = new Map<string, { data: { callId: string } }[]>();
    for (const id of ['a', 'b', 'a', 'c', 'd', 'e']) m = keepPending(m, { data: { callId: id } });
    assert.deepEqual([...m.keys()], ['b', 'c', 'd', 'e']);
    assert.equal(keepPending(new Map(), { data: { callId: 'a' } }, 1).size, 1);
  });

  it('switching to video while on hold keeps the camera dark until Resume', async () => {
    const { e } = make();
    e.resetControls('voice');
    await e.start({ ...opts, callId: 'one' });
    e.setHold('me', true);
    assert.equal(await e.upgradeToVideo(), 'ok');
    const cam = captures.at(-1)!.stream.getVideoTracks()[0];
    assert.equal(cam.enabled, false);
    e.setHold('me', false);
    assert.equal(cam.enabled, true);
    e.stop();
  });

  it('an ICE restart asks for fresh TURN passwords first', async () => {
    const { e } = make();
    let asked = 0;
    await e.start({ ...opts, outgoing: true, callId: 'one', refreshIce: async () => { asked += 1; return { iceServers: [{ urls: 'turn:x', username: 'u', credential: 'p' }], iceTransportPolicy: 'relay' }; } });
    pcs[0].become('failed');
    await tick(); await tick();
    assert.equal(asked, 1);
    assert.equal((pcs[0].configs[0] as { iceTransportPolicy: string }).iceTransportPolicy, 'relay');
    e.stop();
  });

  it('a handover frees the camera at once and stops by itself', async () => {
    const { e } = make();
    await e.start({ ...opts, media: 'video', callId: 'one' });
    e.beginHandover();
    assert.equal(e.getState().handover, true);
    assert.equal(e.getState().cameraOff, true);
    assert.ok(HANDOVER_LIMIT_MS <= 15_000);
    e.stop();
    assert.equal(e.getState().handover, false);
  });

  it('stopHandover stops only the moved call, never the call on hold', async () => {
    const pair = createCallPair(() => createCallEngine());
    pair.attach({ sendSignal: async () => {}, onSignal: () => () => {} });
    await pair.start({ ...opts, callId: 'held' });
    pair.sync({ active: null, held: { callId: 'held', me: true } });
    await pair.start({ ...opts, callId: 'moved' });
    pair.sync({ active: { callId: 'moved' }, held: { callId: 'held', me: true } });
    pair.beginHandover();
    pair.stopHandover();
    assert.deepEqual(pair.calls().filter(Boolean), ['held']);
    pair.stopAll();
  });

  it('add participant with a call on hold: the moved call leaves, the held one stays held and paused; swap both ways', async () => {
    const base = initialState({ live: true });
    let s: AppState = { ...base, activeCall: { callId: 'moved', personId: 'c', media: 'voice', startedAt: 1, phase: 'connected' }, heldCall: { callId: 'held', personId: 'b', media: 'voice', startedAt: 1, phase: 'connected', heldByMe: true } };
    const pair = createCallPair(() => createCallEngine());
    pair.attach({ sendSignal: async () => {}, onSignal: () => () => {} });
    const sync = () => pair.sync({
      active: s.activeCall?.callId ? { callId: s.activeCall.callId, me: !!s.activeCall.heldByMe } : null,
      held: s.heldCall?.callId ? { callId: s.heldCall.callId, me: true } : null,
    });
    await pair.start({ ...opts, callId: 'held' });
    pair.sync({ active: null, held: { callId: 'held', me: true } });
    await pair.start({ ...opts, callId: 'moved' });
    sync();
    // the move: handover first, then the store drops only the moved call
    pair.beginHandover();
    s = reducer(s, { type: 'MOVE_CALL', callId: 'moved' });
    assert.equal(s.activeCall, null);
    assert.equal(s.heldCall?.callId, 'held');
    assert.equal(s.heldCall?.heldByMe, true);
    sync();
    assert.deepEqual(pair.calls(), ['held', 'moved'], 'the moved engine runs until the room is up');
    pair.stopHandover();
    assert.deepEqual(pair.calls().filter(Boolean), ['held']);
    // the room is mine now: no automatic return while a 1-to-1 call is on hold
    assert.equal(shouldResumeGroup(true, s.activeCall, s.heldCall), false);
    // Swap from the group screen: the held call is active and unpaused
    s = reducer(s, { type: 'SWAP_CALLS' });
    sync();
    assert.equal(s.activeCall?.callId, 'held');
    assert.equal(pair.getState().callId, 'held');
    assert.equal(pair.getState().held, false);
    // Return to the group: it's held again, still connected
    s = reducer(s, { type: 'HOLD_CALL', callId: 'held' });
    sync();
    assert.equal(s.heldCall?.callId, 'held');
    assert.deepEqual(pair.calls().filter(Boolean), ['held']);
    // a different call id never touches the active one
    assert.equal(reducer(s, { type: 'MOVE_CALL', callId: 'other' }), s);
    pair.stopAll();
  });
});

describe('TURN credential cache', () => {
  const servers = [{ urls: 'stun:s' }, { urls: 'turn:t', username: 'u', credential: 'p' }];
  it('refreshes at half the lifetime and never hands out expired passwords', () => {
    const c = cacheIce(servers, 600, 0);
    assert.equal(freshIce(c, 299_000), servers);
    assert.equal(freshIce(c, 300_000), null, 'refresh at 50%');
    assert.equal(fallbackIce(c, 500_000), servers, 'still valid if the server can’t be asked');
    assert.deepEqual(fallbackIce(c, 600_000), [{ urls: 'stun:s' }], 'expired: STUN only');
    assert.deepEqual(fallbackIce(undefined, 0), []);
    assert.deepEqual(stunOnly(servers), [{ urls: 'stun:s' }]);
    assert.equal(cacheIce(servers, undefined, 0).expiresAt, 3_600_000);
  });
});

describe('group hold and texts', () => {
  it('no automatic return to the group while an answer is pending', () => {
    assert.equal(shouldResumeGroup(true, null, null), true);
    assert.equal(shouldResumeGroup(true, null, null, true), false);
  });

  it('hold refusals are translated text, never the server’s English by code', () => {
    assert.equal(callErrorText('one_on_hold'), 'You already have a call on hold');
    assert.equal(callErrorText('on_hold'), 'Resume the call first');
    assert.equal(callErrorText('something_new'), 'Couldn’t change the hold. Try again.');
  });

  it('member tags come from the translations', () => {
    assert.equal(memberTag({ adminIds: ['x'] }, 'x'), 'Admin');
    assert.equal(memberTag({ moderatorIds: ['y'] }, 'y'), 'Moderator');
    assert.equal(roleBadge('admin'), 'Group admin');
  });
});
