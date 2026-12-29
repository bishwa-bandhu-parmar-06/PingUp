/// <reference types="node" />
/** Joining a group chat's running call from the chat (WhatsApp's "Join"). react-native-webrtc is replaced by a small fake. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { after, describe, it } from 'node:test';

const load = createRequire(__filename);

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
const answers: Record<string, unknown> = {
  'gcall:chat-call': { chatId: 'g2', roomId: null },
  'gcall:join-chat': { roomId: 'r1', media: 'voice', hostId: 'a', chatId: 'g1', linkCode: null, joined: ['a', 'c', 'b'], ringing: [], knocking: [], peers: ['a', 'c'] },
};
groupCall.attach({
  emit: async (event, data) => { sent.push({ event, data }); return { ok: true, data: answers[event] ?? {} } as never; },
  on: (cb) => { push = cb; return () => {}; },
}, { myId: 'b', iceServers: async () => [], toast: () => {} });

describe('group chat call: Join from the chat', () => {
  it('the server notices keep each chat’s running call; ended ones go away', async () => {
    push('gcall:chat-live', { chatId: 'g1', roomId: 'r1', media: 'video', joined: ['a', 'c'], max: 4 });
    assert.deepEqual(groupCall.getState().chatCalls.g1, { roomId: 'r1', media: 'video', joined: ['a', 'c'], max: 4 });
    await groupCall.checkChat('g2');
    assert.equal(groupCall.getState().chatCalls.g2, undefined);
    assert.deepEqual(sent.at(-1), { event: 'gcall:chat-call', data: { chatId: 'g2' } });
  });
  it('Join enters the call, then the bar can go back to it', async () => {
    assert.equal(await groupCall.joinChat('r1'), true);
    assert.deepEqual(sent.at(-1), { event: 'gcall:join-chat', data: { roomId: 'r1' } });
    assert.equal(groupCall.getState().room?.roomId, 'r1');
    // already in a call: no second join
    assert.equal(await groupCall.joinChat('r9'), false);
    push('gcall:chat-live', { chatId: 'g1', roomId: null, endedRoomId: 'r1' });
    assert.equal(groupCall.getState().chatCalls.g1, undefined);
  });
  it('the chat shows the bar, and its call buttons join a running call instead of starting another', () => {
    const chat = readFileSync('src/app/chat/[id].tsx', 'utf8');
    assert.match(chat, /isGroup \? <GroupCallJoinBar chatId=\{chat\.id\} disabled=\{chat\.left\} \/> : null/);
    assert.match(chat, /return void groupCall\.joinChat\(running\.roomId\)/);
    assert.match(readFileSync('src/store/live.ts', 'utf8'), /'gcall:chat-live'/);
  });
});
