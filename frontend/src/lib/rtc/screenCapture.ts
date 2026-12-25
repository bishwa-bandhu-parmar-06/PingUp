import * as RN from 'react-native';
import type { MediaStream as RTCMediaStream, MediaStreamTrack as RTCTrack } from 'react-native-webrtc';
import { endStream } from './endMedia';

/** modules/pingup-pip (PingUpScreen): the phone's own sound in the call, and a still screen that keeps showing */
export interface ScreenNative {
  audioSupported(): boolean;
  start(trackId: string, audio: boolean): Promise<boolean>;
  update(mix: boolean, micMuted: boolean): void;
  stop(): void;
}
let native: ScreenNative | null = null;
export const setScreenNative = (m: ScreenNative | null) => { native = m; };
const safe = <T>(fn: (m: ScreenNative) => T, fallback: T): T => {
  if (!native) return fallback;
  try { return fn(native); } catch { return fallback; }
};
/** "Screen and audio" can be offered: Android 10+ and a build with the module */
export const screenAudioSupported = () => safe((m) => m.audioSupported(), false);

/** The longest side sent: sharp enough to read, small enough for every phone's video encoder. */
export function screenScale(widthPx: number, heightPx: number, maxSide: number): number {
  const long = Math.max(widthPx, heightPx);
  return long > maxSide ? maxSide / long : 1;
}
function scaleFor(maxSide: number) {
  try {
    const s = RN.Dimensions.get('screen');
    return screenScale(s.width * s.scale, s.height * s.scale, maxSide);
  } catch { return 1; }
}

type Capture = { stream: RTCMediaStream; track: RTCTrack; audio: boolean };
type Devices = { getDisplayMedia(c: { android?: { createConfigForDefaultDisplay?: boolean; resolutionScale?: number } }): Promise<RTCMediaStream> };

/** Asks Android for the screen. The whole screen: with "a single app" the others see nothing once you leave it. */
export async function captureScreen(devices: Devices, opts: { audio: boolean; maxSide: number }): Promise<Capture> {
  const stream = await devices.getDisplayMedia({ android: { createConfigForDefaultDisplay: true, resolutionScale: scaleFor(opts.maxSide) } });
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error('no_track');
  const audio = !!native && !!(await safe((m) => m.start(track.id, opts.audio), Promise.resolve(false)).catch(() => false));
  return { stream, track, audio: opts.audio && audio };
}
/** Ends the capture and takes away Android's "Screen sharing" notification (only release() does that). */
export function releaseScreen(stream: RTCMediaStream) {
  safe((m) => m.stop(), undefined);
  endStream(stream);
}

/** turning a track off takes a moment on the media thread: the microphone is let back in only after that */
const UNMUTE_AFTER_MS = 300;
let mutedNow = false;
let lift: ReturnType<typeof setTimeout> | undefined;
function micGate(mix: boolean, micMuted: boolean) {
  clearTimeout(lift);
  if (mutedNow && !micMuted) {
    safe((m) => m.update(mix, true), undefined);
    lift = setTimeout(() => { mutedNow = false; safe((m) => m.update(mix, false), undefined); }, UNMUTE_AFTER_MS);
    (lift as unknown as { unref?: () => void }).unref?.();
    return;
  }
  mutedNow = micMuted;
  safe((m) => m.update(mix, micMuted), undefined);
}
/** My sound in the call. While the phone's audio is shared it travels in the microphone track, so mute silences
 *  only the microphone inside it; without sharing, mute turns the track off. */
export function applyMic(tracks: { enabled: boolean }[], s: { paused: boolean; muted: boolean; shared: boolean; wasShared: boolean }) {
  const on = !s.paused && (s.shared || !s.muted);
  if (s.shared && on) micGate(true, s.muted);
  for (const t of tracks) t.enabled = on;
  if ((s.shared || s.wasShared) && !(s.shared && on)) micGate(false, false);
}
