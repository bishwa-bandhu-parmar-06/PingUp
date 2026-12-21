import type { MediaStream as RTCMediaStream, MediaStreamTrack as RTCTrack, RTCPeerConnection as PC, RTCRtpSender } from 'react-native-webrtc';
import { rtcAvailable } from '@/lib/features';
import type { Logger } from '@/lib/logger';
import { callDataSaver, recordUsage } from '@/lib/dataSettingsCore';
import { audioBitrate, classify, QualityTracker, readStats, transportBytes, videoProfile, type Counters, type Quality, type StatEntry } from './quality';
import { preferOpus } from './sdp';

type Signal = 'call:offer' | 'call:answer' | 'call:ice-candidate';
type SignalData = { callId: string; from?: string; sdp?: unknown; candidate?: unknown };
export interface SignalPort {
  sendSignal: (event: Signal, data: { callId: string; sdp?: unknown; candidate?: unknown }) => Promise<unknown>;
  onSignal: (cb: (event: Signal, data: SignalData) => void) => () => void;
}
export interface IceServerConfig { urls: string | string[]; username?: string; credential?: string }

export interface EngineState {
  callId: string | null;
  localUrl: string | null;
  remoteUrl: string | null;
  quality: Quality;
  sharing: boolean;
  error: string | null;
}

const IDLE: EngineState = { callId: null, localUrl: null, remoteUrl: null, quality: 'good', sharing: false, error: null };

type RTCModule = typeof import('react-native-webrtc');
let mod: RTCModule | null = null;
/** react-native-webrtc is only required in a development build — Expo Go never touches it */
function rtc(): RTCModule | null {
  if (!rtcAvailable) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  mod ??= require('react-native-webrtc') as RTCModule;
  return mod;
}

/**
 * One 1-to-1 WebRTC call at a time: Opus-first audio with FEC/DTX, adaptive video from live stats,
 * low data (audio-only) mode, and screen share by swapping the camera track for a MediaProjection one.
 * Signalling goes through the app's Socket.io connection (call:offer / call:answer / call:ice-candidate).
 */
export function createCallEngine(deps: { log?: Pick<Logger, 'warn' | 'event'> } = {}) {
  let state: EngineState = IDLE;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<EngineState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };

  let pc: PC | null = null;
  let local: RTCMediaStream | null = null;
  let screen: RTCMediaStream | null = null;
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
  /** signals that arrived before start() (the offer can beat the screen) or before the remote description */
  let pending: { event: Signal; data: SignalData }[] = [];
  let pendingIce: unknown[] = [];
  let remoteSet = false;
  let offered = false;

  const tune = async () => {
    const q = tracker.current;
    if (audioSender) await applyEncoding(audioSender, { maxBitrate: audioBitrate(q, lowData, callDataSaver()), priority: 'high', networkPriority: 'high' });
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
        await pc.setRemoteDescription(new R.RTCSessionDescription(data.sdp as { type: string; sdp: string }));
        remoteSet = true;
        await flushIce();
        const answer = await pc.createAnswer();
        const sdp = preferOpus(answer.sdp ?? '', { maxAverageBitrate: lowData ? 16_000 : 24_000 });
        await pc.setLocalDescription({ type: 'answer', sdp });
        await signal?.sendSignal('call:answer', { callId: data.callId, sdp: { type: 'answer', sdp } });
      } else if (event === 'call:answer' && data.sdp) {
        await pc.setRemoteDescription(new R.RTCSessionDescription(data.sdp as { type: string; sdp: string }));
        remoteSet = true;
        await flushIce();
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

  const pollStats = async () => {
    if (!pc) return;
    try {
      const report = (await pc.getStats()) as Map<string, StatEntry>;
      const { sample, counters: c } = readStats(report.values(), counters);
      counters = c;
      const b = transportBytes(report.values());
      recordUsage('calls', Math.max(0, b.sent - wire.sent), Math.max(0, b.received - wire.received));
      wire = b;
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
        else pending = [...pending.filter((p) => p.data.callId === data.callId), { event, data }].slice(-50);
      }) ?? null;
    },

    async start(opts: { callId: string; media: 'voice' | 'video'; outgoing: boolean; lowData: boolean; iceServers: IceServerConfig[] }) {
      const R = rtc();
      if (!R || !signal) return false;
      if (state.callId === opts.callId) return true;
      engine.stop();
      lowData = opts.lowData;
      tracker = new QualityTracker();
      set({ ...IDLE, callId: opts.callId });
      try {
        local = await R.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } as never,
          video: opts.media === 'video' ? ({ facingMode: 'user', width: 640, height: 480, frameRate: 24 } as never) : false,
        });
        pc = new R.RTCPeerConnection({ iceServers: opts.iceServers, bundlePolicy: 'max-bundle', iceCandidatePoolSize: 2 } as never);
        for (const t of local.getTracks()) {
          const sender = pc.addTrack(t, local);
          if (t.kind === 'audio') audioSender = sender;
          else { videoSender = sender; cameraTrack = t; t.enabled = !lowData; }
        }
        const p = pc as unknown as { addEventListener: (ev: string, cb: (e: { candidate?: unknown; streams?: RTCMediaStream[] }) => void) => void; connectionState?: string };
        p.addEventListener('icecandidate', (e) => {
          if (e.candidate && state.callId) void signal?.sendSignal('call:ice-candidate', { callId: state.callId, candidate: e.candidate });
        });
        p.addEventListener('track', (e) => {
          const s = e.streams?.[0];
          if (s) set({ remoteUrl: s.toURL() });
        });
        p.addEventListener('connectionstatechange', () => {
          if (p.connectionState === 'failed') {
            deps.log?.warn('call_failed', { errorCode: 'ice_failed' });
            set({ quality: 'poor' });
          }
        });
        set({ localUrl: opts.media === 'video' ? local.toURL() : null });
        await tune();
        statsTimer = setInterval(() => void pollStats(), 2000);

        // replay signals that arrived early (the offer, candidates)
        const early = pending.filter((x) => x.data.callId === opts.callId);
        pending = [];
        for (const x of early) await handle(x.event, x.data);

        if (opts.outgoing && !offered) {
          offered = true;
          const offer = await pc.createOffer({} as never);
          const sdp = preferOpus(offer.sdp ?? '', { maxAverageBitrate: lowData ? 16_000 : 24_000 });
          await pc.setLocalDescription({ type: 'offer', sdp });
          await signal.sendSignal('call:offer', { callId: opts.callId, sdp: { type: 'offer', sdp } });
        }
        return true;
      } catch (err) {
        deps.log?.warn('call_failed', { errorCode: 'media_start', err });
        set({ error: 'Couldn’t start the microphone or camera' });
        engine.stop();
        return false;
      }
    },

    setMuted(muted: boolean) { for (const t of local?.getAudioTracks() ?? []) t.enabled = !muted; },
    setCamera(on: boolean) { if (cameraTrack) cameraTrack.enabled = on && !lowData; },
    switchCamera() { (cameraTrack as unknown as { _switchCamera?: () => void } | null)?._switchCamera?.(); },
    async setLowData(on: boolean) {
      lowData = on;
      if (cameraTrack && !screen) cameraTrack.enabled = !on;
      await tune();
    },

    /** Android MediaProjection (the system asks the user first; a foreground service shows while sharing). */
    async startScreenShare(): Promise<boolean> {
      const R = rtc();
      if (!R || !pc || !videoSender) return false;
      try {
        screen = await R.mediaDevices.getDisplayMedia({ video: true } as never);
        const track = screen.getVideoTracks()[0];
        if (!track) throw new Error('no_track');
        (track as unknown as { addEventListener: (e: string, cb: () => void) => void }).addEventListener('ended', () => void engine.stopScreenShare());
        await videoSender.replaceTrack(track);
        set({ sharing: true, localUrl: screen.toURL() });
        await tune();
        return true;
      } catch (err) {
        deps.log?.warn('screen_share_failed', { err });
        screen = null;
        return false;
      }
    },
    async stopScreenShare() {
      if (!screen) return;
      for (const t of screen.getTracks()) t.stop();
      screen = null;
      await videoSender?.replaceTrack(cameraTrack).catch(() => {});
      set({ sharing: false, localUrl: local?.toURL() ?? null });
      await tune();
    },

    stop() {
      if (statsTimer) clearInterval(statsTimer);
      statsTimer = null;
      for (const t of screen?.getTracks() ?? []) t.stop();
      for (const t of local?.getTracks() ?? []) t.stop();
      try { pc?.close(); } catch { /* already closed */ }
      pc = null; local = null; screen = null; cameraTrack = null; audioSender = null; videoSender = null;
      counters = undefined; wire = { sent: 0, received: 0 }; pendingIce = []; remoteSet = false; offered = false;
      if (state.callId) set(IDLE);
    },
  };
  return engine;
}


export type CallEngine = ReturnType<typeof createCallEngine>;
