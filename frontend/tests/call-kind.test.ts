/// <reference types="node" />
/** A call is a video call while anyone's camera is on, else a voice call. react-native-webrtc is a small fake. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import type { ActiveCall } from '../src/data/types';
import { kindStep, roomIsVideo, speakerFor } from '../src/lib/rtc/callKind';

const load = createRequire(import.meta.url);
class Track {
  enabled = true;
  readyState = 'live';
  constructor(public kind: string) {}
  stop() { this.readyState = 'ended'; }
  addEventListener() {}
}
class Stream {
  constructor(public tracks: Track[]) {}
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
  addTrack(t: Track) { this.tracks.push(t); }
  removeTrack(t: Track) { this.tracks = this.tracks.filter((x) => x !== t); }
  toURL() { return 'stream'; }
}
let cameras = 0;
let opened: Track[] = [];
let senders: { track: Track | null }[] = [];
let waitFor: Promise<void> | null = null;
class PC {
  signalingState = 'stable';
  addEventListener() {}
  addTrack(t: Track) {
    const s = { track: t as Track | null, getParameters: () => ({ encodings: [] }), replaceTrack: async (n: Track | null) => { s.track = n; } };
    if (t.kind === 'video') senders.push(s);
    return s;
  }
  async createOffer() { return { type: 'offer', sdp: 'o' }; }
  async createAnswer() { return { type: 'answer', sdp: 'a' }; }
  async setLocalDescription(d: { type: string }) { this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'; }
  async setRemoteDescription(d: { type: string }) { this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'; }
  async addIceCandidate() {}
  close() {}
}
class Plain { constructor(o: object) { Object.assign(this, o); } }
const fakes: Record<string, unknown> = {
  'react-native': { NativeModules: { WebRTCModule: {} }, Platform: { OS: 'android' } },
  'react-native-webrtc': {
    RTCPeerConnection: PC, RTCSessionDescription: Plain, RTCIceCandidate: Plain,
    mediaDevices: {
      getUserMedia: async (c: { audio: unknown; video: unknown }) => {
        if (c.video) cameras++;
        await waitFor;
        const cam = c.video ? [new Track('video')] : [];
        opened.push(...cam);
        return new Stream([...(c.audio ? [new Track('audio')] : []), ...cam]);
      },
    },
  },
  'expo-constants': { __esModule: true, default: { executionEnvironment: 'bare' }, ExecutionEnvironment: { StoreClient: 'storeClient' } },
};
const loader = Module as unknown as { _load: (id: string, ...rest: unknown[]) => unknown };
const original = loader._load;
loader._load = function (id, ...rest) { return id in fakes ? fakes[id] : original.call(this, id, ...rest); };
const { createCallEngine } = load('../src/lib/rtc/engine') as typeof import('../src/lib/rtc/engine');
const { groupCall, groupIsVideo } = load('../src/lib/groupCall') as typeof import('../src/lib/groupCall');
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };

/** Two phones in one 1-to-1 call, doing what CallMediaHost does with each step. */
function pair(media: 'voice' | 'video') {
  const make = () => ({ call: { personId: 'x', callId: 'c', phase: 'connected', media, startedAt: 0 } as ActiveCall, cameraOff: media === 'voice', said: undefined as boolean | null | undefined, online: true, told: 0 });
  const phones = [make(), make()];
  const run = (i: number) => {
    const p = phones[i];
    for (let guard = 0; ; guard++) {
      assert.ok(guard < 5, 'keeps switching');
      const s = kindStep(p.call, p.cameraOff, p.said, p.online);
      p.said = s.said;
      if (s.tell) { p.told++; const o = phones[1 - i]; o.call = { ...o.call, peerVideoPaused: !s.mine }; run(1 - i); }
      if (!s.next) return;
      if (s.next.media === 'voice') p.cameraOff = true;
      p.call = s.next;
    }
  };
  run(0); run(1);
  return {
    phones,
    camera: (i: number, on: boolean) => { phones[i].cameraOff = !on; run(i); },
    patch: (i: number, c: Partial<ActiveCall>) => { phones[i].call = { ...phones[i].call, ...c }; run(i); },
    online: (i: number, on: boolean) => { phones[i].online = on; if (!on) phones[i].said = null; run(i); },
    kinds: () => phones.map((p) => p.call.media),
  };
}

describe('one-to-one: voice or video follows the cameras', () => {
  it('video call: one camera off stays video, both off is voice, either one on is video again', () => {
    const c = pair('video');
    assert.deepEqual(c.kinds(), ['video', 'video']);
    c.camera(0, false);
    assert.deepEqual(c.kinds(), ['video', 'video']);
    c.camera(1, false);
    assert.deepEqual(c.kinds(), ['voice', 'voice']);
    for (const i of [0, 1]) {
      c.camera(i, true);
      assert.deepEqual(c.kinds(), ['video', 'video']);
      assert.equal(c.phones[1 - i].cameraOff, true); // the other camera is never opened for them
      c.camera(i, false);
      assert.deepEqual(c.kinds(), ['voice', 'voice']);
    }
  });
  it('voice call: one camera on and off again, on both phones', () => {
    const c = pair('voice');
    assert.deepEqual([c.kinds(), c.phones[0].told, c.phones[1].told], [['voice', 'voice'], 0, 0]);
    c.camera(0, true);
    assert.deepEqual(c.kinds(), ['video', 'video']);
    c.camera(0, false);
    assert.deepEqual(c.kinds(), ['voice', 'voice']);
  });
  it('low data mode counts as camera off, and ending it does not open the camera of a voice call', () => {
    const c = pair('video');
    c.camera(1, false);
    c.patch(0, { lowData: true });
    assert.deepEqual(c.kinds(), ['voice', 'voice']);
    c.patch(0, { lowData: false });
    assert.deepEqual([c.kinds(), c.phones[0].cameraOff], [['voice', 'voice'], true]);
  });
  it('a shared screen keeps it a video call', () => {
    const c = pair('video');
    c.patch(0, { screenShare: 'me' }); c.patch(1, { screenShare: 'peer' });
    c.camera(0, false); c.camera(1, false);
    assert.deepEqual(c.kinds(), ['video', 'video']);
    c.patch(0, { screenShare: undefined }); c.patch(1, { screenShare: undefined });
    assert.deepEqual(c.kinds(), ['voice', 'voice']);
  });
  it('a camera turned off while offline reaches the other phone after the reconnect', () => {
    const c = pair('video');
    c.camera(1, false);
    c.online(0, false);
    c.camera(0, false);
    assert.deepEqual(c.kinds(), ['voice', 'video']);
    c.online(0, true);
    assert.deepEqual(c.kinds(), ['voice', 'voice']);
  });
  it('speaker: on for video, earpiece for voice, but a speaker they chose stays', () => {
    assert.deepEqual(speakerFor('voice', { speaker: true, speakerPicked: false }), { speaker: false, picked: false });
    assert.deepEqual(speakerFor('voice', { speaker: true, speakerPicked: true }), { speaker: true, picked: true });
    assert.deepEqual(speakerFor('video', { speaker: false, speakerPicked: false }), { speaker: true, picked: false });
  });
});

describe('one-to-one: the phone’s camera', () => {
  it('switching keeps the same connection, and the start-up checks (which can hang up) run once per call', async () => {
    waitFor = null;
    const e = createCallEngine();
    const signals: unknown[] = [];
    e.attach({ sendSignal: async (...x: unknown[]) => { signals.push(x); }, onSignal: () => () => {} } as never);
    const opts = { callId: 'c', outgoing: true, lowData: false, iceServers: [] };
    await e.start({ ...opts, media: 'video' });
    await settle();
    const before = signals.length;
    e.freeCamera();
    assert.equal(await e.start({ ...opts, media: 'voice' }), true);
    await settle();
    assert.deepEqual([e.getState().callId, e.getState().error, signals.length], ['c', null, before]);
    e.stop();
    const host = readFileSync('src/components/CallMediaHost.tsx', 'utf8');
    const start = host.indexOf('callEngine.start({');
    assert.match(host.slice(start, start + 1200), /\}, \[callId, connected\]\);/);
  });
  it('is released in a voice call and opens again without a new line', async () => {
    opened = []; senders = []; waitFor = null;
    const e = createCallEngine();
    e.attach({ sendSignal: async () => {}, onSignal: () => () => {} });
    await e.start({ callId: 'c', media: 'video', outgoing: true, lowData: false, iceServers: [] });
    e.freeCamera();
    await settle();
    assert.deepEqual([opened[0].readyState, senders[0].track, e.getState().cameraOff], ['ended', null, true]);
    assert.equal(await e.upgradeToVideo(), 'ok');
    assert.deepEqual([senders.length, senders[0].track === opened[1], e.getState().cameraOff], [1, true, false]);
    e.stop();
  });
});

describe('group call: voice or video follows everyone’s cameras', () => {
  let sent: { event: string; data: Record<string, unknown> }[] = [];
  let fire: (event: string, data: Record<string, unknown>) => void = () => {};
  const room = () => groupCall.getState().room!;
  const enter = async (media: 'voice' | 'video') => {
    await groupCall.leave();
    sent = []; cameras = 0; opened = []; senders = []; waitFor = null;
    groupCall.attach({
      emit: async (event, data) => {
        sent.push({ event, data });
        return { ok: true, data: event === 'gcall:start' ? { roomId: 'r', media, hostId: 'm', chatId: null, linkCode: null, joined: ['m', 'a', 'z'], ringing: [], knocking: [] } : {} } as never;
      },
      on: (cb) => { fire = cb; return () => {}; },
    }, { myId: 'm', iceServers: async () => [], toast: () => {} });
    await groupCall.start({ userIds: ['a', 'z'], media });
    await settle();
  };
  const theirs = (userId: string, video: boolean) => fire('gcall:media', { roomId: 'r', userId, muted: false, video });
  beforeEach(() => { waitFor = null; });
  after(() => groupCall.leave());

  it('voice only once every camera is off; one camera makes it video; the speaker follows', async () => {
    await enter('video');
    theirs('a', false); theirs('z', false);
    assert.deepEqual([groupIsVideo(room()), room().speaker], [true, true]);
    groupCall.setVideo(false);
    assert.deepEqual([groupIsVideo(room()), room().speaker], [false, false]);
    theirs('z', true);
    assert.deepEqual([groupIsVideo(room()), room().speaker, room().video], [true, true, false]);
    groupCall.setSpeaker(true);
    theirs('z', false);
    assert.deepEqual([groupIsVideo(room()), room().speaker], [false, true]);
  });
  it('a group call started as voice: turning the camera on opens it and tells everyone', async () => {
    await enter('voice');
    assert.deepEqual([cameras, groupIsVideo(room())], [0, false]);
    groupCall.setVideo(true);
    await settle();
    assert.deepEqual([cameras, room().video, room().localUrl, groupIsVideo(room())], [1, true, 'stream', true]);
    assert.equal(sent.filter((x) => x.event === 'gcall:media').at(-1)?.data.video, true);
    // someone new assumes a voice call: tell them
    sent = [];
    fire('gcall:joined', { roomId: 'r', userId: 'n' });
    assert.ok(sent.some((x) => x.event === 'gcall:media' && x.data.video === true));
  });
  it('voice call: the phone’s camera is released, and opens again when turned on', async () => {
    await enter('video');
    fire('gcall:signal', { roomId: 'r', from: 'a', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    await settle();
    assert.equal(senders[0]?.track, opened[0]);
    theirs('a', false); theirs('z', false);
    groupCall.setVideo(false);
    await settle();
    assert.deepEqual([opened[0].readyState, senders[0].track, room().localUrl], ['ended', null, null]);
    groupCall.setVideo(true);
    await settle();
    assert.deepEqual([cameras, opened[1].readyState, room().video, room().localUrl], [2, 'live', true, 'stream']);
    assert.equal(senders[0].track, opened[1]);
  });
  it('my shared screen keeps it a video call', () => {
    const r = { media: 'voice' as const, video: false, joined: ['m', 'a'], peerMedia: {} };
    assert.deepEqual([roomIsVideo(r, 'm'), roomIsVideo({ ...r, sharing: true }, 'm')], [false, true]);
  });
  it('camera tapped while the microphone is still opening', async () => {
    await groupCall.leave();
    let go = () => {};
    const p = enter('voice');
    waitFor = new Promise((r) => { go = r; });
    await p;
    groupCall.setVideo(true);
    go();
    await settle();
    assert.deepEqual([cameras, room().video, room().localUrl], [1, true, 'stream']);
  });
  it('still ringing: stays what it was started as', () => {
    const r = { media: 'video' as const, video: false, joined: ['m'], peerMedia: {} };
    assert.equal(roomIsVideo(r, 'm'), true);
    assert.equal(roomIsVideo({ ...r, media: 'voice' }, 'm'), false);
  });
});
