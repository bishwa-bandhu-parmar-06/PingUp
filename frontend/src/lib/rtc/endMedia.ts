import type { MediaStream as RTCMediaStream, MediaStreamTrack as RTCTrack } from 'react-native-webrtc';

/** stop() only turns a track off: its camera / microphone source stays in memory until release(). Call it once no
 *  connection sends the track any more. */
export function endTrack(track: RTCTrack) {
  track.stop();
  (track as unknown as { release?: () => void }).release?.();
}
/** `tracks: false`: its tracks moved to another stream and stay on. */
export function endStream(stream: RTCMediaStream, opts: { tracks?: boolean } = {}) {
  const all = opts.tracks === false ? [] : [...stream.getTracks()];
  for (const t of all) t.stop();
  const s = stream as unknown as { release?: (tracks?: boolean) => void };
  if (s.release) s.release(opts.tracks !== false);
  else all.forEach(endTrack);
}
