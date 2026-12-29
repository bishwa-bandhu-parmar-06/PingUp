/// <reference types="node" />
/** Low data in group calls: my camera stops for everyone, my sound is lighter, the others send me less. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { after, describe, it } from 'node:test';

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
after(() => groupCall.leave());

const sent: { event: string; data: Record<string, unknown> }[] = [];
let push: (event: string, data: Record<string, unknown>) => void = () => {};
let prefLow = false;
groupCall.attach({
  emit: async (event, data) => {
    sent.push({ event, data });
    const room = { roomId: 'r1', media: 'video', hostId: 'a', chatId: null, linkCode: null, joined: ['a', 'b'], ringing: [], knocking: [], peers: ['a'] };
    return { ok: true, data: event === 'gcall:join-chat' ? room : {} } as never;
  },
  on: (cb) => { push = cb; return () => {}; },
}, { myId: 'b', iceServers: async () => [], toast: () => {}, lowData: () => prefLow });
const media = () => sent.filter((x) => x.event === 'gcall:media').at(-1)?.data;

describe('group call: Low data', () => {
  it('starts off unless the setting is on; turning it on stops my camera for everyone', async () => {
    assert.equal(await groupCall.joinChat('r1'), true);
    await tick(); await tick();
    const room = () => groupCall.getState().room!;
    assert.equal(room().lowData, false);
    assert.ok(captures.some((c) => c.stream.getVideoTracks().length), 'the camera was opened');
    groupCall.setLowData(true);
    assert.equal(room().lowData, true);
    assert.deepEqual(media(), { roomId: 'r1', muted: false, video: false, screen: false, lowData: true });
    for (const c of captures) for (const tr of c.stream.getVideoTracks()) assert.equal(tr.enabled, false, 'camera not sent');
    groupCall.setLowData(false);
    assert.deepEqual(media(), { roomId: 'r1', muted: false, video: true, screen: false, lowData: false });
    for (const c of captures) for (const tr of c.stream.getVideoTracks()) assert.equal(tr.enabled, true);
  });
  it('someone else on Low data is remembered, so lighter video goes to them', () => {
    push('gcall:media', { roomId: 'r1', userId: 'a', muted: false, video: true, screen: false, lowData: true });
    assert.equal(groupCall.getState().room!.peerMedia.a?.lowData, true);
  });
  it('a new call takes the Low data setting', async () => {
    await groupCall.leave();
    prefLow = true;
    assert.equal(await groupCall.joinChat('r1'), true);
    assert.equal(groupCall.getState().room!.lowData, true);
  });
  it('the screen has the switch, and the camera button ends Low data', () => {
    const g = readFileSync('src/app/call/group.tsx', 'utf8');
    assert.match(g, /onPress=\{\(\) => groupCall\.setLowData\(!room\.lowData\)\}/);
    assert.match(g, /if \(room\.lowData\) \{ groupCall\.setLowData\(false\);/);
    assert.match(readFileSync('src/components/GroupCallHost.tsx', 'utf8'), /lowData: \(\) => !!lowDataRef\.current/);
  });
});
