/// <reference types="node" />
/** Screen share: what is sent, hold and mute while sharing, and what the others are told. react-native-webrtc is a small fake. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { after, beforeEach, describe, it } from 'node:test';
import { pipWanted } from '../src/lib/pipCore';
import { audioBitrate, videoProfile } from '../src/lib/rtc/quality';

const load = createRequire(__filename);
class Track {
  enabledLog: boolean[] = [];
  released = false;
  readyState = 'live';
  ended: (() => void)[] = [];
  private on = true;
  constructor(public kind: string, public id = kind) {}
  get enabled() { return this.on; }
  set enabled(v: boolean) { if (v !== this.on) { this.on = v; this.enabledLog.push(v); calls.push(`${this.id}:${v}`); } }
  stop() { this.readyState = 'ended'; this.on = false; }
  release() { this.released = true; }
  addEventListener(_: string, cb: () => void) { this.ended.push(cb); }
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
class Sender {
  constructor(public track: Track | null) {}
  async replaceTrack(t: Track | null) { this.track = t; }
  getParameters() { return { encodings: [{}] }; }
  async setParameters() {}
}
let calls: string[] = [];
let senders: Sender[] = [];
let screens: Track[] = [];
let asked: { android?: { createConfigForDefaultDisplay?: boolean; resolutionScale?: number } }[] = [];
let refuse = false;
let offers = 0;
class PC {
  signalingState = 'stable';
  addEventListener() {}
  addTrack(t: Track) { const s = new Sender(t); senders.push(s); return s; }
  async createOffer() { offers++; return { type: 'offer', sdp: 'o' }; }
  async createAnswer() { return { type: 'answer', sdp: 'a' }; }
  async setLocalDescription(d: { type: string }) { this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'; }
  async setRemoteDescription() { this.signalingState = 'stable'; }
  async addIceCandidate() {}
  close() {}
}
class Plain { constructor(o: object) { Object.assign(this, o); } }
const fakes: Record<string, unknown> = {
  'react-native': { NativeModules: { WebRTCModule: {} }, Platform: { OS: 'android' }, Dimensions: { get: () => ({ width: 360, height: 800, scale: 3 }) } },
  'react-native-webrtc': {
    RTCPeerConnection: PC, RTCSessionDescription: Plain, RTCIceCandidate: Plain,
    mediaDevices: {
      getUserMedia: async (c: { audio: unknown; video: unknown }) => new Stream([...(c.audio ? [new Track('audio', 'mic')] : []), ...(c.video ? [new Track('video', 'camera')] : [])]),
      getDisplayMedia: async (c: never) => {
        asked.push(c);
        if (refuse) throw new Error('NotAllowedError');
        const s = new Track('video', 'screen');
        screens.push(s);
        return new Stream([s]);
      },
    },
  },
  'expo-constants': { __esModule: true, default: { executionEnvironment: 'bare' }, ExecutionEnvironment: { StoreClient: 'storeClient' } },
};
const loader = Module as unknown as { _load: (id: string, ...rest: unknown[]) => unknown };
const original = loader._load;
loader._load = function (id, ...rest) { return id in fakes ? fakes[id] : original.call(this, id, ...rest); };
const { createCallEngine } = load('../src/lib/rtc/engine') as typeof import('../src/lib/rtc/engine');
const { groupCall, sharerOf } = load('../src/lib/groupCall') as typeof import('../src/lib/groupCall');
const { setScreenNative, screenScale } = load('../src/lib/rtc/screenCapture') as typeof import('../src/lib/rtc/screenCapture');
const wait = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));

const native = (audioWorks = true) => setScreenNative({
  audioSupported: () => true,
  start: async (id, audio) => { calls.push(`start:${id}:${audio}`); return audio && audioWorks; },
  update: (mix, micMuted) => { calls.push(`mix:${mix},${micMuted}`); },
  stop: () => { calls.push('stop'); },
});
beforeEach(() => { calls = []; senders = []; screens = []; asked = []; refuse = false; offers = 0; native(); });
after(async () => { await groupCall.leave(); setScreenNative(null); });

async function inCall(media: 'voice' | 'video' = 'video') {
  const e = createCallEngine();
  e.attach({ sendSignal: async () => {}, onSignal: () => () => {} });
  e.resetControls(media);
  await e.start({ callId: 'c', media, outgoing: false, lowData: false, iceServers: [] });
  return e;
}
const video = () => senders.find((s) => s.track?.kind !== 'audio')!;

describe('1-to-1 screen share', () => {
  it('sends the whole screen instead of the camera, and gives the camera back after', async () => {
    const e = await inCall();
    const camera = video().track!;
    assert.equal(await e.startScreenShare(), true);
    assert.equal(asked[0].android?.createConfigForDefaultDisplay, true);
    assert.equal(video().track, screens[0]);
    assert.deepEqual([camera.enabled, e.getState().sharing, e.getState().sharingAudio], [false, true, false]);
    await e.stopScreenShare();
    assert.deepEqual([senders[1].track, camera.enabled, screens[0].released, e.getState().sharing], [camera, true, true, false]);
    e.stop();
  });
  it('works without a camera: the screen gets its own video line, offered at once', async () => {
    const e = await inCall('voice');
    assert.equal(senders.length, 1);
    assert.equal(await e.startScreenShare(), true);
    assert.deepEqual([senders.length, senders[1].track, offers], [2, screens[0], 1]);
    await e.stopScreenShare();
    assert.equal(senders[1].track, null);
    e.stop();
  });
  it('hold stops sending it without ending the capture', async () => {
    const e = await inCall();
    const line = video();
    await e.startScreenShare();
    e.setHold('peer', true);
    await wait();
    assert.equal(line.track, null);
    e.setHold('peer', false);
    await wait();
    assert.equal(line.track, screens[0]);
    assert.deepEqual(screens[0].enabledLog, [], 'a disabled screen track ends Android’s capture');
    e.stop();
    assert.equal(screens[0].released, true);
  });
  it('Android’s own stop, or a refusal, leaves a normal call', async () => {
    const e = await inCall();
    await e.startScreenShare();
    screens[0].ended[0]();
    await wait();
    assert.deepEqual([e.getState().sharing, senders[1].track?.id], [false, 'camera']);
    refuse = true;
    assert.equal(await e.startScreenShare(), false);
    assert.deepEqual([e.getState().sharing, e.getState().shareAsking, senders[1].track?.id], [false, false, 'camera']);
    e.stop();
  });
  it('mute while the phone’s audio is shared silences only the microphone, which never slips out at the end', async () => {
    const e = await inCall();
    const mic = senders[0].track!;
    e.setMuted(true);
    assert.equal(mic.enabled, false);
    calls = [];
    await e.startScreenShare({ audio: true });
    assert.equal(e.getState().sharingAudio, true);
    assert.equal(mic.enabled, true);
    assert.ok(calls.indexOf('mix:true,true') >= 0 && calls.indexOf('mix:true,true') < calls.indexOf('mic:true'), 'muted inside before the track opens');
    calls = [];
    await e.stopScreenShare();
    assert.equal(mic.enabled, false);
    assert.ok(!calls.includes('mix:false,false'), 'not yet');
    assert.ok(calls.indexOf('mic:false') < calls.indexOf('mix:false,true'));
    await wait(350);
    assert.equal(calls.at(-1), 'mix:false,false');
    e.stop();
  });
  it('audio that can’t be captured still shares the screen', async () => {
    native(false);
    const e = await inCall();
    assert.equal(await e.startScreenShare({ audio: true }), true);
    assert.equal(e.getState().sharingAudio, false);
    e.stop();
  });
});

describe('group screen share', () => {
  let sent: { event: string; data: Record<string, unknown> }[] = [];
  let fire: (event: string, data: Record<string, unknown>) => void = () => {};
  beforeEach(async () => {
    await groupCall.leave();
    sent = []; calls = []; senders = []; screens = [];
    groupCall.attach({
      emit: async (event, data) => {
        sent.push({ event, data });
        return { ok: true, data: event === 'gcall:start' ? { roomId: 'r', media: 'video', hostId: 'm', chatId: null, linkCode: null, joined: ['m', 'a'], ringing: [], knocking: [], peers: ['a'] } : {} } as never;
      },
      on: (cb) => { fire = cb; return () => {}; },
    }, { myId: 'm', iceServers: async () => [], toast: () => {} });
    await groupCall.start({ userIds: ['a'], media: 'video' });
    fire('gcall:signal', { roomId: 'r', from: 'a', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    await wait(20);
  });
  const told = () => sent.filter((s) => s.event === 'gcall:media').at(-1)?.data;

  it('everyone gets the screen and is told; stopping gives the camera back', async () => {
    const line = senders.find((s) => s.track?.kind === 'video')!;
    assert.equal(await groupCall.startScreenShare(), true);
    assert.equal(line.track, screens[0]);
    assert.deepEqual([told()?.video, told()?.screen], [true, true]);
    // someone who joins later gets the screen too
    fire('gcall:signal', { roomId: 'r', from: 'b', kind: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    await wait(20);
    assert.equal(senders.at(-1)?.track, screens[0]);
    groupCall.stopScreenShare();
    await wait();
    assert.deepEqual([line.track?.id, told()?.screen, screens[0].released, groupCall.getState().room?.sharing], ['camera', false, true, false]);
  });
  it('one person at a time; someone who left no longer counts', async () => {
    fire('gcall:media', { roomId: 'r', userId: 'a', muted: false, video: true, screen: true });
    assert.equal(sharerOf(groupCall.getState().room!), 'a');
    assert.equal(await groupCall.startScreenShare(), false);
    assert.equal(asked.length, 0);
    fire('gcall:state', { roomId: 'r', joined: ['m'], ringing: [], knocking: [], hostId: 'm' });
    assert.equal(sharerOf(groupCall.getState().room!), null);
  });
  it('leaving ends the capture', async () => {
    await groupCall.startScreenShare({ audio: true });
    await groupCall.leave();
    assert.equal(screens[0].released, true);
    assert.ok(calls.includes('stop'));
  });
});

describe('screen share rules', () => {
  it('a shared screen is always sent, also in low data mode', () => {
    for (const q of ['good', 'fair', 'poor'] as const) assert.equal(videoProfile(q, { screen: true, lowData: true }).enabled, true);
    assert.equal(videoProfile('good', { lowData: true }).enabled, false);
    assert.ok(audioBitrate('good', false, false, true) > audioBitrate('good'));
  });
  it('is sized for video encoders and never enlarged', () => {
    assert.equal(screenScale(1080, 2400, 1600), 1600 / 2400);
    assert.equal(screenScale(720, 1280, 1600), 1);
  });
  it('no picture-in-picture window over the shared screen', () => {
    const direct = { media: 'video', connected: true };
    assert.equal(pipWanted({ direct }), true);
    assert.equal(pipWanted({ direct, sharing: true }), false);
  });
  it('the viewer shows the screen whatever the camera is doing', () => {
    const src = readFileSync('src/app/call/video.tsx', 'utf8');
    assert.match(src, /remoteVideo && \(call\.call\?\.screenShare === 'peer' \|\| !call\.call\?\.peerVideoPaused\)/);
  });
  it('the native parts are in the build', () => {
    const m = 'modules/pingup-pip/';
    assert.match(readFileSync(m + 'expo-module.config.json', 'utf8'), /PingUpScreenModule/);
    assert.match(readFileSync(m + 'android/consumer-rules.pro', 'utf8'), /GetUserMediaImpl\$TrackPrivate/);
    // react-native-webrtc's sharing notification has no icon without it
    assert.ok(existsSync(m + 'android/src/main/res/drawable/ic_notification.xml'));
  });
});
