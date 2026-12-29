/** react-native-webrtc, loaded once. Its debug lines are off: a mesh call logs several a second per person. */
import type * as WebRTC from 'react-native-webrtc';

let mod: typeof WebRTC | null = null;
export function loadWebRTC(): typeof WebRTC {
  if (mod) return mod;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  mod = require('react-native-webrtc') as typeof WebRTC;
  try {
    // the library turns on all its logs when loaded: keep warnings and errors only
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('react-native-webrtc/src/Logger') as { default: { enable(ns: string): void } }).default.enable('rn-webrtc:*:WARN,rn-webrtc:*:ERROR');
  } catch { /* logs stay on */ }
  return mod;
}
