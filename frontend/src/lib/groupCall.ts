import { useSyncExternalStore } from 'react';
import type { MediaStream as RTCMediaStream, MediaStreamTrack as RTCTrack, RTCPeerConnection as PC, RTCRtpSender } from 'react-native-webrtc';
import { REACTION_MS, type CallReaction, type FloatingReaction } from '@/lib/callReactions';
import { silenceIncoming } from '@/lib/callSilenceCore';
import { noteRingUntil } from '@/lib/ringRulesCore';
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
import { addErrorText, answerFits, audioLevels, cameraCapture, pickSpeaker, incomingOfferStep, MAX_OFFER_RESENDS, MAX_ROOM_PEOPLE, meshDegradation, meshVideo, notRungText, offerStep, politeTo, restartDelay, sendWithRetry, STALE_OFFER_MS } from '@/lib/rtc/groupCallCore';
import { preferOpus } from '@/lib/rtc/sdp';
import { loadWebRTC } from '@/lib/rtc/loadWebRTC';
import { audioBitrate, classify, QualityTracker, readStats, type Counters, type StatEntry } from '@/lib/rtc/quality';

/** Mesh group calls: every phone connects to every other, so a call holds at most this many people. */
export const MAX_CALL_PEOPLE = MAX_ROOM_PEOPLE;

type Media = 'voice' | 'video';
type Ack<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export interface GroupPort {
  emit: <T = unknown>(event: string, data: Record<string, unknown>) => Promise<Ack<T>>;
  on: (cb: (event: string, data: Record<string, unknown>) => void) => () => void;
}
interface IceServer { urls: string | string[]; username?: string; credential?: string }

interface RoomDTO { roomId: string; media: Media; hostId: string; chatId: string | null; linkCode: string | null; joined: string[]; ringing: string[]; knocking: string[]; hands?: string[]; onHold?: string[];
  /** reconnecting members, and everyone's last mute / camera / screen (server-kept) */
  away?: string[]; peerMedia?: Record<string, { muted: boolean; video: boolean; screen?: boolean; lowData?: boolean }> }


export interface GroupRoom extends RoomDTO {
  /** asked to join through a link that needs the host's approval */
  waiting: boolean;
  /** when someone else first joined (the call timer), null while it's only me */
  startedAt: number | null;
  muted: boolean;
  video: boolean;
  /** my camera: front (shown mirrored to me) or back */
  frontCamera: boolean;
  speaker: boolean;
  /** the person chose the speaker themselves (otherwise a connected headset wins) */
  speakerPicked: boolean;
  /** the microphone is open (the permission was given) */
  micOn: boolean;
  /** other people's mute / camera state */
  peerMedia: Record<string, { muted: boolean; video: boolean; /** their video is their screen */ screen?: boolean; /** they asked for light video and sound */ lowData?: boolean }>;
  /** Low data: my camera isn't sent, my sound is lighter, and the others send me lighter video */
  lowData: boolean;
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
  /** each person's connection: 'connecting' | 'connected' | 'disconnected' | 'failed' */
  peerState?: Record<string, string>;
  /** who is talking now (me included), null: nobody; only while Vaanio is on screen */
  speaking: string | null;
}
export interface GroupIncoming {
  roomId: string; media: Media; from: string; participants: string[];
  /** the group chat it was started from (null: someone called me and others) */
  chatId: string | null;
  /** the server's decline token for this room: Decline on the call notification works with Vaanio in the background */
  dt?: string;
}
/** a group chat's running call, for the chat's "Join" bar */
export interface ChatCall { roomId: string; media: Media; joined: string[]; max: number }
export interface GroupCallState { room: GroupRoom | null; incoming: GroupIncoming | null; ended: { reason: string; durationSec: number } | null; /** connected to the server */ ready: boolean;
  /** running calls of my group chats, by chat id (told by the server, or asked when a chat opens) */
  chatCalls: Record<string, ChatCall> }

let state: GroupCallState = { room: null, incoming: null, ended: null, ready: false, chatCalls: {} };
const setChatCall = (chatId: string, c: ChatCall | null) => {
  const next = { ...state.chatCalls };
  if (c) next[chatId] = c; else delete next[chatId];
  set({ chatCalls: next });
};
const toChatCall = (d: Record<string, unknown>): ChatCall | null => (typeof d.roomId === 'string' && Array.isArray(d.joined)
  ? { roomId: d.roomId, media: d.media === 'video' ? 'video' : 'voice', joined: d.joined as string[], max: typeof d.max === 'number' ? d.max : MAX_CALL_PEOPLE } : null);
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
  patchRoom({ localUrl: null, frontCamera: true }); // it opens again as the front camera
  void syncVideo().finally(() => cams.forEach(endTrack));
}

let answering = 0;
let externalHold = false;
/** another call (SIM, other app) has the phone: silent here at once, whatever the server says */
let localHold = false;
const heldHere = () => !!state.room && (localHold || isHeld(state.room.onHold, me));
let port: GroupPort | null = null;
let off: (() => void) | null = null;
let me = '';
let getIce: () => Promise<IceServer[]> = async () => [];
let toast: (msg: string) => void = () => {};
/** the Low data setting (Settings > Calls): a new call starts with it */
let lowDataPref: () => boolean = () => false;
/** a person's first name for toasts (set by the screen layer: keeps people data out of this module) */
let nameOf: (id: string) => string = () => '';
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

/** Settings › Privacy › Calls › Silence unknown callers */
let silenceUnknown: () => boolean = () => false;

/* ---------------- mesh media (react-native-webrtc, development build only) ---------------- */
type RTCModule = typeof import('react-native-webrtc');
let R: RTCModule | null = null;
const rtc = () => {
  if (!rtcAvailable) return null;
  R ??= loadWebRTC();
  return R;
};
let local: RTCMediaStream | null = null;
let screen: { stream: RTCMediaStream; track: RTCTrack } | null = null;
let audioShared = false;
interface Peer {
  pc: PC; remoteSet: boolean; ufrag?: string; ice: unknown[];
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
  audio?: RTCRtpSender;
  /** goes up with each local description: a resend only of the latest one */
  desc: number;
  /** when my offer went out (0: none waiting), its copies sent again, and its resend timer */
  offerAt: number;
  resends: number;
  answerWait?: ReturnType<typeof setTimeout>;
  /** their last offer, to spot a resent copy, and my latest description to them */
  lastOffer?: string;
  local?: { type: 'offer' | 'answer'; sdp: string };
  /** my pending offer is an ICE restart / a restart waits for its answer */
  restartOffer?: boolean;
  restartNext?: boolean;
  /** link quality from stats, and what was last applied to my senders */
  quality: QualityTracker;
  counters?: Counters;
  /** stats checks so far (a reading goes to the log every few) */
  statChecks?: number;
  tuned?: string;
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
const VIDEO = { facingMode: 'user', ...cameraCapture(1) } as never;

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
  // Low data: my camera is off for everyone (the screen I share still goes)
  if (room) void port?.emit('gcall:media', { roomId: room.roomId, muted: room.muted, video: (room.video && !room.lowData) || room.sharing, screen: room.sharing, lowData: room.lowData });
}
/** for someone new: they take me for unmuted, with the camera as the call started, until I say otherwise */
const tellNewcomer = (room: GroupRoom) => { if (room.muted || room.sharing || room.lowData || room.video !== (room.media === 'video')) sendMedia(); };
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
    if (heldHere() || (kind === 'video' && screen)) track.enabled = false;
    // on at once: while it isn't, any room update in a voice call releases the camera again
    patchRoom(kind === 'audio' ? { muted: false, micOn: true } : { video: true, localUrl: local.toURL() });
    if (kind === 'video') await syncVideo();
    else for (const e of peers.values()) {
      try { e.audio = e.pc.addTrack(track, local); e.added = 'wait'; } catch { /* that connection is closed */ }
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
/** Bitrates for this person: shared out over everyone I send to, lower on a weak link; voice is kept first. */
async function tune(e: Peer) {
  const room = state.room;
  if (!room) return;
  const q = e.quality.current;
  // they're on Low data: the lightest video and sound to them, whatever the link
  const theirs = !!room.peerMedia[[...peers].find(([, x]) => x === e)?.[0] ?? '']?.lowData;
  const v = e.video && e.sending ? meshVideo(peers.size, theirs ? 'poor' : q, !!screen) : null;
  const a = audioBitrate(q, room.lowData || theirs, false, room.sharingAudio);
  const key = `${a}|${screen ? 's' : 'c'}|${v ? `${v.maxBitrate}/${v.maxFramerate}/${v.scaleResolutionDownBy}` : '-'}`;
  if (e.tuned === key) return;
  e.tuned = key;
  const apply = async (s: RTCRtpSender | undefined, enc: Record<string, unknown>, degradation?: string) => {
    const p = s?.getParameters();
    if (!s || !p?.encodings?.length) { e.tuned = undefined; return; }
    p.encodings = p.encodings.map((x) => Object.assign(x, enc));
    if (degradation) (p as { degradationPreference?: unknown }).degradationPreference = degradation;
    await s.setParameters(p).catch(() => { e.tuned = undefined; });
  };
  try {
    await apply(e.audio, { maxBitrate: a });
    if (v) await apply(e.video, { ...v }, meshDegradation(!!screen));
  } catch { e.tuned = undefined; /* WebRTC picks its own rates */ }
}
const tuneAll = () => { for (const e of peers.values()) void tune(e); void fitCamera(); };
/** camera capture follows how many people get my video (set once per change, per camera track) */
let fitted = '';
async function fitCamera() {
  const track = local?.getVideoTracks()[0] as (RTCTrack & { applyConstraints?: (c: object) => Promise<void> }) | undefined;
  if (!track?.applyConstraints) return;
  const want = cameraCapture(peers.size);
  const key = `${track.id}|${want.width}|${want.frameRate}`;
  if (fitted === key) return;
  fitted = key;
  await track.applyConstraints(want).catch((err: unknown) => { fitted = ''; log?.warn('gcall_camera_fit_failed', { err }); });
}

/** each second (on screen): who is talking; every third: each link's loss / delay sets what I send that person */
const STATS_MS = 1_000;
const QUALITY_EVERY = 3;
let statsTimer: ReturnType<typeof setInterval> | undefined;
let statsTick = 0;
/** Vaanio is on screen (or in PiP); off: remote video rests and nobody's level is read */
let visible = true;
function watchLinks() {
  if (statsTimer) return;
  statsTimer = setInterval(() => {
    const quality = ++statsTick % QUALITY_EVERY === 0;
    const speakers = visible && !!state.room && !state.room.waiting;
    if ((!quality && !speakers) || !peers.size) return;
    const levels: Record<string, number> = {};
    let mine = 0;
    void Promise.all([...peers].map(async ([id, e]) => {
      const report = await (e.pc as unknown as { getStats?: () => Promise<Map<string, StatEntry & { audioLevel?: number }>> }).getStats?.().catch(() => null);
      if (!report || peers.get(id) !== e) return;
      if (speakers) {
        const l = audioLevels(report.values());
        levels[id] = l.heard;
        mine = Math.max(mine, l.mine ?? 0);
      }
      if (!quality) return;
      const { sample, counters } = readStats(report.values(), e.counters);
      const first = !e.counters;
      e.counters = counters;
      if (first) return;
      // a reading every few checks per person (Help › Diagnostics): direct or relay, delay, loss
      e.statChecks = (e.statChecks ?? 0) + 1;
      if (e.statChecks % 5 === 0) log?.event('gcall_stats', { peer: who(id), route: sample.route ?? 'unknown', rttMs: sample.rttMs, lossPct: Math.round(sample.lossPct), jitterMs: sample.jitterMs });
      const before = e.quality.current;
      if (e.quality.push(classify(sample)) !== before) log?.event('gcall_link_quality', { peer: who(id), quality: e.quality.current, ...sample });
      void tune(e);
    })).then(() => {
      const room = state.room;
      if (!speakers || !room || !visible) return;
      if (!room.muted && !isHeld(room.onHold, me)) levels[me] = mine;
      const speaking = pickSpeaker(levels, room.speaking);
      if (speaking !== room.speaking) patchRoom({ speaking });
    });
  }, STATS_MS);
}
/** Remote video on or off (Vaanio in the background without PiP: nothing to show, less to decode). */
function showRemoteVideo() {
  for (const e of peers.values()) {
    for (const r of (e.pc as unknown as { getReceivers?: () => { track?: { kind?: string; enabled: boolean } | null }[] }).getReceivers?.() ?? []) {
      if (r.track?.kind === 'video') r.track.enabled = visible;
    }
  }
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
    await tune(e);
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
const offerAdded = (userId: string, e: Peer) => serial(userId, () => offerAddedNow(userId, e));
async function offerAddedNow(userId: string, e: Peer) {
  if (e.added !== 'wait' || peers.get(userId) !== e || signalingState(e.pc) !== 'stable') return;
  e.added = 'offered';
  await makeOffer(userId, false);
}

/** per person: offers, answers and candidates are handled one at a time, in the order they came */
const chains = new Map<string, Promise<unknown>>();
function serial<T>(userId: string, job: () => Promise<T>): Promise<T | undefined> {
  const mine = gen;
  const run = (chains.get(userId) ?? Promise.resolve()).then(() => (gen === mine ? job() : undefined)).catch(() => undefined);
  chains.set(userId, run);
  void run.then(() => { if (chains.get(userId) === run) chains.delete(userId); });
  return run;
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
  const pc = new m.RTCPeerConnection(pcConfig(rtcCfg.config) as never);
  const since = nowMs();
  const status = () => {
    const s = pc as unknown as { connectionState?: string; iceConnectionState?: string; signalingState?: string };
    return { peer: who(userId), state: s.connectionState, ice: s.iceConnectionState, signaling: s.signalingState, answered: entry.remoteSet, routes: [...entry.routes].sort().join(' ') || 'none', ms: nowMs() - since };
  };
  const entry: Peer = {
    pc, remoteSet: false, ice: [], routes: new Set(), restarts: 0, desc: 0, offerAt: 0, resends: 0, quality: new QualityTracker(2, 2),
    slow: setTimeout(() => log?.warn('gcall_not_connected', status()), CONNECT_WARN_MS),
  };
  peers.set(userId, entry);
  for (const t of local?.getAudioTracks() ?? []) entry.audio = pc.addTrack(t, local!);
  // one more copy of my video: everyone's share of the uplink shrinks
  tuneAll();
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
    // a refused candidate (server busy) is sent again, while this connection lasts
    const sent = sendWithRetry(async () => port?.emit('gcall:signal', { roomId, to: userId, kind: 'ice', candidate: e.candidate }), { still: () => peers.get(userId) === entry && state.room?.roomId === roomId });
    void sent.then((r) => { if (r && !r.ok) log?.warn('gcall_signal_refused', { peer: who(userId), kind: 'ice', errorCode: r.error.code }); });
  });
  p.addEventListener('connectionstatechange', () => {
    if (peers.get(userId) !== entry) return; // closed by us
    const s = (pc as unknown as { connectionState?: string }).connectionState;
    if (s && state.room && ['connecting', 'connected', 'disconnected', 'failed'].includes(s) && state.room.peerState?.[userId] !== s) patchRoom({ peerState: { ...state.room.peerState, [userId]: s } });
    if (s === 'connected') { clearTimeout(entry.slow); clearTimeout(entry.late); entry.late = undefined; entry.restarts = 0; log?.event('gcall_connected', status()); void tune(entry); }
    else if (s === 'failed' || s === 'disconnected') {
      if (s === 'failed') { clearTimeout(entry.slow); log?.warn('gcall_connection_failed', status()); }
      else log?.event('gcall_connection_lost', status());
      repairLater(userId, entry, s);
    }
  });
  p.addEventListener('track', (e) => {
    const s = e.streams?.[0];
    if (!s || !state.room) return;
    if (e.track?.kind === 'audio' && heldHere()) (e.track as { enabled?: boolean }).enabled = false;
    if (e.track?.kind === 'video' && !visible) (e.track as { enabled?: boolean }).enabled = false;
    const { streams, videoRev } = state.room;
    patchRoom({ streams: { ...streams, [userId]: s.toURL() }, ...(e.track?.kind === 'video' ? { videoRev: { ...videoRev, [userId]: (videoRev[userId] ?? 0) + 1 } } : {}) });
  });
  return entry;
}

/** On hold: my microphone and camera pause and the room goes quiet; back, mute and camera are as I left them. */
function applyHold() {
  const room = state.room;
  if (!room) return;
  const held = heldHere();
  applyMic(local?.getAudioTracks() ?? [], { paused: held, muted: room.muted, shared: room.sharingAudio, wasShared: audioShared });
  audioShared = room.sharingAudio;
  for (const t of local?.getVideoTracks() ?? []) t.enabled = !screen && !room.lowData && trackOn('video', room, held);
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

/** PC settings; a restart must keep the pool size and bundling it started with */
const pcConfig = (c: object) => ({ ...c, bundlePolicy: 'max-bundle', iceCandidatePoolSize: 1 });

async function sendSdp(roomId: string, to: string, kind: 'offer' | 'answer', sdp: string | undefined, desc?: number) {
  const e = peers.get(to);
  // resent only while it is still my latest description for them (RN rewrites localDescription per candidate)
  const still = () => state.room?.roomId === roomId && peers.get(to) === e && (!e || desc === undefined || e.desc === desc);
  const r = await sendWithRetry(async () => port?.emit('gcall:signal', { roomId, to, kind, sdp: { type: kind, sdp } }), { still });
  if (r && !r.ok) log?.warn('gcall_signal_refused', { peer: who(to), kind, errorCode: r.error.code });
}

/** Mine set and sent: Opus with FEC and DTX at a speech bitrate (3 uplinks share the network). */
async function setLocal(roomId: string, userId: string, e: Peer, type: 'offer' | 'answer', raw: string | undefined) {
  const sdp = preferOpus(raw ?? '', { maxAverageBitrate: 24_000 });
  await e.pc.setLocalDescription({ type, sdp } as never);
  const desc = ++e.desc;
  e.local = { type, sdp };
  clearTimeout(e.answerWait);
  e.answerWait = undefined;
  if (type === 'offer') { e.offerAt = nowMs(); e.resends = 0; awaitAnswer(roomId, userId, e, desc); }
  else e.offerAt = 0;
  // not awaited: their candidates and answers keep flowing while the server is asked again
  void sendSdp(roomId, userId, type, sdp, desc);
}

/** No answer yet: the offer (or its answer) may have been lost on a weak network; send it again, then start over. */
function awaitAnswer(roomId: string, userId: string, e: Peer, desc: number) {
  e.answerWait = setTimeout(() => {
    e.answerWait = undefined;
    if (peers.get(userId) !== e || e.desc !== desc || signalingState(e.pc) !== 'have-local-offer' || state.room?.roomId !== roomId) return;
    if (e.resends < MAX_OFFER_RESENDS) {
      e.resends += 1;
      void sendSdp(roomId, userId, 'offer', e.local?.sdp, desc);
      awaitAnswer(roomId, userId, e, desc);
    } else if (e.restarts < MAX_RESTARTS) { e.restarts += 1; void offerTo(userId, true); }
  }, STALE_OFFER_MS);
}

/** Connection lost or broken: an ICE restart after a pause (the side that wins glare goes first). */
function repairLater(userId: string, e: Peer, conn: 'disconnected' | 'failed') {
  if (!me) return;
  clearTimeout(e.late);
  e.late = setTimeout(() => {
    e.late = undefined;
    const now = (e.pc as unknown as { connectionState?: string }).connectionState;
    if (peers.get(userId) !== e || (now !== 'disconnected' && now !== 'failed') || e.restarts >= MAX_RESTARTS) return;
    e.restarts += 1;
    void offerTo(userId, true);
  }, restartDelay(conn, me, userId));
}

/** `restart`: the network changed — new routes for the connection we already have */
const offerTo = (userId: string, restart = false) => serial(userId, () => makeOffer(userId, restart));
async function makeOffer(userId: string, restart: boolean) {
  try {
    const e = await peer(userId);
    if (!e || !state.room) return;
    const step = offerStep(signalingState(e.pc), restart, e.offerAt ? nowMs() - e.offerAt : 0);
    if (step === 'skip') return;
    // the answer to my last offer is on its way: restart once it's in
    if (step === 'after-answer') { e.restartNext = true; return; }
    // an exchange that never finished (lost offer or answer): start again from the last agreed one
    if (step === 'rollback') await e.pc.setLocalDescription({ type: 'rollback' } as never);
    if (restart) {
      // fresh TURN passwords before new routes (long calls outlive them)
      const cfg = buildRtcConfig(await getIce(), await protectIpNow());
      try {
        if (cfg.ok && peers.get(userId) === e) (e.pc as unknown as { setConfiguration?: (c: object) => void }).setConfiguration?.(pcConfig(cfg.config));
      } catch (err) { log?.warn('gcall_ice_config_failed', { peer: who(userId), err }); }
      if (!state.room || peers.get(userId) !== e) return;
      log?.event('gcall_ice_restart', { peer: who(userId) });
    }
    const offer = await e.pc.createOffer({
      ...(restart && e.remoteSet ? { iceRestart: true } : {}),
      // without a microphone / camera of my own, still ask for theirs
      ...(local?.getAudioTracks().length ? {} : { offerToReceiveAudio: true }),
      ...(state.room.media === 'video' && !local?.getVideoTracks().length ? { offerToReceiveVideo: true } : {}),
    } as never);
    if (!state.room) return;
    e.restartOffer = restart && e.remoteSet;
    if (restart) e.restartNext = false;
    await setLocal(state.room.roomId, userId, e, 'offer', offer.sdp);
  } catch (err) {
    // they left meanwhile, or this person's connection failed: only their tile is affected
    if (peers.has(userId)) log?.warn('gcall_offer_failed', { peer: who(userId), restart, err });
  }
}

type SignalIn = { roomId: string; from: string; kind: 'offer' | 'answer' | 'ice'; sdp?: { type: string; sdp: string }; candidate?: unknown };
/** goes up when someone leaves: their signals still queued from before are dropped, not given a new connection */
const departures = new Map<string, number>();
/** connections started over per person this call: a fresh one fits their new offer */
const rebuilt = new Map<string, number>();
const MAX_REBUILDS = 3;
function onSignal(d: SignalIn) {
  const seen = departures.get(d.from) ?? 0;
  return serial(d.from, async () => { if ((departures.get(d.from) ?? 0) === seen) await handleSignal(d); });
}
async function handleSignal(d: SignalIn) {
  const m = rtc();
  if (!m || state.room?.roomId !== d.roomId) return;
  const e = await peer(d.from);
  if (!e) return;
  try {
    if (d.kind === 'offer' && d.sdp) {
      // again with their first offer: at 'gcall:joined' their app may not be in the room yet
      if (!e.remoteSet && state.room) tellNewcomer(state.room);
      // a new ICE name means they reconnected: they may have missed my mute / camera changes
      const ufrag = /a=ice-ufrag:(\S+)/.exec(d.sdp.sdp)?.[1];
      if (e.remoteSet && e.ufrag && ufrag && ufrag !== e.ufrag) sendMedia();
      const step = incomingOfferStep(signalingState(e.pc), politeTo(me, d.from), e.lastOffer === d.sdp.sdp);
      // a copy of an offer I answered: my answer was probably lost
      if (step === 'resend-answer') { if (e.local?.type === 'answer') void sendSdp(d.roomId, d.from, 'answer', e.local.sdp, e.desc); return; }
      // both offered at once: mine counts, and goes again in case it was lost
      if (step === 'keep-mine') { if (e.local?.type === 'offer') void sendSdp(d.roomId, d.from, 'offer', e.local.sdp, e.desc); return; }
      if (step === 'rollback-answer') await e.pc.setLocalDescription({ type: 'rollback' } as never);
      e.ufrag = ufrag ?? e.ufrag;
      // my own offer gave way to theirs: offer the added track again afterwards
      if (e.added) e.added = 'wait';
      try {
        await e.pc.setRemoteDescription(new m.RTCSessionDescription(d.sdp));
      } catch (err) {
        // they started over (my answer never reached them): the new offer can't fit, so I start over too
        const n = rebuilt.get(d.from) ?? 0;
        if (!e.remoteSet || n >= MAX_REBUILDS) throw err;
        rebuilt.set(d.from, n + 1);
        log?.event('gcall_peer_rebuilt', { peer: who(d.from) });
        dropPeer(d.from);
        return handleSignal(d);
      }
      e.remoteSet = true;
      e.lastOffer = d.sdp.sdp;
      await flushIce(m, e);
      const answer = await e.pc.createAnswer();
      await setLocal(d.roomId, d.from, e, 'answer', answer.sdp);
      void tune(e);
      await offerAddedNow(d.from, e);
    } else if (d.kind === 'answer' && d.sdp) {
      // late or repeated (my offer was resent): already answered
      const ufrag = /a=ice-ufrag:(\S+)/.exec(d.sdp.sdp)?.[1];
      if (!answerFits(signalingState(e.pc), { restart: e.restartOffer, ufrag, theirs: e.ufrag })) return;
      e.ufrag = ufrag ?? e.ufrag;
      await e.pc.setRemoteDescription(new m.RTCSessionDescription(d.sdp));
      e.remoteSet = true;
      e.offerAt = 0;
      clearTimeout(e.answerWait);
      e.answerWait = undefined;
      if (e.added === 'offered') e.added = undefined;
      await flushIce(m, e);
      void tune(e);
      if (e.restartNext) await makeOffer(d.from, true);
      else await offerAddedNow(d.from, e);
    } else if (d.kind === 'ice' && d.candidate) {
      if (!e.remoteSet) { e.ice.push(d.candidate); return; }
      await e.pc.addIceCandidate(new m.RTCIceCandidate(d.candidate as never));
    }
  } catch (err) {
    // a failed peer only drops that person's tile
    if (peers.get(d.from) === e) log?.warn('gcall_signal_failed', { peer: who(d.from), kind: d.kind, err });
  }
}
/** candidates that came before their description */
async function flushIce(m: RTCModule, e: Peer) {
  for (const c of e.ice.splice(0)) await e.pc.addIceCandidate(new m.RTCIceCandidate(c as never)).catch(() => {});
}

function dropPeer(userId: string) {
  const e = peers.get(userId);
  peers.delete(userId);
  if (e) {
    clearTimeout(e.slow);
    clearTimeout(e.late);
    clearTimeout(e.answerWait);
    try { e.dc?.close(); } catch { /* closed */ }
    try { e.pc.close(); } catch { /* closed */ }
  }
  opening.delete(userId);
  if (state.room?.streams[userId]) {
    const { [userId]: _gone, ...rest } = state.room.streams;
    patchRoom({ streams: rest });
  }
  const room = state.room;
  if (room?.peerState?.[userId] || room?.speaking === userId) {
    const { [userId]: _was, ...peerState } = room.peerState ?? {};
    patchRoom({ peerState, ...(room.speaking === userId ? { speaking: null } : {}) });
  }
  // one copy fewer: the others get a bigger share of my uplink
  if (e) tuneAll();
}

function stopMedia() {
  gen += 1;
  const shared = screen;
  screen = null;
  if (audioShared) applyMic(local?.getAudioTracks() ?? [], { paused: true, muted: true, shared: false, wasShared: true });
  audioShared = false;
  opening.clear();
  chains.clear();
  rebuilt.clear();
  localHold = false;
  departures.clear();
  clearInterval(statsTimer);
  statsTimer = undefined;
  for (const id of [...peers.keys()]) dropPeer(id);
  if (local) endStream(local); // after the connections closed
  local = null;
  if (shared) releaseScreen(shared.stream);
}

/* ---------------- room state ---------------- */
/** the server's copy of everyone else's mute / camera (mine is my own) */
const othersMedia = (m: RoomDTO['peerMedia']) => Object.fromEntries(Object.entries(m ?? {}).filter(([id]) => id !== me));
function enterRoom(d: RoomDTO & { peers?: string[]; waiting?: boolean }, keep?: Partial<GroupRoom>) {
  const prev = state.room?.roomId === d.roomId ? state.room : null;
  set({
    incoming: null,
    ended: null,
    room: {
      roomId: d.roomId, media: d.media, hostId: d.hostId, chatId: d.chatId, linkCode: d.linkCode, joined: d.joined, ringing: d.ringing, knocking: d.knocking,
      waiting: !!d.waiting,
      startedAt: prev?.startedAt ?? (d.joined.length > 1 ? nowMs() : null),
      muted: prev?.muted ?? false, video: prev?.video ?? d.media === 'video', frontCamera: prev?.frontCamera ?? true, speaker: prev?.speaker ?? d.media === 'video', speakerPicked: prev?.speakerPicked ?? false, micOn: prev?.micOn ?? false,
      lowData: prev?.lowData ?? lowDataPref(),
      sharing: prev?.sharing ?? false, sharingAudio: prev?.sharingAudio ?? false, shareAsking: prev?.shareAsking ?? false,
      peerMedia: { ...(prev?.peerMedia ?? {}), ...othersMedia(d.peerMedia) }, away: d.away ?? [], streams: prev?.streams ?? {}, videoRev: prev?.videoRev ?? {}, localUrl: prev?.localUrl ?? null,
      hands: d.hands ?? prev?.hands ?? [], reactions: prev?.reactions ?? [], onHold: d.onHold ?? prev?.onHold ?? [],
      peerState: prev?.peerState ?? {}, speaking: prev?.speaking ?? null,
      // carried in (Add participant) before the microphone / camera open
      ...keep,
    },
  });
  if (!d.waiting) {
    if (!prev || prev.waiting) log?.event('gcall_entered', { media: d.media, people: d.joined.length });
    void ensureLocal();
    watchLinks();
    // the newcomer calls everyone already in the room; they answer
    for (const id of d.peers ?? []) void offerTo(id);
  }
}

/** someone left: their mute / camera state is theirs to tell again when they're back */
function forgetMedia(userId: string) {
  const pm = state.room?.peerMedia;
  if (!pm?.[userId]) return;
  const { [userId]: _gone, ...rest } = pm;
  patchRoom({ peerMedia: rest });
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

/** events that came before my id was known (a ring right after a cold start) */
let early: [string, Record<string, unknown>][] = [];
function onPortEvent(event: string, d: Record<string, unknown>) {
  if (me) onEvent(event, d);
  else if (early.length < 100) early.push([event, d]);
}

function onEvent(event: string, d: Record<string, unknown>) {
  const room = state.room;
  const roomId = d.roomId as string | undefined;
  switch (event) {
    case 'gcall:incoming': {
      if (room) { void port?.emit('gcall:decline', { roomId }); return; }
      // another group call is already ringing here: this one is declined, so its caller isn't left on "Ringing"
      if (state.incoming && state.incoming.roomId !== roomId) { void port?.emit('gcall:decline', { roomId }); return; }
      const from = (d.from as { id?: string } | undefined)?.id ?? (d.hostId as string);
      const chatId = (d.chatId as string | null | undefined) || null;
      // Silence unknown callers, like 1-to-1 calls: a call from one of my groups is never "unknown"; one
      // someone started with me and others is, when they aren't a saved contact (no ring; it's missed)
      if (!chatId && silenceIncoming(silenceUnknown(), roomId!, from)) return;
      // confirm ringing only when we really ring; otherwise the server rings by push
      void port?.emit('gcall:ringing', { roomId });
      // the server's ring deadline: the ring here ends with it
      noteRingUntil(roomId!, d.ringUntil, d.sentAt);
      const participants = ((d.participants as { id: string }[] | undefined) ?? []).map((p) => p.id).filter((id) => id !== me);
      set({ incoming: { roomId: roomId!, media: d.media as Media, from, participants: participants.length ? participants : [from], chatId, dt: typeof d.dt === 'string' ? d.dt : undefined } });
      ringTimer = setTimeout(() => groupCall.stopRinging(roomId), RING_LIMIT_MS);
      return;
    }
    case 'gcall:state': {
      if (!room || room.roomId !== roomId) return;
      const joined = d.joined as string[];
      patchRoom({ joined, ringing: d.ringing as string[], knocking: d.knocking as string[], hostId: d.hostId as string, ...(Array.isArray(d.hands) ? { hands: d.hands as string[] } : {}), ...(Array.isArray(d.onHold) ? { onHold: d.onHold as string[] } : {}), ...(Array.isArray(d.away) ? { away: d.away as string[] } : {}), ...(d.peerMedia && typeof d.peerMedia === 'object' ? { peerMedia: { ...room.peerMedia, ...othersMedia(d.peerMedia as RoomDTO['peerMedia']) } } : {}), startedAt: room.startedAt ?? (joined.length > 1 && !room.waiting ? nowMs() : null) });
      return;
    }
    case 'gcall:left': if (room?.roomId === roomId) { departures.set(d.userId as string, (departures.get(d.userId as string) ?? 0) + 1); dropPeer(d.userId as string); forgetMedia(d.userId as string); } return;
    case 'gcall:joined':
      if (room && room.roomId === roomId) {
        // a fresh app: a connection left from their earlier time in the call can't take their new offer
        const id = d.userId as string;
        if (id && id !== me && peers.has(id)) dropPeer(id);
        if (id) forgetMedia(id);
        // they send me an offer
        tellNewcomer(room);
      }
      return;
    case 'gcall:declined': return;
    case 'gcall:signal': void onSignal(d as never); return;
    case 'gcall:media': {
      if (!room || room.roomId !== roomId) return;
      const id = d.userId as string;
      const was = !!room.peerMedia[id]?.lowData;
      patchRoom({ peerMedia: { ...room.peerMedia, [id]: { muted: !!d.muted, video: !!d.video, screen: !!d.screen, lowData: !!d.lowData } } });
      // they turned Low data on or off: what I send them changes
      const e = peers.get(id);
      if (e && was !== !!d.lowData) void tune(e);
      return;
    }
    case 'gcall:chat-live': {
      if (typeof d.chatId === 'string') setChatCall(d.chatId, toChatCall(d));
      return;
    }
    case 'gcall:muted-by': {
      // someone in the call muted me: my own mic goes off here, and only I can turn it back on
      if (!room || room.roomId !== roomId || typeof d.by !== 'string') return;
      if (!room.muted) groupCall.setMuted(true);
      toast(t('callScreen.mutedBy', { name: nameOf(d.by) }));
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
  attach(p: GroupPort | null, opts: { myId: string; iceServers: () => Promise<IceServer[]>; toast: (m: string) => void; nameOf?: (id: string) => string; lowData?: () => boolean; silenceUnknown?: () => boolean; log?: Pick<Logger, 'warn' | 'event'> }) {
    off?.();
    log = opts.log ?? log;
    port = p;
    me = opts.myId;
    getIce = opts.iceServers;
    toast = opts.toast;
    if (opts.nameOf) nameOf = opts.nameOf;
    if (opts.lowData) lowDataPref = opts.lowData;
    silenceUnknown = opts.silenceUnknown ?? (() => false);
    early = [];
    off = p?.on(onPortEvent) ?? null;
    if (state.ready !== !!p) set({ ready: !!p });
  },
  /** My id is known now (it loads after the socket): events held until then are handled. */
  identify(myId: string) {
    me = myId;
    const held = early;
    early = [];
    if (myId) for (const [ev, d] of held) onEvent(ev, d);
  },
  get available() { return !!port; },
  /** my user id (to leave myself out of names) */
  get myId() { return me; },

  async start(input: { userIds?: string[]; chatId?: string; media: Media }) {
    if (!port) { toast(offlineMessage()); return false; }
    if (!requireOnline()) return false;
    if (state.room) { toast(t('callExtras.gAlreadyOnCall')); return false; }
    const r = await port.emit<RoomDTO>('gcall:start', input);
    if (!r.ok) {
      log?.warn('gcall_start_failed', { errorCode: r.error.code });
      // a bigger group: the caller has to pick who to ring
      if (r.error.code === 'too_many_participants' && input.chatId && !input.userIds) return 'pick' as const;
      toast(r.error.message);
      return false;
    }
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
  /** The server's saved ring (from /calls/current) after a missed `gcall:incoming`: ring as if it just came. */
  ringAgain(incoming: Record<string, unknown>) {
    if (state.room || state.incoming || typeof incoming?.roomId !== 'string') return false;
    onPortEvent('gcall:incoming', incoming);
    return true;
  },
  /** Answered on the lock screen but the ring itself was missed (cold start): ring from the notification's details. */
  ringFromNotice(n: { roomId: string; media: string; from: string; chatId?: string | null }) {
    if (state.room || state.incoming || !n.roomId || !n.from) return false;
    set({ incoming: { roomId: n.roomId, media: n.media === 'video' ? 'video' : 'voice', from: n.from, participants: [n.from], chatId: n.chatId || null } });
    ringTimer = setTimeout(() => groupCall.stopRinging(n.roomId), RING_LIMIT_MS);
    return true;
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
  async add(userIds: string[], nameOf: (id: string) => string = (id) => id) {
    const room = state.room;
    if (!room || !port) return false;
    const r = await port.emit<{ rung: string[] }>('gcall:add', { roomId: room.roomId, userIds });
    if (!r.ok) { toast(r.error.code === 'offline' ? r.error.message : addErrorText(r.error.code, MAX_CALL_PEOPLE)); return false; }
    // someone picked was on another call: say so (the others ring)
    const missed = notRungText(userIds, r.data?.rung, nameOf);
    if (missed) toast(missed);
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
  /** Ask whether this group chat has a call running (the chat screen, when it opens). */
  async checkChat(chatId: string) {
    if (!port) return;
    const r = await port.emit<Record<string, unknown>>('gcall:chat-call', { chatId });
    if (r.ok) setChatCall(chatId, toChatCall(r.data));
  },
  /** Join the group chat's running call from the chat (WhatsApp's "Join"). */
  async joinChat(roomId: string) {
    if (!port) { toast(offlineMessage()); return false; }
    if (!requireOnline()) return false;
    if (state.room) { toast(t('callExtras.gAlreadyOnCall')); return false; }
    const r = await port.emit<RoomDTO & { peers: string[] }>('gcall:join-chat', { roomId });
    if (!r.ok) { log?.warn('gcall_join_chat_failed', { errorCode: r.error.code }); toast(r.error.message); return false; }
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
  /** Low data (WhatsApp's "use less data"): my camera stops, my sound gets lighter, and the others send me less. */
  setLowData(on: boolean) {
    const room = state.room;
    if (!room || room.lowData === on) return;
    patchRoom({ lowData: on });
    applyHold();
    sendMedia();
    tuneAll();
    toast(on ? t('callScreen.lowDataOn') : t('callScreen.lowDataOff'));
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
  /** Vaanio on screen or in PiP (true), or in the background without PiP (false): remote video and the
   *  talking indicator rest meanwhile. Independent of my own camera pause (setVideo). */
  setVisible(on: boolean) {
    if (visible === on) return;
    visible = on;
    showRemoteVideo();
    if (!on && state.room?.speaking) patchRoom({ speaking: null });
  },
  /** I'm on hold in this room (taking a 1-to-1 call) */
  get held() { return !!state.room && isHeld(state.room.onHold, me); },
  /** held for a call in another app: only that call ending brings the room back */
  get externalHold() { return externalHold && groupCall.held; },
  /** Another call took the phone: my mic, camera and everyone's sound stop here now (no server round trip). */
  setLocalHold(on: boolean) {
    if (localHold === on) return;
    localHold = on;
    applyHold();
  },
  /** a 1-to-1 call is being answered after holding the room: no automatic return meanwhile */
  get answering() { return answering > 0; },
  markAnswering(on: boolean) { answering = Math.max(0, answering + (on ? 1 : -1)); },
  /** Hold the room to take a 1-to-1 call, or come back to it (the server holds my live 1-to-1 call then). */
  async hold(held: boolean, external = false): Promise<{ ok: boolean; swapped: string | null }> {
    const room = state.room;
    // "Return" (by hand or by itself) ends the quiet another call caused
    if (!held && localHold) { localHold = false; applyHold(); }
    if (!room || !port || room.waiting) return { ok: false, swapped: null };
    const r = await port.emit<{ held: boolean; swapped: string | null }>('gcall:hold', { roomId: room.roomId, held, ...(external ? { external: true } : {}) });
    if (state.room?.roomId !== room.roomId) return { ok: false, swapped: null };
    if (!r.ok) { if (!external) toast(r.error.message); return { ok: false, swapped: null }; }
    externalHold = held && external;
    const others = state.room.onHold.filter((id) => id !== me);
    setOnHold(held ? [...others, me] : others);
    return { ok: true, swapped: r.data.swapped };
  },
  /** Ask someone to mute (WhatsApp-style): their app turns their mic off; only they can turn it on again. */
  async mutePeer(userId: string) {
    const room = state.room;
    if (!room || !port || room.waiting) return;
    const r = await port.emit('gcall:mute-peer', { roomId: room.roomId, userId });
    if (r.ok) toast(t('callScreen.youMutedPeer', { name: nameOf(userId) }));
    else toast(r.error.message);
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
    const cams = local?.getVideoTracks() ?? [];
    if (!cams.length || !state.room) return;
    for (const t of cams) (t as unknown as { _switchCamera?: () => void })._switchCamera?.();
    patchRoom({ frontCamera: !state.room.frontCamera });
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
