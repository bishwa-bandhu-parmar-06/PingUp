import type { MediaStream as RTCMediaStream, MediaStreamTrack as RTCTrack, RTCPeerConnection as PC, RTCRtpSender } from 'react-native-webrtc';
import { rtcAvailable } from '@/lib/features';
import type { Logger } from '@/lib/logger';
import { callDataSaver, recordUsage } from '@/lib/dataSettingsCore';
import { audioBitrate, classify, QualityTracker, readStats, transportBytes, videoProfile, type Counters, type Quality, type StatEntry } from './quality';
import { applyMic, captureScreen, releaseScreen } from './screenCapture';
import { endStream, endTrack } from './endMedia';
import { preferOpus } from './sdp';

type Signal = 'call:offer' | 'call:answer' | 'call:ice-candidate';
type SignalData = { callId: string; from?: string; sdp?: unknown; candidate?: unknown };
export interface SignalPort {
  sendSignal: (event: Signal, data: { callId: string; sdp?: unknown; candidate?: unknown }) => Promise<unknown>;
  onSignal: (cb: (event: Signal, data: SignalData) => void) => () => void;
}
export interface IceServerConfig { urls: string | string[]; username?: string; credential?: string }
/** fresh ICE servers (TURN passwords expire): asked again before each ICE restart */
export type IceRefresh = () => Promise<{ iceServers: IceServerConfig[]; iceTransportPolicy?: 'all' | 'relay' } | null>;
/** an "Add participant" handover never keeps this call's microphone longer than this */
export const HANDOVER_LIMIT_MS = 15_000;
/** early signals kept for this many calls at once (call waiting: two can be setting up) */
const PENDING_CALLS = 4;

/** Keep early signals per call: one call's signals never push out another call's offer (pure). */
export function keepPending<S extends { data: { callId: string } }>(pending: Map<string, S[]>, sig: S, max = PENDING_CALLS): Map<string, S[]> {
  const next = new Map(pending);
  const id = sig.data.callId;
  next.set(id, [...(next.get(id) ?? []), sig].slice(-50));
  while (next.size > max) next.delete(next.keys().next().value as string);
  return next;
}

export interface EngineState {
  callId: string | null;
  localUrl: string | null;
  remoteUrl: string | null;
  quality: Quality;
  sharing: boolean;
  /** the phone's own sound is shared with the screen */
  sharingAudio: boolean;
  /** Android is asking whether to share the screen */
  shareAsking: boolean;
  error: string | null;
  /** the call screen's controls: kept here so minimising and reopening the screen shows the truth */
  muted: boolean;
  cameraOff: boolean;
  frontCamera: boolean;
  speaker: boolean;
  /** the person chose the speaker themselves (otherwise a connected headset wins) */
  speakerPicked: boolean;
  /** the microphone is open (the permission was given) */
  micOn: boolean;
  /** the media path broke (Wi-Fi ↔ mobile data, a tunnel…): the call is trying to get back */
  reconnecting: boolean;
  /** what couldn't be opened: 'mic' ends the call, 'camera' keeps it going audio-only */
  mediaError: 'mic' | 'camera' | null;
  /** the other side is sending video (a video call, or they switched a voice call to video) */
  remoteVideo: boolean;
  /** bumps when a remote video track arrives, so the video surface re-binds (voice → video switch) */
  remoteRev: number;
  /** the call moved into a group call room (Add participant): only this call's audio runs until the room's is up */
  handover: boolean;
  /** call waiting: I put this call on hold / the other person did (audio and video paused both ways) */
  held: boolean;
  peerHeld: boolean;
}

type Controls = Pick<EngineState, 'muted' | 'cameraOff' | 'frontCamera' | 'speaker' | 'speakerPicked'>;
const controlsOf = (s: EngineState): Controls => ({ muted: s.muted, cameraOff: s.cameraOff, frontCamera: s.frontCamera, speaker: s.speaker, speakerPicked: s.speakerPicked });
const IDLE: EngineState = { callId: null, localUrl: null, remoteUrl: null, quality: 'good', sharing: false, sharingAudio: false, shareAsking: false, error: null, muted: false, cameraOff: false, frontCamera: true, speaker: false, speakerPicked: false, micOn: false, reconnecting: false, mediaError: null, remoteVideo: false, remoteRev: 0, handover: false, held: false, peerHeld: false };
/** while the media path is down: the caller restarts ICE this often (each try finds new network routes) */
const ICE_RESTART_EVERY_MS = 4000;
/** 'disconnected' often heals by itself; wait this long before restarting */
const DISCONNECTED_GRACE_MS = 2000;
/** an offer (camera on, screen shared) nobody answered this long was lost on the way: it is sent again */
export const OFFER_AGAIN_MS = 5000;
/** live captions ride a pre-agreed data channel (DTLS-encrypted, phone to phone; the server never sees the text) */
export const CAPTION_CHANNEL = { label: 'pingup-cc', id: 7 } as const;
type DataChannel = { readyState?: string; send(data: string): void; close(): void; addEventListener(ev: 'message', cb: (e: { data?: unknown }) => void): void };

type RTCModule = typeof import('react-native-webrtc');
let mod: RTCModule | null = null;
/** react-native-webrtc is only required in a development build — Expo Go never touches it */
function rtc(): RTCModule | null {
  if (!rtcAvailable) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  mod ??= require('react-native-webrtc') as RTCModule;
  return mod;
}

/** One 1-to-1 WebRTC call at a time: Opus audio, adaptive video, low data mode and screen share. */
export function createCallEngine(deps: { log?: Pick<Logger, 'warn' | 'event'> } = {}) {
  let state: EngineState = IDLE;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<EngineState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };

  let pc: PC | null = null;
  let local: RTCMediaStream | null = null;
  /** my camera while an outgoing video call rings; start() takes its track over */
  let preview: { callId: string; stream: RTCMediaStream } | null = null;
  let previewRun = 0;
  let screen: RTCMediaStream | null = null;
  let screenTrack: RTCTrack | null = null;
  /** the shared screen isn't being sent (on hold) */
  let screenPaused = false;
  let audioShared = false;
  let cameraTrack: RTCTrack | null = null;
  let audioSender: RTCRtpSender | null = null;
  let videoSender: RTCRtpSender | null = null;
  let statsTimer: ReturnType<typeof setInterval> | null = null;
  let counters: Counters | undefined;
  /** bytes already counted for Network usage */
  let wire = { sent: 0, received: 0 };
  let tracker = new QualityTracker();
  let lowData = false;
  let signal: SignalPort | null = null;
  let unsubscribe: (() => void) | null = null;
  /** signals that arrived before start() (the offer can beat the screen), per call */
  let pending = new Map<string, { event: Signal; data: SignalData }[]>();
  let refreshIce: IceRefresh | undefined;
  let handoverTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingIce: unknown[] = [];
  let remoteSet = false;
  let offered = false;
  /** the side that made the first offer also drives ICE restarts (never both: no offer glare) */
  let offerer = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  /** a renegotiation (voice → video) is waiting for the current offer/answer round to finish */
  let needOffer = false;
  /** changes on every stop(): a start still waiting for the microphone sees that its call is over */
  let run = 0;
  let starting: Promise<boolean> | null = null;
  let channel: DataChannel | null = null;
  const dataListeners = new Set<(msg: unknown) => void>();
  let offerTimer: ReturnType<typeof setTimeout> | null = null;
  const signalingState = () => (pc as unknown as { signalingState?: string } | null)?.signalingState;
  /** Sends my offer, and again while no answer comes (the connection to the server dropped). */
  const sendOffer = async (sdp: string) => {
    if (offerTimer) clearTimeout(offerTimer);
    offerTimer = setTimeout(() => {
      offerTimer = null;
      const own = signalingState() === 'have-local-offer' ? pc?.localDescription?.sdp : undefined;
      if (own) void sendOffer(own).catch(() => {});
    }, OFFER_AGAIN_MS);
    (offerTimer as unknown as { unref?: () => void }).unref?.();
    await signal?.sendSignal('call:offer', { callId: state.callId!, sdp: { type: 'offer', sdp } });
  };
  const clearRestart = () => { if (restartTimer) clearTimeout(restartTimer); restartTimer = null; };
  /** on hold (either side): nothing is sent and nothing is played; otherwise the person's own choices */
  const paused = () => state.held || state.peerHeld;
  const applyTracks = () => {
    applyMic(local?.getAudioTracks() ?? [], { paused: paused(), muted: state.muted, shared: state.sharingAudio, wasShared: audioShared });
    audioShared = state.sharingAudio;
    // one video at a time: the camera rests while the screen is shared
    if (cameraTrack) cameraTrack.enabled = !screen && !paused() && !lowData && !state.cameraOff;
    // on hold the screen isn't sent; its track is never disabled: that ends Android's capture for good
    if (screen && screenPaused !== paused()) {
      screenPaused = paused();
      void videoSender?.replaceTrack(screenPaused ? null : screenTrack).catch(() => {});
    }
    for (const r of (pc as unknown as { getReceivers?: () => { track?: { enabled: boolean } | null }[] } | null)?.getReceivers?.() ?? []) {
      if (r.track) r.track.enabled = !paused();
    }
  };

  /** New ICE credentials → fresh candidates on whatever network the phone is on now. */
  const restartIce = async () => {
    if (!pc || !state.callId || !offerer) return;
    try {
      // long calls: the TURN password may have expired since the call started
      const cfg = await refreshIce?.().catch(() => null);
      if (cfg && pc) (pc as unknown as { setConfiguration?: (c: object) => void }).setConfiguration?.({ iceServers: cfg.iceServers, iceTransportPolicy: cfg.iceTransportPolicy ?? 'all', bundlePolicy: 'max-bundle' });
      if (!pc) return;
      const offer = await pc.createOffer({ iceRestart: true } as never);
      const sdp = preferOpus(offer.sdp ?? '', { maxAverageBitrate: lowData ? 16_000 : 24_000 });
      await pc.setLocalDescription({ type: 'offer', sdp });
      // offline right now: the next try sends it
      await sendOffer(sdp);
      deps.log?.event('call_ice_restart', {});
    } catch (err) {
      deps.log?.warn('rtc_ice_restart_failed', { err });
    }
  };
  const scheduleRestart = (delay: number) => {
    clearRestart();
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!state.reconnecting || !pc) return;
      void restartIce().finally(() => { if (state.reconnecting) scheduleRestart(ICE_RESTART_EVERY_MS); });
    }, delay);
  };

  /** Mid-call offer (a camera track was added): either side may send it — the server relays offers both ways and
   *  the other phone answers it like the first one. Waits while another round is in flight. */
  const renegotiate = async () => {
    if (!pc || !state.callId) return;
    if ((pc as unknown as { signalingState?: string }).signalingState !== 'stable') { needOffer = true; return; }
    needOffer = false;
    try {
      const offer = await pc.createOffer({} as never);
      const sdp = preferOpus(offer.sdp ?? '', { maxAverageBitrate: lowData ? 16_000 : 24_000 });
      await pc.setLocalDescription({ type: 'offer', sdp });
      await sendOffer(sdp);
    } catch (err) {
      deps.log?.warn('rtc_renegotiate_failed', { err });
    }
  };

  const tune = async () => {
    const q = tracker.current;
    if (audioSender) await applyEncoding(audioSender, { maxBitrate: audioBitrate(q, lowData, callDataSaver(), state.sharingAudio), priority: 'high', networkPriority: 'high' });
    if (videoSender) {
      const p = videoProfile(q, { lowData, screen: !!screen, saver: callDataSaver() });
      await applyEncoding(videoSender, { active: p.enabled, maxBitrate: p.maxBitrate, scaleResolutionDownBy: p.scaleResolutionDownBy, maxFramerate: p.maxFramerate });
    }
  };
  const applyEncoding = async (sender: RTCRtpSender, e: Record<string, unknown>) => {
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) return;
      params.encodings = params.encodings.map((x) => Object.assign(x, e));
      await sender.setParameters(params);
    } catch (err) {
      deps.log?.warn('rtc_encoding_failed', { err });
    }
  };

  const handle = async (event: Signal, data: SignalData) => {
    if (!pc || data.callId !== state.callId) return;
    const R = rtc()!;
    try {
      if (event === 'call:offer' && data.sdp) {
        // both phones offered at once (both switched to video): the caller's offer wins, the callee
        // rolls its own back, answers, and offers again afterwards
        if ((pc as unknown as { signalingState?: string }).signalingState === 'have-local-offer') {
          if (offerer) return;
          await pc.setLocalDescription({ type: 'rollback' } as never);
          needOffer = true;
        }
        await pc.setRemoteDescription(new R.RTCSessionDescription(data.sdp as { type: string; sdp: string }));
        remoteSet = true;
        await flushIce();
        const answer = await pc.createAnswer();
        const sdp = preferOpus(answer.sdp ?? '', { maxAverageBitrate: lowData ? 16_000 : 24_000 });
        await pc.setLocalDescription({ type: 'answer', sdp });
        await signal?.sendSignal('call:answer', { callId: data.callId, sdp: { type: 'answer', sdp } });
        if (needOffer) await renegotiate();
      } else if (event === 'call:answer' && data.sdp) {
        await pc.setRemoteDescription(new R.RTCSessionDescription(data.sdp as { type: string; sdp: string }));
        remoteSet = true;
        await flushIce();
        if (needOffer) await renegotiate();
      } else if (event === 'call:ice-candidate' && data.candidate) {
        if (!remoteSet) pendingIce.push(data.candidate);
        else await pc.addIceCandidate(new R.RTCIceCandidate(data.candidate as { candidate: string; sdpMid: string; sdpMLineIndex: number }));
      }
    } catch (err) {
      deps.log?.warn('rtc_signal_failed', { event, err });
    }
  };
  const flushIce = async () => {
    const R = rtc()!;
    const list = pendingIce;
    pendingIce = [];
    for (const c of list) await pc?.addIceCandidate(new R.RTCIceCandidate(c as { candidate: string; sdpMid: string; sdpMLineIndex: number })).catch(() => {});
  };

  let statPolls = 0;
  const pollStats = async () => {
    if (!pc) return;
    try {
      const report = (await pc.getStats()) as Map<string, StatEntry>;
      const { sample, counters: c } = readStats(report.values(), counters);
      counters = c;
      const b = transportBytes(report.values());
      recordUsage('calls', Math.max(0, b.sent - wire.sent), Math.max(0, b.received - wire.received));
      wire = b;
      // a reading every few polls (Help › Diagnostics): direct or relay, delay, loss
      if (++statPolls % 5 === 0) deps.log?.event('call_stats', { route: sample.route ?? 'unknown', rttMs: sample.rttMs, lossPct: Math.round(sample.lossPct), jitterMs: sample.jitterMs });
      const before = tracker.current;
      const q = tracker.push(classify(sample));
      if (q !== before) {
        deps.log?.event('call_quality', { quality: q, lossPct: Math.round(sample.lossPct), rttMs: sample.rttMs });
        await tune();
      }
      if (q !== state.quality) set({ quality: q });
    } catch {
      /* stats are best-effort */
    }
  };

  const cameraConstraints = () => ({ facingMode: state.frontCamera ? 'user' : 'environment', width: 640, height: 480, frameRate: 24 } as never);

  const engine = {
    get available() { return rtcAvailable; },
    getState: () => state,
    subscribe(l: () => void) { listeners.add(l); return () => void listeners.delete(l); },

    /** Listen for signalling before the call screen opens, so an early offer isn't lost. */
    attach(port: SignalPort | null) {
      unsubscribe?.();
      signal = port;
      unsubscribe = port?.onSignal((event, data) => {
        if (pc && data.callId === state.callId) void handle(event, data);
        else pending = keepPending(pending, { event, data });
      }) ?? null;
    },

    /** Show my camera while my video call rings (like other apps). Ended by stop() or taken over by start(). */
    async preview(callId: string) {
      const R = rtc();
      if (!R || state.callId || preview?.callId === callId) return;
      engine.endPreview();
      const mine = ++previewRun;
      try {
        const s = await R.mediaDevices.getUserMedia({ audio: false, video: cameraConstraints() as never });
        if (mine !== previewRun || state.callId) { endStream(s); return; }
        preview = { callId, stream: s };
        set({ localUrl: s.toURL() });
      } catch (err) {
        deps.log?.warn('call_preview_failed', { err });
      }
    },
    endPreview() {
      previewRun += 1;
      const had = preview;
      preview = null;
      if (!had) return;
      endStream(had.stream);
      if (!state.callId) set({ localUrl: null });
    },

    async start(opts: { callId: string; media: 'voice' | 'video'; outgoing: boolean; lowData: boolean; iceServers: IceServerConfig[]; iceTransportPolicy?: 'all' | 'relay'; refreshIce?: IceRefresh }) {
      const R = rtc();
      if (!R || !signal) return false;
      if (state.callId === opts.callId) return starting ?? true;
      // the ringing preview's camera carries on into the call (no second camera open, no black flash)
      const kept = preview?.callId === opts.callId && opts.media === 'video' ? preview.stream : null;
      if (kept) { preview = null; previewRun += 1; }
      engine.stop();
      const mine = run;
      const p = engine.open(R, opts, mine, kept);
      starting = p;
      void p.finally(() => { if (starting === p) starting = null; });
      return p;
    },

    /** start()'s work. true when the call ended meanwhile: whatever opened is closed and nothing failed. */
    async open(R: RTCModule, opts: { callId: string; media: 'voice' | 'video'; outgoing: boolean; lowData: boolean; iceServers: IceServerConfig[]; iceTransportPolicy?: 'all' | 'relay'; refreshIce?: IceRefresh }, mine: number, kept: RTCMediaStream | null = null): Promise<boolean> {
      const over = () => run !== mine;
      const capture = async (video: unknown) => {
        const s = await R.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as never, video: video as never });
        if (over()) { endStream(s); return null; }
        return s;
      };
      lowData = opts.lowData;
      refreshIce = opts.refreshIce;
      tracker = new QualityTracker();
      // mute / camera choices made while it was still ringing carry into the media
      set({ ...IDLE, ...controlsOf(state), callId: opts.callId });
      const keptVideo = kept?.getVideoTracks()[0];
      try {
        try {
          const got = await capture(opts.media === 'video' && !keptVideo ? cameraConstraints() : false);
          if (!got) { if (kept) endStream(kept); return true; }
          if (keptVideo) (got as unknown as { addTrack: (t: unknown) => void }).addTrack(keptVideo);
          local = got;
        } catch (err) {
          if (over()) return true;
          if (opts.media !== 'video') { set({ mediaError: 'mic' }); throw err; }
          // camera refused (or busy): the call still goes ahead audio-only instead of failing outright
          try {
            const got = await capture(false);
            if (!got) return true;
            local = got;
          } catch (err2) {
            if (over()) return true;
            set({ mediaError: 'mic' });
            if (kept) endStream(kept);
            throw err2;
          }
          deps.log?.warn('call_camera_failed', { err });
          set({ mediaError: 'camera', cameraOff: true });
        }
        // when only one of the two was allowed, the capture succeeds without the other
        if (!local.getAudioTracks().length) { set({ mediaError: 'mic' }); throw new Error('no_microphone'); }
        if (opts.media === 'video' && !local.getVideoTracks().length) set({ mediaError: 'camera', cameraOff: true });
        pc = new R.RTCPeerConnection({ iceServers: opts.iceServers, iceTransportPolicy: opts.iceTransportPolicy ?? 'all', bundlePolicy: 'max-bundle', iceCandidatePoolSize: 2 } as never);
        for (const t of local.getTracks()) {
          const sender = pc.addTrack(t, local);
          if (t.kind === 'audio') { audioSender = sender; t.enabled = !paused() && !state.muted; }
          else { videoSender = sender; cameraTrack = t; t.enabled = !paused() && !lowData && !state.cameraOff; }
        }
        // negotiated on both phones before the first offer, so no extra signalling round
        try {
          const dc = (pc as unknown as { createDataChannel: (l: string, o: object) => DataChannel }).createDataChannel(CAPTION_CHANNEL.label, { negotiated: true, id: CAPTION_CHANNEL.id, ordered: true });
          dc.addEventListener('message', (e) => {
            if (typeof e.data !== 'string' || e.data.length > 4096) return;
            try { const msg: unknown = JSON.parse(e.data); for (const l of dataListeners) l(msg); } catch { /* not ours */ }
          });
          channel = dc;
        } catch (err) {
          deps.log?.warn('rtc_data_channel_failed', { err });
        }
        const p = pc as unknown as { addEventListener: (ev: string, cb: (e: { candidate?: unknown; streams?: RTCMediaStream[] }) => void) => void; connectionState?: string };
        p.addEventListener('icecandidate', (e) => {
          if (e.candidate && state.callId) void signal?.sendSignal('call:ice-candidate', { callId: state.callId, candidate: e.candidate });
        });
        p.addEventListener('track', (e) => {
          const s = e.streams?.[0];
          const track = (e as { track?: { kind?: string; enabled: boolean } }).track;
          const video = track?.kind === 'video';
          if (track && paused()) track.enabled = false;
          if (s) set({ remoteUrl: s.toURL(), ...(video ? { remoteVideo: true, remoteRev: state.remoteRev + 1 } : {}) });
        });
        p.addEventListener('connectionstatechange', () => {
          const cs = p.connectionState;
          if (cs === 'connected') {
            if (state.reconnecting) deps.log?.event('call_reconnected', {});
            clearRestart();
            if (state.reconnecting) set({ reconnecting: false });
          } else if (cs === 'disconnected' || cs === 'failed') {
            // keep the call: show "Reconnecting…" and (caller) restart ICE until media flows again
            if (cs === 'failed') deps.log?.warn('call_ice_failed', {});
            if (!state.reconnecting) set({ reconnecting: true, quality: 'poor' });
            if (offerer && (cs === 'failed' || !restartTimer)) scheduleRestart(cs === 'failed' ? 0 : DISCONNECTED_GRACE_MS);
          }
        });
        set({ localUrl: cameraTrack ? local.toURL() : null, micOn: true });
        await tune();
        if (over()) return true;
        statsTimer = setInterval(() => void pollStats(), 2000);

        // replay signals that arrived early (the offer, candidates)
        const early = pending.get(opts.callId) ?? [];
        pending = new Map(pending);
        pending.delete(opts.callId);
        for (const x of early) await handle(x.event, x.data);
        if (over()) return true;

        offerer = opts.outgoing;
        if (opts.outgoing && !offered) {
          offered = true;
          // without a camera of my own, still ask for theirs
          const offer = await pc.createOffer((opts.media === 'video' && !cameraTrack ? { offerToReceiveVideo: true } : {}) as never);
          const sdp = preferOpus(offer.sdp ?? '', { maxAverageBitrate: lowData ? 16_000 : 24_000 });
          await pc.setLocalDescription({ type: 'offer', sdp });
          await sendOffer(sdp);
        }
        return true;
      } catch (err) {
        if (over()) return true;
        deps.log?.warn('call_failed', { errorCode: 'media_start', err });
        const mediaError = state.mediaError ?? 'mic';
        engine.stop();
        set({ error: 'Couldn’t start the microphone', mediaError });
        return false;
      }
    },

    /** Voice → video during a live call: open the camera, add its track and renegotiate (call:offer / call:answer
     *  through the server, which the other phone answers like the first offer). */
    async upgradeToVideo(): Promise<'ok' | 'camera' | 'unavailable'> {
      const R = rtc();
      if (!R || !pc || !local || state.handover) return 'unavailable';
      if (cameraTrack) {
        engine.setCamera(true);
        return 'ok';
      }
      const mine = run;
      try {
        const cam = await R.mediaDevices.getUserMedia({ audio: false, video: cameraConstraints() });
        const track = cam.getVideoTracks()[0];
        if (!track) throw new Error('no_track');
        // the call ended / moved meanwhile, or a second tap already opened the camera
        if (run !== mine || !pc || !local || cameraTrack || state.handover) { endStream(cam); return run === mine && cameraTrack ? 'ok' : 'unavailable'; }
        local.addTrack(track);
        endStream(cam, { tracks: false });
        cameraTrack = track;
        // switched to video while on hold: the camera stays dark until Resume
        track.enabled = !screen && !lowData && !paused();
        const added = !videoSender;
        if (!videoSender) videoSender = pc.addTrack(track, local);
        else if (!screen) await videoSender.replaceTrack(track);
        set({ localUrl: local.toURL(), cameraOff: false, mediaError: null });
        if (added) await renegotiate();
        await tune();
        return 'ok';
      } catch (err) {
        if (run !== mine) return 'unavailable';
        deps.log?.warn('call_camera_failed', { err, upgrade: true });
        set({ mediaError: 'camera' });
        return 'camera';
      }
    },

    setMuted(muted: boolean) {
      set({ muted });
      applyTracks();
    },
    setCamera(on: boolean) {
      // no camera yet (the camera was refused at the start, or a voice call): open it now
      if (on && !cameraTrack && pc && !state.handover) { void engine.upgradeToVideo(); return; }
      set({ cameraOff: !on });
      applyTracks();
    },
    /** call waiting: on hold by me or by the other person pauses audio and video both ways */
    setHold(who: 'me' | 'peer', on: boolean) {
      if ((who === 'me' ? state.held : state.peerHeld) === on) return;
      set(who === 'me' ? { held: on } : { peerHeld: on });
      applyTracks();
    },
    /** live captions: a small JSON message to the other phone over the call's data channel */
    sendData(msg: unknown): boolean {
      if (channel?.readyState !== 'open') return false;
      try { channel.send(JSON.stringify(msg)); return true; } catch { return false; }
    },
    onData(cb: (msg: unknown) => void) { dataListeners.add(cb); return () => void dataListeners.delete(cb); },
    switchCamera() {
      (cameraTrack as unknown as { _switchCamera?: () => void } | null)?._switchCamera?.();
      set({ frontCamera: !state.frontCamera });
    },
    /** the call's audio route (the phone applies it — see CallMediaHost) */
    setSpeaker(speaker: boolean, picked = true) { set({ speaker, speakerPicked: picked }); },
    /** a new call: unmuted, front camera (off in a voice call: no camera is open), speaker for video calls */
    resetControls(media: 'voice' | 'video') {
      set({ muted: false, cameraOff: media !== 'video', frontCamera: true, speaker: media === 'video', speakerPicked: false });
    },
    /** my camera is really sending: a track is open and I didn't turn it off */
    cameraLive: () => !!cameraTrack && !state.cameraOff && cameraTrack.readyState !== 'ended',
    async setLowData(on: boolean) {
      lowData = on;
      applyTracks();
      await tune();
    },

    /** Android MediaProjection (the system asks the user first; a foreground service shows while sharing).
     *  `audio`: also what the phone plays (sharingAudio says whether that worked). */
    async startScreenShare(opts: { audio?: boolean } = {}): Promise<boolean> {
      const R = rtc();
      if (!R || !pc || !local || screen || state.shareAsking) return false;
      const mine = run;
      set({ shareAsking: true });
      try {
        const got = await captureScreen(R.mediaDevices, { audio: !!opts.audio, maxSide: 1600 });
        // the call ended or moved while the phone was asking
        if (run !== mine || !pc || !local || state.handover) { releaseScreen(got.stream); return false; }
        screen = got.stream;
        screenTrack = got.track;
        screenPaused = paused();
        (screenTrack as unknown as { addEventListener: (e: string, cb: () => void) => void }).addEventListener('ended', () => { if (screen === got.stream) void engine.stopScreenShare(); });
        set({ sharing: true, sharingAudio: got.audio });
        applyTracks();
        if (videoSender) await videoSender.replaceTrack(screenPaused ? null : screenTrack);
        else {
          // no camera in this call: the screen brings its own video line
          videoSender = pc.addTrack(screenTrack, local);
          if (screenPaused) await videoSender.replaceTrack(null);
          await renegotiate();
        }
        await tune();
        return run === mine && screen === got.stream;
      } catch (err) {
        deps.log?.warn('screen_share_failed', { err });
        if (run === mine && screen) await engine.stopScreenShare();
        return false;
      } finally {
        if (run === mine) set({ shareAsking: false });
      }
    },
    async stopScreenShare() {
      const shared = screen;
      if (!shared) return;
      screen = null;
      screenTrack = null;
      set({ sharing: false, sharingAudio: false });
      applyTracks();
      await videoSender?.replaceTrack(cameraTrack).catch(() => {});
      releaseScreen(shared);
      await tune();
    },

    /** Camera off for good (now a voice call): the phone's camera is released; turning it on opens it again. */
    freeCamera() {
      if (cameraTrack) {
        const cam = cameraTrack;
        cam.stop();
        local?.removeTrack(cam);
        if (!screen) void videoSender?.replaceTrack(null).catch(() => {});
        cameraTrack = null;
        endTrack(cam);
      }
      set({ localUrl: null, cameraOff: true });
    },
    /** "Add participant": the call is moving into a group call room. Free the camera (the room opens its own) and
     *  keep only this connection's audio until the room's media is up — then stop(). */
    beginHandover() {
      if (!state.callId || state.handover) return;
      void engine.stopScreenShare();
      engine.freeCamera();
      set({ handover: true, sharing: false });
      // the room never came up (or nobody stopped this engine): free the microphone anyway
      if (handoverTimer) clearTimeout(handoverTimer);
      handoverTimer = setTimeout(() => { handoverTimer = null; if (state.handover) engine.stop(); }, HANDOVER_LIMIT_MS);
    },

    stop() {
      run += 1;
      starting = null;
      clearRestart();
      if (offerTimer) clearTimeout(offerTimer);
      offerTimer = null;
      if (handoverTimer) clearTimeout(handoverTimer);
      handoverTimer = null;
      refreshIce = undefined;
      offerer = false;
      if (statsTimer) clearInterval(statsTimer);
      statsTimer = null;
      const shared = screen;
      if (audioShared) applyMic(local?.getAudioTracks() ?? [], { paused: true, muted: true, shared: false, wasShared: true });
      audioShared = false;
      for (const t of local?.getTracks() ?? []) t.stop();
      try { channel?.close(); } catch { /* already closed */ }
      channel = null;
      try { pc?.close(); } catch { /* already closed */ }
      if (local) endStream(local);
      if (shared) releaseScreen(shared);
      pc = null; local = null; screen = null; screenTrack = null; cameraTrack = null; audioSender = null; videoSender = null;
      counters = undefined; wire = { sent: 0, received: 0 }; pendingIce = []; remoteSet = false; offered = false; needOffer = false;
      if (preview) engine.endPreview();
      if (state.callId) set({ ...IDLE, ...controlsOf(state) });
    },
  };
  return engine;
}
