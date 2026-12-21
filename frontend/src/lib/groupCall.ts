import { useSyncExternalStore } from 'react';
import type { MediaStream as RTCMediaStream, RTCPeerConnection as PC } from 'react-native-webrtc';
import { OFFLINE_MESSAGE, requireOnline } from '@/lib/connectivity';
import { rtcAvailable } from '@/lib/features';
import { nowMs } from '@/lib/time';

/** Mesh group calls: every phone connects to every other, so a call holds at most this many people. */
export const MAX_CALL_PEOPLE = 4;

type Media = 'voice' | 'video';
type Ack<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export interface GroupPort {
  emit: <T = unknown>(event: string, data: Record<string, unknown>) => Promise<Ack<T>>;
  on: (cb: (event: string, data: Record<string, unknown>) => void) => () => void;
}
interface IceServer { urls: string | string[]; username?: string; credential?: string }

interface RoomDTO { roomId: string; media: Media; hostId: string; chatId: string | null; linkCode: string | null; joined: string[]; ringing: string[]; knocking: string[] }

export interface GroupRoom extends RoomDTO {
  /** asked to join through a link that needs the host's approval */
  waiting: boolean;
  /** when someone else first joined (the call timer), null while it's only me */
  startedAt: number | null;
  muted: boolean;
  video: boolean;
  speaker: boolean;
  /** other people's mute / camera state */
  peerMedia: Record<string, { muted: boolean; video: boolean }>;
  /** each person's remote media stream (development build) */
  streams: Record<string, string>;
  localUrl: string | null;
}
export interface GroupIncoming { roomId: string; media: Media; from: string; participants: string[] }
export interface GroupCallState { room: GroupRoom | null; incoming: GroupIncoming | null; ended: { reason: string; durationSec: number } | null; /** connected to the server */ ready: boolean }

let state: GroupCallState = { room: null, incoming: null, ended: null, ready: false };
const subs = new Set<() => void>();
const set = (patch: Partial<GroupCallState>) => { state = { ...state, ...patch }; for (const s of subs) s(); };
const patchRoom = (p: Partial<GroupRoom>) => { if (state.room) set({ room: { ...state.room, ...p } }); };

let port: GroupPort | null = null;
let off: (() => void) | null = null;
let me = '';
let getIce: () => Promise<IceServer[]> = async () => [];
let toast: (msg: string) => void = () => {};

/* ---------------- mesh media (react-native-webrtc, development build only) ---------------- */
type RTCModule = typeof import('react-native-webrtc');
let R: RTCModule | null = null;
const rtc = () => {
  if (!rtcAvailable) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  R ??= require('react-native-webrtc') as RTCModule;
  return R;
};
let local: RTCMediaStream | null = null;
const peers = new Map<string, { pc: PC; remoteSet: boolean; ice: unknown[] }>();

async function ensureLocal(media: Media) {
  const m = rtc();
  if (!m || local) return;
  try {
    local = await m.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as never,
      // smaller frames: up to 3 outgoing video streams at once
      video: media === 'video' ? ({ facingMode: 'user', width: 480, height: 360, frameRate: 20 } as never) : false,
    });
    patchRoom({ localUrl: media === 'video' ? local.toURL() : null });
  } catch {
    toast('Couldn’t start the microphone or camera');
  }
}

async function peer(userId: string) {
  const m = rtc();
  if (!m || !state.room) return null;
  const existing = peers.get(userId);
  if (existing) return existing;
  await ensureLocal(state.room.media);
  const roomId = state.room.roomId;
  const pc = new m.RTCPeerConnection({ iceServers: await getIce(), bundlePolicy: 'max-bundle' } as never);
  const entry = { pc, remoteSet: false, ice: [] as unknown[] };
  peers.set(userId, entry);
  for (const t of local?.getTracks() ?? []) pc.addTrack(t, local!);
  const p = pc as unknown as { addEventListener: (ev: string, cb: (e: { candidate?: unknown; streams?: RTCMediaStream[] }) => void) => void };
  p.addEventListener('icecandidate', (e) => {
    if (e.candidate) void port?.emit('gcall:signal', { roomId, to: userId, kind: 'ice', candidate: e.candidate });
  });
  p.addEventListener('track', (e) => {
    const s = e.streams?.[0];
    if (s && state.room) patchRoom({ streams: { ...state.room.streams, [userId]: s.toURL() } });
  });
  return entry;
}

async function offerTo(userId: string) {
  const e = await peer(userId);
  if (!e || !state.room) return;
  const offer = await e.pc.createOffer({} as never);
  await e.pc.setLocalDescription(offer);
  await port?.emit('gcall:signal', { roomId: state.room.roomId, to: userId, kind: 'offer', sdp: { type: 'offer', sdp: offer.sdp } });
}

async function onSignal(d: { roomId: string; from: string; kind: 'offer' | 'answer' | 'ice'; sdp?: { type: string; sdp: string }; candidate?: unknown }) {
  const m = rtc();
  if (!m || state.room?.roomId !== d.roomId) return;
  const e = await peer(d.from);
  if (!e) return;
  try {
    if (d.kind === 'offer' && d.sdp) {
      await e.pc.setRemoteDescription(new m.RTCSessionDescription(d.sdp));
      e.remoteSet = true;
      const answer = await e.pc.createAnswer();
      await e.pc.setLocalDescription(answer);
      await port?.emit('gcall:signal', { roomId: d.roomId, to: d.from, kind: 'answer', sdp: { type: 'answer', sdp: answer.sdp } });
    } else if (d.kind === 'answer' && d.sdp) {
      await e.pc.setRemoteDescription(new m.RTCSessionDescription(d.sdp));
      e.remoteSet = true;
    } else if (d.kind === 'ice' && d.candidate) {
      if (!e.remoteSet) { e.ice.push(d.candidate); return; }
      await e.pc.addIceCandidate(new m.RTCIceCandidate(d.candidate as never));
      return;
    }
    for (const c of e.ice.splice(0)) await e.pc.addIceCandidate(new m.RTCIceCandidate(c as never)).catch(() => {});
  } catch {
    /* a failed peer only drops that person's tile */
  }
}

function dropPeer(userId: string) {
  const e = peers.get(userId);
  if (e) { try { e.pc.close(); } catch { /* closed */ } }
  peers.delete(userId);
  if (state.room?.streams[userId]) {
    const { [userId]: _gone, ...rest } = state.room.streams;
    patchRoom({ streams: rest });
  }
}

function stopMedia() {
  for (const id of [...peers.keys()]) dropPeer(id);
  for (const t of local?.getTracks() ?? []) t.stop();
  local = null;
}

/* ---------------- room state ---------------- */
function enterRoom(d: RoomDTO & { peers?: string[]; waiting?: boolean }) {
  const prev = state.room?.roomId === d.roomId ? state.room : null;
  set({
    incoming: null,
    ended: null,
    room: {
      roomId: d.roomId, media: d.media, hostId: d.hostId, chatId: d.chatId, linkCode: d.linkCode, joined: d.joined, ringing: d.ringing, knocking: d.knocking,
      waiting: !!d.waiting,
      startedAt: prev?.startedAt ?? (d.joined.length > 1 ? nowMs() : null),
      muted: prev?.muted ?? false, video: prev?.video ?? d.media === 'video', speaker: prev?.speaker ?? d.media === 'video',
      peerMedia: prev?.peerMedia ?? {}, streams: prev?.streams ?? {}, localUrl: prev?.localUrl ?? null,
    },
  });
  if (!d.waiting) {
    void ensureLocal(d.media);
    // the newcomer calls everyone already in the room; they answer
    for (const id of d.peers ?? []) void offerTo(id);
  }
}

function finish(reason: string, durationSec = 0) {
  stopMedia();
  set({ room: null, ended: { reason, durationSec } });
}

function onEvent(event: string, d: Record<string, unknown>) {
  const room = state.room;
  const roomId = d.roomId as string | undefined;
  switch (event) {
    case 'gcall:incoming': {
      if (room) { void port?.emit('gcall:decline', { roomId }); return; }
      const from = (d.from as { id?: string } | undefined)?.id ?? (d.hostId as string);
      const participants = ((d.participants as { id: string }[] | undefined) ?? []).map((p) => p.id).filter((id) => id !== me);
      set({ incoming: { roomId: roomId!, media: d.media as Media, from, participants: participants.length ? participants : [from] } });
      return;
    }
    case 'gcall:state': {
      if (!room || room.roomId !== roomId) return;
      const joined = d.joined as string[];
      patchRoom({ joined, ringing: d.ringing as string[], knocking: d.knocking as string[], hostId: d.hostId as string, startedAt: room.startedAt ?? (joined.length > 1 && !room.waiting ? nowMs() : null) });
      return;
    }
    case 'gcall:left': if (room?.roomId === roomId) dropPeer(d.userId as string); return;
    case 'gcall:joined': return; // they send me an offer
    case 'gcall:declined': return;
    case 'gcall:signal': void onSignal(d as never); return;
    case 'gcall:media': {
      if (!room || room.roomId !== roomId) return;
      patchRoom({ peerMedia: { ...room.peerMedia, [d.userId as string]: { muted: !!d.muted, video: !!d.video } } });
      return;
    }
    case 'gcall:knock': return; // shown from room.knocking
    case 'gcall:admitted': enterRoom({ ...(d as unknown as RoomDTO), peers: d.peers as string[], waiting: false }); return;
    case 'gcall:ended': {
      if (state.incoming?.roomId === roomId) set({ incoming: null });
      if (!room || room.roomId !== roomId) return;
      const reason = d.reason as string;
      if (reason === 'not_admitted') toast('The host didn’t let you in');
      finish(reason, (d.durationSec as number) ?? 0);
      return;
    }
  }
}

/* ---------------- public API ---------------- */
export const groupCall = {
  getState: () => state,
  subscribe(l: () => void) { subs.add(l); return () => void subs.delete(l); },
  /** Mounted once (GroupCallHost): hook into the socket. */
  attach(p: GroupPort | null, opts: { myId: string; iceServers: () => Promise<IceServer[]>; toast: (m: string) => void }) {
    off?.();
    port = p;
    me = opts.myId;
    getIce = opts.iceServers;
    toast = opts.toast;
    off = p?.on(onEvent) ?? null;
    if (state.ready !== !!p) set({ ready: !!p });
  },
  get available() { return !!port; },
  /** my user id (to leave myself out of names) */
  get myId() { return me; },

  async start(input: { userIds?: string[]; chatId?: string; media: Media }) {
    if (!port) { toast(OFFLINE_MESSAGE); return false; }
    if (!requireOnline()) return false;
    if (state.room) { toast('You’re already on a call'); return false; }
    const r = await port.emit<RoomDTO>('gcall:start', input);
    if (!r.ok) { toast(r.error.message); return false; }
    enterRoom({ ...r.data, peers: [] });
    return true;
  },
  async accept() {
    const inc = state.incoming;
    if (!inc || !port) return false;
    const r = await port.emit<RoomDTO & { peers: string[] }>('gcall:accept', { roomId: inc.roomId });
    if (!r.ok) { set({ incoming: null }); toast(r.error.message); return false; }
    enterRoom(r.data);
    return true;
  },
  async decline() {
    const inc = state.incoming;
    if (!inc) return;
    set({ incoming: null });
    await port?.emit('gcall:decline', { roomId: inc.roomId });
  },
  async leave() {
    const room = state.room;
    if (!room) return;
    const dur = room.startedAt ? Math.round((nowMs() - room.startedAt) / 1000) : 0;
    finish('left', dur);
    await port?.emit('gcall:leave', { roomId: room.roomId });
  },
  async add(userIds: string[]) {
    const room = state.room;
    if (!room || !port) return false;
    const r = await port.emit<{ rung: string[] }>('gcall:add', { roomId: room.roomId, userIds });
    if (!r.ok) { toast(r.error.message); return false; }
    return true;
  },
  async preview(code: string) {
    if (!port) return null;
    const r = await port.emit<LinkPreview>('gcall:link-preview', { code });
    if (!r.ok) { toast(r.error.code === 'not_found' ? 'This call link was reset or doesn’t exist' : r.error.message); return null; }
    return r.data;
  },
  async joinLink(code: string) {
    if (!port) { toast(OFFLINE_MESSAGE); return false; }
    if (!requireOnline()) return false;
    if (state.room && state.room.linkCode !== code) { toast('You’re already on a call'); return false; }
    const r = await port.emit<RoomDTO & { peers: string[]; waiting: boolean }>('gcall:link-join', { code });
    if (!r.ok) { toast(r.error.message); return false; }
    enterRoom(r.data);
    return true;
  },
  async admit(userId: string, allow: boolean) {
    const room = state.room;
    if (!room || !port) return;
    const r = await port.emit('gcall:admit', { roomId: room.roomId, userId, allow });
    if (!r.ok) toast(r.error.message);
  },
  setMuted(muted: boolean) {
    for (const t of local?.getAudioTracks() ?? []) t.enabled = !muted;
    patchRoom({ muted });
    const room = state.room;
    if (room) void port?.emit('gcall:media', { roomId: room.roomId, muted, video: room.video });
  },
  setVideo(video: boolean) {
    for (const t of local?.getVideoTracks() ?? []) t.enabled = video;
    patchRoom({ video });
    const room = state.room;
    if (room) void port?.emit('gcall:media', { roomId: room.roomId, muted: room.muted, video });
  },
  setSpeaker(speaker: boolean) { patchRoom({ speaker }); },
  switchCamera() {
    for (const t of local?.getVideoTracks() ?? []) (t as unknown as { _switchCamera?: () => void })._switchCamera?.();
  },
  clearEnded() { if (state.ended) set({ ended: null }); },
};

export interface LinkPreview {
  code: string; media: Media; requireApproval: boolean; mine: boolean;
  creator: { id: string; name: string } | null; active: boolean; inCall: { id: string; name: string }[];
}

export function useGroupCall(): GroupCallState {
  return useSyncExternalStore(groupCall.subscribe, groupCall.getState, groupCall.getState);
}
