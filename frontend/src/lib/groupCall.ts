import { useSyncExternalStore } from 'react';
import type { MediaStream as RTCMediaStream, MediaStreamTrack as RTCTrack, RTCPeerConnection as PC, RTCRtpSender } from 'react-native-webrtc';
import { REACTION_MS, type CallReaction, type FloatingReaction } from '@/lib/callReactions';
import { silenceIncoming } from '@/lib/callSilenceCore';
import { offlineMessage, requireOnline } from '@/lib/connectivity';
import { roomIsVideo } from '@/lib/rtc/callKind';
import { applyMic, captureScreen, releaseScreen } from '@/lib/rtc/screenCapture';
import { endStream, endTrack } from '@/lib/rtc/endMedia';
import { rtcAvailable } from '@/lib/features';
import type { Logger } from '@/lib/logger';
import { isHeld, trackOn } from '@/lib/groupHoldCore';
import { nowMs } from '@/lib/time';
import { t } from '@/i18n/core';
import { buildRtcConfig } from '@/lib/rtc/ice';
import { protectIpNow } from '@/lib/rtc/ipProtectCore';
import { CAPTION_CHANNEL } from '@/lib/rtc/engine';

/** Mesh group calls: every phone connects to every other, so a call holds at most this many people. */
export const MAX_CALL_PEOPLE = 4;

type Media = 'voice' | 'video';
type Ack<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export interface GroupPort {
  emit: <T = unknown>(event: string, data: Record<string, unknown>) => Promise<Ack<T>>;
  on: (cb: (event: string, data: Record<string, unknown>) => void) => () => void;
}
interface IceServer { urls: string | string[]; username?: string; credential?: string }

interface RoomDTO { roomId: string; media: Media; hostId: string; chatId: string | null; linkCode: string | null; joined: string[]; ringing: string[]; knocking: string[]; hands?: string[]; onHold?: string[] }


export interface GroupRoom extends RoomDTO {
  /** asked to join through a link that needs the host's approval */
  waiting: boolean;
  /** when someone else first joined (the call timer), null while it's only me */
  startedAt: number | null;
  muted: boolean;
  video: boolean;
  speaker: boolean;
  /** the person chose the speaker themselves (otherwise a connected headset wins) */
  speakerPicked: boolean;
  /** the microphone is open (the permission was given) */
  micOn: boolean;
  /** other people's mute / camera state */
  peerMedia: Record<string, { muted: boolean; video: boolean; /** their video is their screen */ screen?: boolean }>;
  /** I'm sharing my screen, and with it the phone's own sound */
  sharing: boolean;
  sharingAudio: boolean;
  /** Android is asking whether to share the screen */
  shareAsking: boolean;
  /** each person's remote media stream (development build) */
  streams: Record<string, string>;
  /** goes up when someone's camera arrives: their video view has to start again */
  videoRev: Record<string, number>;
  localUrl: string | null;
  /** raised hands, first raised first */
  hands: string[];
  /** reactions floating up right now */
  reactions: FloatingReaction[];
  /** people (me too) who put this call on hold to take a 1-to-1 call */
  onHold: string[];
}
export interface GroupIncoming {
  roomId: string; media: Media; from: string; participants: string[];
  /** the group chat it was started from (null: someone called me and others) */
  chatId: string | null;
  /** the server's decline token for this room: Decline on the call notification works with PingUp in the background */
  dt?: string;
}
export interface GroupCallState { room: GroupRoom | null; incoming: GroupIncoming | null; ended: { reason: string; durationSec: number } | null; /** connected to the server */ ready: boolean }

let state: GroupCallState = { room: null, incoming: null, ended: null, ready: false };
const subs = new Set<() => void>();
let ringTimer: ReturnType<typeof setTimeout> | undefined;
const set = (patch: Partial<GroupCallState>) => {
  if ('incoming' in patch) clearTimeout(ringTimer);
  state = { ...state, ...patch };
  for (const s of subs) s();
};
/** a video call while anyone's camera is on, else a voice call */
export const groupIsVideo = (room: GroupRoom) => roomIsVideo(room, me);
const patchRoom = (p: Partial<GroupRoom>) => {
  if (!state.room) return;
  const room = { ...state.room, ...p };
  const video = groupIsVideo(room);
  // the call turned into voice or video: earpiece or loudspeaker, unless the person chose one
  if (video !== groupIsVideo(state.room) && !room.speakerPicked && p.speaker === undefined) room.speaker = video;
  set({ room });
  if (!video) freeCamera();
};
/** Now a voice call: the phone's camera is released; turning it on opens it again. */
function freeCamera() {
  const cams = local?.getVideoTracks() ?? [];
  if (!cams.length) return;
  for (const t of cams) { t.stop(); local?.removeTrack(t); }
  patchRoom({ localUrl: null });
  void syncVideo().finally(() => cams.forEach(endTrack));
}

let answering = 0;
let externalHold = false;
let port: GroupPort | null = null;
let off: (() => void) | null = null;
let me = '';
let getIce: () => Promise<IceServer[]> = async () => [];
let toast: (msg: string) => void = () => {};
/** diagnostics: people are "p1", "p2"…, never their ids */
let log: Pick<Logger, 'warn' | 'event'> | undefined;
const labels = new Map<string, string>();
const who = (userId: string) => {
  if (!labels.has(userId)) labels.set(userId, `p${labels.size + 1}`);
  return labels.get(userId)!;
};
/** the server stops ringing after 30 s; without a connection that news never comes */
const RING_LIMIT_MS = 45_000;
/** tries to repair the connection to one person; after that only a network change starts it again */
const MAX_RESTARTS = 5;
/** someone's sound should be here by now */
const CONNECT_WARN_MS = 20_000;
/** still broken after this: the other side, which normally repairs it, may not have noticed */
const LATE_RESTART_MS = 10_000;

/** Settings › Privacy › Calls › Silence unknown callers */
let silenceUnknown: () => boolean = () => false;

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
let screen: { stream: RTCMediaStream; track: RTCTrack } | null = null;
let audioShared = false;
interface Peer {
  pc: PC; remoteSet: boolean; ice: unknown[];
  /** kinds of network route this phone found: host, srflx, relay */
  routes: Set<string>;
  slow: ReturnType<typeof setTimeout>;
  /** new tries since the connection last worked */
  restarts: number;
  late?: ReturnType<typeof setTimeout>;
  /** a microphone / camera turned on later: 'wait' = still has to be offered to them */
  added?: 'wait' | 'offered';
  /** my video to them, and which track it carries (camera, screen or none) */
  video?: RTCRtpSender;
  sending?: RTCTrack | null;
  /** live captions: a pre-agreed data channel to this person (DTLS, phone to phone) */
  dc?: { readyState?: string; send(d: string): void; close(): void };
}
const peers = new Map<string, Peer>();
const dataListeners = new Set<(from: string, msg: unknown) => void>();
/** connections still being set up: signals that arrive meanwhile share them */
const opening = new Map<string, Promise<Peer | null>>();

/** changes whenever the media stops: a capture still waiting (permission box) sees that its call is over */
let gen = 0;
let capture: { gen: number; done: Promise<void> } | null = null;
/** one capture even when entering the room and its first offers ask for it at the same moment */
function ensureLocal() {
  if (capture?.gen !== gen) {
    const c = { gen, done: openLocal().finally(() => { if (capture === c) capture = null; }) };
    capture = c;
  }
  return capture.done;
}

/** the call whose microphone and camera were both refused: only a tap asks again, not every newcomer */
let denied = -1;
const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as never;
// smaller frames: up to 3 outgoing video streams at once
const VIDEO = { facingMode: 'user', width: 480, height: 360, frameRate: 20 } as never;

async function openLocal() {
  const m = rtc();
  const room = state.room;
  if (!m || !room || local || denied === gen) return;
  const media = room.media;
  // the camera opens only for someone whose camera is on (a declined video never lights it)
  const wantVideo = room.video;
  const mine = gen;
  try {
    const got = await m.mediaDevices.getUserMedia({ audio: AUDIO, video: wantVideo ? VIDEO : false });
    if (gen !== mine) { endStream(got); return; }
    local = got;
    // when only one of the two was allowed, the capture succeeds without the other
    const mic = got.getAudioTracks().length > 0;
    const camera = got.getVideoTracks().length > 0;
    // mute / camera-off tapped before the microphone and camera were ready still apply
    applyHold();
    patchRoom({ localUrl: camera ? local.toURL() : null, micOn: mic });
    // camera tapped while only the microphone was being opened
    if (!wantVideo && state.room?.video) { patchRoom({ video: false }); void turnOn('video'); }
    if (!mic || (wantVideo && !camera)) {
      log?.warn('gcall_media_failed', { media, reason: mic ? 'no_camera' : 'no_microphone' });
      noMedia(mic, camera);
    }
  } catch (err) {
    if (gen !== mine) return;
    denied = mine;
    log?.warn('gcall_media_failed', { media, err });
    noMedia(false, false);
  }
}

const MIC_OFF = () => t('callExtras.gMicOff');
const CAMERA_OFF = () => t('callExtras.gCameraOff');
/** Shown as muted / camera off, here and to the others: that's what they get. */
function noMedia(mic: boolean, camera: boolean) {
  const room = state.room;
  if (!room) return;
  patchRoom({ muted: room.muted || !mic, video: room.video && camera });
  toast(mic ? CAMERA_OFF() : MIC_OFF());
  sendMedia();
}
function sendMedia() {
  const room = state.room;
  // an older app shows my video only when it's "on", also when that is my screen
  if (room) void port?.emit('gcall:media', { roomId: room.roomId, muted: room.muted, video: room.video || room.sharing, screen: room.sharing });
}
/** for someone new: they take me for unmuted, with the camera as the call started, until I say otherwise */
const tellNewcomer = (room: GroupRoom) => { if (room.muted || room.sharing || room.video !== (room.media === 'video')) sendMedia(); };
/** the phone answered about the microphone / camera, and there is none to turn on */
const refused = (kind: 'audio' | 'video') => !!rtc() && !!state.room && !state.room.waiting && capture?.gen !== gen
  && !(kind === 'audio' ? local?.getAudioTracks() : local?.getVideoTracks())?.length;

/** kinds being opened after a refusal, with the call they are for (a second tap waits for the first) */
const turningOn = new Map<'audio' | 'video', number>();
/** Unmute / camera on without one: it may be allowed in Settings by now. Everyone gets the new track. */
async function turnOn(kind: 'audio' | 'video') {
  const m = rtc();
  const mine = gen;
  if (!m || turningOn.get(kind) === mine) return;
  turningOn.set(kind, mine);
  try {
    const got = await m.mediaDevices.getUserMedia({ audio: kind === 'audio' ? AUDIO : false, video: kind === 'video' ? VIDEO : false });
    const track = got.getTracks().find((t) => t.kind === kind);
    // the call ended while the permission box was open
    if (gen !== mine || !track) { endStream(got); if (gen === mine) throw new Error('no_track'); return; }
    if (local) { local.addTrack(track); endStream(got, { tracks: false }); } else local = got;
    // a held call stays silent until Return
    if ((state.room && isHeld(state.room.onHold, me)) || (kind === 'video' && screen)) track.enabled = false;
    // on at once: while it isn't, any room update in a voice call releases the camera again
    patchRoom(kind === 'audio' ? { muted: false, micOn: true } : { video: true, localUrl: local.toURL() });
    if (kind === 'video') await syncVideo();
    else for (const e of peers.values()) {
      try { e.pc.addTrack(track, local); e.added = 'wait'; } catch { /* that connection is closed */ }
    }
    // first the track, then the news: their app shows my video when it hears the camera is on
    await Promise.all([...peers].map(([id, e]) => offerAdded(id, e)));
    if (gen === mine) sendMedia();
  } catch (err) {
    if (gen !== mine) return;
    log?.warn('gcall_media_failed', { kind, err });
    toast(kind === 'audio' ? MIC_OFF() : CAMERA_OFF());
  } finally {
    if (turningOn.get(kind) === mine) turningOn.delete(kind);
  }
}
/** What my video line carries now: the shared screen (not on hold), else the camera. */
const outgoing = (): RTCTrack | null => (screen ? (state.room && isHeld(state.room.onHold, me) ? null : screen.track) : local?.getVideoTracks()[0] ?? null);
async function sizeVideo(e: Peer) {
  try {
    const p = e.video?.getParameters();
    if (!p?.encodings?.length) return;
    // up to 3 copies go out at once
    p.encodings = p.encodings.map((x) => Object.assign(x, screen ? { maxBitrate: 700_000, maxFramerate: 12 } : { maxBitrate: 800_000, maxFramerate: 20 }));
    await e.video!.setParameters(p);
  } catch { /* WebRTC picks its own size */ }
}
/** Everyone gets the right track; people without a video line from me yet are offered one. */
async function syncVideo() {
  const track = outgoing();
  await Promise.all([...peers].map(async ([id, e]) => {
    if (e.video) {
      if (e.sending === track) return;
      e.sending = track;
      await e.video.replaceTrack(track).catch(() => {});
    } else if (track) {
      try { e.video = e.pc.addTrack(track, local ?? screen!.stream); e.sending = track; e.added = 'wait'; } catch { return; /* that connection is closed */ }
      await offerAdded(id, e);
    }
    if (screen || e.sending) await sizeVideo(e);
  }));
}
async function endScreen() {
  const s = screen;
  if (!s) return;
  screen = null;
  patchRoom({ sharing: false, sharingAudio: false });
  applyHold();
  await syncVideo().finally(() => releaseScreen(s.stream));
}
/** Offer a track added during the call, once no other offer is under way with them. */
async function offerAdded(userId: string, e: Peer) {
  if (e.added !== 'wait' || peers.get(userId) !== e || signalingState(e.pc) !== 'stable') return;
  e.added = 'offered';
  await offerTo(userId);
}

/** One connection per person, also when several signals ask for it at the same moment. */
function peer(userId: string): Promise<Peer | null> {
  const existing = peers.get(userId);
  if (existing) return Promise.resolve(existing);
  const pending = opening.get(userId);
  if (pending) return pending;
  const p: Promise<Peer | null> = openPeer(userId, () => opening.get(userId) === p).finally(() => { if (opening.get(userId) === p) opening.delete(userId); });
  opening.set(userId, p);
  return p;
}

async function openPeer(userId: string, wanted: () => boolean): Promise<Peer | null> {
  const m = rtc();
  if (!m || !state.room) return null;
  const roomId = state.room.roomId;
  await ensureLocal();
  const rtcCfg = buildRtcConfig(await getIce(), await protectIpNow());
  // they left, or the call ended, while the microphone was opening
  if (!wanted() || state.room?.roomId !== roomId) return null;
  if (!rtcCfg.ok) {
    // Protect IP is on and there's no relay: leave rather than reveal this phone's IP
    log?.warn('gcall_no_relay', {});
    toast(t('callScreen.noRelay'));
    void groupCall.leave();
    return null;
  }
  const pc = new m.RTCPeerConnection({ ...rtcCfg.config, bundlePolicy: 'max-bundle' } as never);
  const since = nowMs();
  const status = () => {
    const s = pc as unknown as { connectionState?: string; iceConnectionState?: string; signalingState?: string };
    return { peer: who(userId), state: s.connectionState, ice: s.iceConnectionState, signaling: s.signalingState, answered: entry.remoteSet, routes: [...entry.routes].sort().join(' ') || 'none', ms: nowMs() - since };
  };
  const entry: Peer = {
    pc, remoteSet: false, ice: [], routes: new Set(), restarts: 0,
    slow: setTimeout(() => log?.warn('gcall_not_connected', status()), CONNECT_WARN_MS),
  };
  peers.set(userId, entry);
  for (const t of local?.getAudioTracks() ?? []) pc.addTrack(t, local!);
  const video = outgoing();
  if (video) { entry.video = pc.addTrack(video, local ?? screen!.stream); entry.sending = video; }
  // created on both phones before any offer (same id), so it needs no signalling of its own
  try {
    const dc = (pc as unknown as { createDataChannel: (l: string, o: object) => NonNullable<Peer['dc']> & { addEventListener(ev: 'message', cb: (e: { data?: unknown }) => void): void } })
      .createDataChannel(CAPTION_CHANNEL.label, { negotiated: true, id: CAPTION_CHANNEL.id, ordered: true });
    dc.addEventListener('message', (e) => {
      if (typeof e.data !== 'string' || e.data.length > 4096 || peers.get(userId) !== entry) return;
      try { const msg: unknown = JSON.parse(e.data); for (const l of dataListeners) l(userId, msg); } catch { /* not ours */ }
    });
    entry.dc = dc;
  } catch (err) {
    log?.warn('gcall_data_channel_failed', { peer: who(userId), err });
  }
  const p = pc as unknown as { addEventListener: (ev: string, cb: (e: { candidate?: unknown; streams?: RTCMediaStream[]; track?: { kind?: string } | null }) => void) => void };
  p.addEventListener('icecandidate', (e) => {
    if (!e.candidate) return;
    const route = / typ (host|srflx|prflx|relay)/.exec((e.candidate as { candidate?: string }).candidate ?? '')?.[1];
    if (route) entry.routes.add(route);
    void port?.emit('gcall:signal', { roomId, to: userId, kind: 'ice', candidate: e.candidate });
  });
  p.addEventListener('connectionstatechange', () => {
    if (peers.get(userId) !== entry) return; // closed by us
    const s = (pc as unknown as { connectionState?: string }).connectionState;
    if (s === 'connected') { clearTimeout(entry.slow); clearTimeout(entry.late); entry.late = undefined; entry.restarts = 0; log?.event('gcall_connected', status()); }
    else if (s === 'failed') {
      clearTimeout(entry.slow);
      log?.warn('gcall_connection_failed', status());
      // one side only, or both would offer at once
      if (me && me < userId && entry.restarts < MAX_RESTARTS) { entry.restarts += 1; void offerTo(userId, true); }
      // the other side does it, but if nothing changed I try once too
      else if (me > userId) entry.late ??= setTimeout(() => {
        if (peers.get(userId) !== entry) return;
        if ((pc as unknown as { connectionState?: string }).connectionState === 'failed') void offerTo(userId, true);
        else entry.late = undefined;
      }, LATE_RESTART_MS);
    }
    else if (s === 'disconnected') log?.event('gcall_connection_lost', status());
  });
  p.addEventListener('track', (e) => {
    const s = e.streams?.[0];
    if (!s || !state.room) return;
    if (e.track?.kind === 'audio' && isHeld(state.room.onHold, me)) (e.track as { enabled?: boolean }).enabled = false;
    const { streams, videoRev } = state.room;
    patchRoom({ streams: { ...streams, [userId]: s.toURL() }, ...(e.track?.kind === 'video' ? { videoRev: { ...videoRev, [userId]: (videoRev[userId] ?? 0) + 1 } } : {}) });
  });
  return entry;
}

/** On hold: my microphone and camera pause and the room goes quiet; back, mute and camera are as I left them. */
function applyHold() {
  const room = state.room;
  if (!room) return;
  const held = isHeld(room.onHold, me);
  applyMic(local?.getAudioTracks() ?? [], { paused: held, muted: room.muted, shared: room.sharingAudio, wasShared: audioShared });
  audioShared = room.sharingAudio;
  for (const t of local?.getVideoTracks() ?? []) t.enabled = !screen && trackOn('video', room, held);
  // a disabled screen track would end Android's capture: on hold it just isn't sent
  if (screen) void syncVideo();
  for (const e of peers.values()) {
    for (const r of (e.pc as unknown as { getReceivers?: () => { track?: { kind?: string; enabled: boolean } | null }[] }).getReceivers?.() ?? []) {
      if (r.track?.kind === 'audio') r.track.enabled = !held;
    }
  }
}
function setOnHold(onHold: string[]) {
  const room = state.room;
  if (!room) return;
  const was = isHeld(room.onHold, me);
  patchRoom({ onHold });
  if (was !== isHeld(onHold, me)) { log?.event(was ? 'gcall_resumed' : 'gcall_held', {}); applyHold(); }
}

const signalingState = (pc: PC) => (pc as unknown as { signalingState?: string }).signalingState;

async function sendSdp(roomId: string, to: string, kind: 'offer' | 'answer', sdp: string | undefined) {
  const r = await port?.emit('gcall:signal', { roomId, to, kind, sdp: { type: kind, sdp } });
  if (r && !r.ok) log?.warn('gcall_signal_refused', { peer: who(to), kind, errorCode: r.error.code });
}

/** `restart`: the network changed — new routes for the connection we already have */
async function offerTo(userId: string, restart = false) {
  try {
    const e = await peer(userId);
    if (!e || !state.room) return;
    if (restart) {
      // fresh TURN passwords before new routes (long calls outlive them)
      const cfg = buildRtcConfig(await getIce(), await protectIpNow());
      if (cfg.ok && peers.get(userId) === e) (e.pc as unknown as { setConfiguration?: (c: object) => void }).setConfiguration?.({ ...cfg.config, bundlePolicy: 'max-bundle' });
      if (!state.room) return;
    }
    const offer = await e.pc.createOffer({
      ...(restart && e.remoteSet ? { iceRestart: true } : {}),
      // without a microphone / camera of my own, still ask for theirs
      ...(local?.getAudioTracks().length ? {} : { offerToReceiveAudio: true }),
      ...(state.room.media === 'video' && !local?.getVideoTracks().length ? { offerToReceiveVideo: true } : {}),
    } as never);
    await e.pc.setLocalDescription(offer);
    await sendSdp(state.room.roomId, userId, 'offer', offer.sdp);
  } catch (err) {
    // they left meanwhile, or this person's connection failed: only their tile is affected
    if (peers.has(userId)) log?.warn('gcall_offer_failed', { peer: who(userId), restart, err });
  }
}

async function onSignal(d: { roomId: string; from: string; kind: 'offer' | 'answer' | 'ice'; sdp?: { type: string; sdp: string }; candidate?: unknown }) {
  const m = rtc();
  if (!m || state.room?.roomId !== d.roomId) return;
  const e = await peer(d.from);
  if (!e) return;
  try {
    if (d.kind === 'offer' && d.sdp) {
      // again with their first offer: at 'gcall:joined' their app may not be in the room yet
      if (!e.remoteSet && state.room) tellNewcomer(state.room);
      // both offered at once (both reconnected): one side's offer counts, and it sends it again
      if (signalingState(e.pc) === 'have-local-offer') {
        if (me < d.from) {
          const own = e.pc.localDescription;
          if (own) await sendSdp(d.roomId, d.from, 'offer', own.sdp);
          return;
        }
        await e.pc.setLocalDescription({ type: 'rollback' } as never);
      }
      // my own offer gave way to theirs: offer the added track again afterwards
      if (e.added) e.added = 'wait';
      await e.pc.setRemoteDescription(new m.RTCSessionDescription(d.sdp));
      e.remoteSet = true;
      const answer = await e.pc.createAnswer();
      await e.pc.setLocalDescription(answer);
      await sendSdp(d.roomId, d.from, 'answer', answer.sdp);
      await offerAdded(d.from, e);
    } else if (d.kind === 'answer' && d.sdp) {
      await e.pc.setRemoteDescription(new m.RTCSessionDescription(d.sdp));
      e.remoteSet = true;
      if (e.added === 'offered') e.added = undefined;
      await offerAdded(d.from, e);
    } else if (d.kind === 'ice' && d.candidate) {
      if (!e.remoteSet) { e.ice.push(d.candidate); return; }
      await e.pc.addIceCandidate(new m.RTCIceCandidate(d.candidate as never));
      return;
    }
    for (const c of e.ice.splice(0)) await e.pc.addIceCandidate(new m.RTCIceCandidate(c as never)).catch(() => {});
  } catch (err) {
    // a failed peer only drops that person's tile
    if (peers.get(d.from) === e) log?.warn('gcall_signal_failed', { peer: who(d.from), kind: d.kind, err });
  }
}

function dropPeer(userId: string) {
  const e = peers.get(userId);
  peers.delete(userId);
  if (e) {
    clearTimeout(e.slow);
    clearTimeout(e.late);
    try { e.dc?.close(); } catch { /* closed */ }
    try { e.pc.close(); } catch { /* closed */ }
  }
  opening.delete(userId);
  if (state.room?.streams[userId]) {
    const { [userId]: _gone, ...rest } = state.room.streams;
    patchRoom({ streams: rest });
  }
}

function stopMedia() {
  gen += 1;
  const shared = screen;
  screen = null;
  if (audioShared) applyMic(local?.getAudioTracks() ?? [], { paused: true, muted: true, shared: false, wasShared: true });
  audioShared = false;
  opening.clear();
  for (const id of [...peers.keys()]) dropPeer(id);
  if (local) endStream(local); // after the connections closed
  local = null;
  if (shared) releaseScreen(shared.stream);
}

/* ---------------- room state ---------------- */
function enterRoom(d: RoomDTO & { peers?: string[]; waiting?: boolean }, keep?: Partial<GroupRoom>) {
  const prev = state.room?.roomId === d.roomId ? state.room : null;
  set({
    incoming: null,
    ended: null,
    room: {
      roomId: d.roomId, media: d.media, hostId: d.hostId, chatId: d.chatId, linkCode: d.linkCode, joined: d.joined, ringing: d.ringing, knocking: d.knocking,
      waiting: !!d.waiting,
      startedAt: prev?.startedAt ?? (d.joined.length > 1 ? nowMs() : null),
      muted: prev?.muted ?? false, video: prev?.video ?? d.media === 'video', speaker: prev?.speaker ?? d.media === 'video', speakerPicked: prev?.speakerPicked ?? false, micOn: prev?.micOn ?? false,
      sharing: prev?.sharing ?? false, sharingAudio: prev?.sharingAudio ?? false, shareAsking: prev?.shareAsking ?? false,
      peerMedia: prev?.peerMedia ?? {}, streams: prev?.streams ?? {}, videoRev: prev?.videoRev ?? {}, localUrl: prev?.localUrl ?? null,
      hands: d.hands ?? prev?.hands ?? [], reactions: prev?.reactions ?? [], onHold: d.onHold ?? prev?.onHold ?? [],
      // carried in (Add participant) before the microphone / camera open
      ...keep,
    },
  });
  if (!d.waiting) {
    if (!prev || prev.waiting) log?.event('gcall_entered', { media: d.media, people: d.joined.length });
    void ensureLocal();
    // the newcomer calls everyone already in the room; they answer
    for (const id of d.peers ?? []) void offerTo(id);
  }
}

let reactionKey = 0;
function floatReaction(userId: string, emoji: string) {
  const room = state.room;
  if (!room) return;
  const key = ++reactionKey;
  // a handful at once is plenty on a small tile
  patchRoom({ reactions: [...room.reactions.slice(-11), { key, userId, emoji }] });
  setTimeout(() => { if (state.room) patchRoom({ reactions: state.room.reactions.filter((r) => r.key !== key) }); }, REACTION_MS);
}

function finish(reason: string, durationSec = 0) {
  log?.event('gcall_ended', { reason, durationSec });
  stopMedia();
  labels.clear();
  set({ room: null, ended: { reason, durationSec } });
}

function onEvent(event: string, d: Record<string, unknown>) {
  const room = state.room;
  const roomId = d.roomId as string | undefined;
  switch (event) {
    case 'gcall:incoming': {
      // the server rings by push as well when nobody confirms
      void port?.emit('gcall:ringing', { roomId });
      if (room) { void port?.emit('gcall:decline', { roomId }); return; }
      const from = (d.from as { id?: string } | undefined)?.id ?? (d.hostId as string);
      const chatId = (d.chatId as string | null | undefined) || null;
      // Silence unknown callers, like 1-to-1 calls: a call from one of my groups is never "unknown"; one
      // someone started with me and others is, when they aren't a saved contact (no ring; it's missed)
      if (!chatId && silenceIncoming(silenceUnknown(), roomId!, from)) return;
      const participants = ((d.participants as { id: string }[] | undefined) ?? []).map((p) => p.id).filter((id) => id !== me);
      set({ incoming: { roomId: roomId!, media: d.media as Media, from, participants: participants.length ? participants : [from], chatId, dt: typeof d.dt === 'string' ? d.dt : undefined } });
      ringTimer = setTimeout(() => groupCall.stopRinging(roomId), RING_LIMIT_MS);
      return;
    }
    case 'gcall:state': {
      if (!room || room.roomId !== roomId) return;
      const joined = d.joined as string[];
      patchRoom({ joined, ringing: d.ringing as string[], knocking: d.knocking as string[], hostId: d.hostId as string, ...(Array.isArray(d.hands) ? { hands: d.hands as string[] } : {}), ...(Array.isArray(d.onHold) ? { onHold: d.onHold as string[] } : {}), startedAt: room.startedAt ?? (joined.length > 1 && !room.waiting ? nowMs() : null) });
      return;
    }
    case 'gcall:left': if (room?.roomId === roomId) dropPeer(d.userId as string); return;
    case 'gcall:joined':
      // they send me an offer
      if (room && room.roomId === roomId) tellNewcomer(room);
      return;
    case 'gcall:declined': return;
    case 'gcall:signal': void onSignal(d as never); return;
    case 'gcall:media': {
      if (!room || room.roomId !== roomId) return;
      patchRoom({ peerMedia: { ...room.peerMedia, [d.userId as string]: { muted: !!d.muted, video: !!d.video, screen: !!d.screen } } });
      return;
    }
    case 'gcall:hand': {
      if (room?.roomId === roomId && Array.isArray(d.hands)) patchRoom({ hands: d.hands as string[] });
      return;
    }
    case 'gcall:hold': {
      // my own hold changes too: the server brings the room back when my 1-to-1 call ends
      if (room?.roomId === roomId && Array.isArray(d.onHold)) setOnHold(d.onHold as string[]);
      return;
    }
    case 'gcall:react': {
      if (room?.roomId === roomId && typeof d.emoji === 'string') floatReaction(d.userId as string, d.emoji);
      return;
    }
    case 'gcall:knock': return; // shown from room.knocking
    case 'gcall:admitted': enterRoom({ ...(d as unknown as RoomDTO), peers: d.peers as string[], waiting: false }); return;
    case 'gcall:ended': {
      if (state.incoming?.roomId === roomId) set({ incoming: null });
      if (!room || room.roomId !== roomId) return;
      const reason = d.reason as string;
      if (reason === 'not_admitted') toast(t('callExtras.gNotAdmitted'));
      finish(reason, (d.durationSec as number) ?? 0);
      return;
    }
  }
}

/* ---------------- public API ---------------- */
export const groupCall = {
  getState: () => state,
  subscribe(l: () => void) { subs.add(l); return () => void subs.delete(l); },
  /** live captions: a small JSON message to everyone connected in the room (data channels, not the server) */
  sendData(msg: unknown): number {
    const text = JSON.stringify(msg);
    let sent = 0;
    for (const e of peers.values()) {
      if (e.dc?.readyState !== 'open') continue;
      try { e.dc.send(text); sent += 1; } catch { /* closing */ }
    }
    return sent;
  },
  onData(cb: (from: string, msg: unknown) => void) { dataListeners.add(cb); return () => void dataListeners.delete(cb); },
  /** Mounted once (GroupCallHost): hook into the socket. */
  attach(p: GroupPort | null, opts: { myId: string; iceServers: () => Promise<IceServer[]>; toast: (m: string) => void; silenceUnknown?: () => boolean; log?: Pick<Logger, 'warn' | 'event'> }) {
    off?.();
    log = opts.log ?? log;
    port = p;
    me = opts.myId;
    getIce = opts.iceServers;
    toast = opts.toast;
    silenceUnknown = opts.silenceUnknown ?? (() => false);
    off = p?.on(onEvent) ?? null;
    if (state.ready !== !!p) set({ ready: !!p });
  },
  get available() { return !!port; },
  /** my user id (to leave myself out of names) */
  get myId() { return me; },

  async start(input: { userIds?: string[]; chatId?: string; media: Media }) {
    if (!port) { toast(offlineMessage()); return false; }
    if (!requireOnline()) return false;
    if (state.room) { toast(t('callExtras.gAlreadyOnCall')); return false; }
    const r = await port.emit<RoomDTO>('gcall:start', input);
    if (!r.ok) { log?.warn('gcall_start_failed', { errorCode: r.error.code }); toast(r.error.message); return false; }
    enterRoom({ ...r.data, peers: [] });
    return true;
  },
  async accept() {
    const inc = state.incoming;
    if (!inc || !port) return false;
    const r = await port.emit<RoomDTO & { peers: string[] }>('gcall:accept', { roomId: inc.roomId });
    if (!r.ok) { log?.warn('gcall_answer_failed', { errorCode: r.error.code }); set({ incoming: null }); toast(r.error.message); return false; }
    enterRoom(r.data);
    return true;
  },
  async decline() {
    const inc = state.incoming;
    if (!inc) return;
    set({ incoming: null });
    await port?.emit('gcall:decline', { roomId: inc.roomId });
  },
  /** The ringing is over without an answer here (ring time over, or the server says so). */
  stopRinging(roomId: string | undefined) {
    if (roomId && state.incoming?.roomId === roomId) set({ incoming: null });
  },
  async leave() {
    const room = state.room;
    if (!room) return;
    const dur = room.startedAt ? Math.round((nowMs() - room.startedAt) / 1000) : 0;
    finish('left', dur);
    await port?.emit('gcall:leave', { roomId: room.roomId });
  },
  /** The connection came back during a call: the server kept my place for a moment. Missed what happened since:
   *  take the current people, and offer everyone a fresh route (the phone may be on another network). */
  async rejoin() {
    const room = state.room;
    if (!room || !port) return;
    if (room.waiting) { if (room.linkCode) await groupCall.joinLink(room.linkCode); return; }
    const r = await port.emit<RoomDTO & { peers: string[] }>('gcall:rejoin', { roomId: room.roomId });
    const now = state.room;
    if (now?.roomId !== room.roomId) return;
    log?.event('gcall_rejoin', { ok: r.ok, errorCode: r.ok ? undefined : r.error.code });
    if (!r.ok) {
      // only when the server says so: a lost reply is tried again on the next connect
      if (r.error.code === 'call_not_found' || r.error.code === 'not_in_call') {
        finish('connection_lost', now.startedAt ? Math.round((nowMs() - now.startedAt) / 1000) : 0);
      }
      return;
    }
    for (const id of new Set([...peers.keys(), ...opening.keys()])) if (!r.data.peers.includes(id)) dropPeer(id);
    patchRoom({ joined: r.data.joined, ringing: r.data.ringing, knocking: r.data.knocking, hostId: r.data.hostId });
    if (r.data.onHold) setOnHold(r.data.onHold);
    for (const id of r.data.peers) void offerTo(id, true);
    sendMedia();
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
    if (!r.ok) { toast(r.error.code === 'not_found' ? t('callExtras.gLinkGone') : r.error.message); return null; }
    return r.data;
  },
  async joinLink(code: string) {
    if (!port) { toast(offlineMessage()); return false; }
    if (!requireOnline()) return false;
    if (state.room && state.room.linkCode !== code) { toast(t('callExtras.gAlreadyOnCall')); return false; }
    const r = await port.emit<RoomDTO & { peers: string[]; waiting: boolean }>('gcall:link-join', { code });
    if (!r.ok) { log?.warn('gcall_join_failed', { errorCode: r.error.code }); toast(r.error.message); return false; }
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
    if (!muted && refused('audio')) { void turnOn('audio'); return; }
    patchRoom({ muted });
    applyHold();
    sendMedia();
  },
  setVideo(video: boolean) {
    if (video && refused('video')) { void turnOn('video'); return; }
    patchRoom({ video });
    applyHold();
    sendMedia();
  },
  /** Share my screen with everyone (`audio`: what the phone plays too). One person at a time. */
  async startScreenShare(opts: { audio?: boolean } = {}): Promise<boolean> {
    const m = rtc();
    const room = state.room;
    if (!m || !room || room.waiting || screen || room.shareAsking || sharerOf(room)) return false;
    const mine = gen;
    patchRoom({ shareAsking: true });
    try {
      const got = await captureScreen(m.mediaDevices, { audio: !!opts.audio, maxSide: 1280 });
      // the call ended, or someone else was faster, while the phone was asking
      if (gen !== mine || !state.room || sharerOf(state.room)) { releaseScreen(got.stream); return false; }
      screen = { stream: got.stream, track: got.track };
      (got.track as unknown as { addEventListener: (e: string, cb: () => void) => void }).addEventListener('ended', () => { if (screen?.track === got.track) groupCall.stopScreenShare(); });
      patchRoom({ sharing: true, sharingAudio: got.audio });
      applyHold();
      await syncVideo();
      sendMedia();
      return gen === mine && !!screen;
    } catch (err) {
      if (gen === mine) { log?.warn('gcall_share_failed', { err }); groupCall.stopScreenShare(); }
      return false;
    } finally {
      if (gen === mine) patchRoom({ shareAsking: false });
    }
  },
  /** resolves once Android's capture is over */
  stopScreenShare(): Promise<void> {
    if (!screen) return Promise.resolve();
    const done = endScreen();
    sendMedia();
    return done;
  },
  setSpeaker(speaker: boolean) { patchRoom({ speaker, speakerPicked: true }); },
  /** I'm on hold in this room (taking a 1-to-1 call) */
  get held() { return !!state.room && isHeld(state.room.onHold, me); },
  /** held for a call in another app: only that call ending brings the room back */
  get externalHold() { return externalHold && groupCall.held; },
  /** a 1-to-1 call is being answered after holding the room: no automatic return meanwhile */
  get answering() { return answering > 0; },
  markAnswering(on: boolean) { answering = Math.max(0, answering + (on ? 1 : -1)); },
  /** Hold the room to take a 1-to-1 call, or come back to it (the server holds my live 1-to-1 call then). */
  async hold(held: boolean, external = false): Promise<{ ok: boolean; swapped: string | null }> {
    const room = state.room;
    if (!room || !port || room.waiting) return { ok: false, swapped: null };
    const r = await port.emit<{ held: boolean; swapped: string | null }>('gcall:hold', { roomId: room.roomId, held, ...(external ? { external: true } : {}) });
    if (state.room?.roomId !== room.roomId) return { ok: false, swapped: null };
    if (!r.ok) { if (!external) toast(r.error.message); return { ok: false, swapped: null }; }
    externalHold = held && external;
    const others = state.room.onHold.filter((id) => id !== me);
    setOnHold(held ? [...others, me] : others);
    return { ok: true, swapped: r.data.swapped };
  },
  /** ✋ shown on my tile for everyone, in the order hands went up */
  async raiseHand(raised: boolean) {
    const room = state.room;
    if (!room || !port || room.waiting) return;
    const before = room.hands;
    patchRoom({ hands: raised ? [...before.filter((id) => id !== me), me] : before.filter((id) => id !== me) });
    const r = await port.emit<{ hands: string[] }>('gcall:hand', { roomId: room.roomId, raised });
    if (state.room?.roomId !== room.roomId) return;
    if (r.ok) patchRoom({ hands: r.data.hands });
    else { patchRoom({ hands: before }); toast(r.error.message); }
  },
  /** float a reaction on my tile, here and for everyone else */
  async react(emoji: CallReaction) {
    const room = state.room;
    if (!room || !port || room.waiting) return;
    const r = await port.emit('gcall:react', { roomId: room.roomId, emoji });
    if (r.ok) floatReaction(me, emoji);
    else if (r.error.code === 'rate_limited') toast(t('callExtras.gTooManyReactions'));
  },
  switchCamera() {
    for (const t of local?.getVideoTracks() ?? []) (t as unknown as { _switchCamera?: () => void })._switchCamera?.();
  },
  clearEnded() { if (state.ended) set({ ended: null }); },
  /** "Add participant" on a 1-to-1 call: the call became this room (same call id). Enter it without ringing,
   *  keeping the call's timer and controls; I send offers to `peers` (the other side waits). */
  adopt(d: AdoptedRoom, keep: { startedAt: number; muted: boolean; video: boolean; speaker: boolean; speakerPicked?: boolean }) {
    if (state.room && state.room.roomId !== d.roomId) return false;
    // the other person's camera as it was in the 1-to-1 call
    const peerMedia: GroupRoom['peerMedia'] = {};
    for (const [id, video] of Object.entries(d.video ?? {})) if (id !== me) peerMedia[id] = { muted: false, video };
    enterRoom(d, { ...keep, peerMedia: { ...peerMedia, ...(state.room?.peerMedia ?? {}) } });
    if (keep.muted || (d.media === 'video' && !keep.video)) void port?.emit('gcall:media', { roomId: d.roomId, muted: keep.muted, video: keep.video });
    return true;
  },
};

/** a 1-to-1 call that grew into a group call room (call:add-people / call:to-group) */
export type AdoptedRoom = RoomDTO & { peers: string[]; /** each person's camera in the 1-to-1 call */ video?: Record<string, boolean> };

export interface LinkPreview {
  code: string; media: Media; requireApproval: boolean; mine: boolean;
  creator: { id: string; name: string } | null; active: boolean; inCall: { id: string; name: string }[];
}

/** who else is sharing their screen (only someone still in the call) */
export const sharerOf = (room: Pick<GroupRoom, 'joined' | 'peerMedia'>): string | null => room.joined.find((id) => id !== me && room.peerMedia[id]?.screen) ?? null;

export function useGroupCall(): GroupCallState {
  return useSyncExternalStore(groupCall.subscribe, groupCall.getState, groupCall.getState);
}
