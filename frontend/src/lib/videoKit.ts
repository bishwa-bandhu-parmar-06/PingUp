/**
 * Camera, video playback and video trimming come from native packages (expo-camera, expo-video,
 * react-native-video-trim). They are loaded only when this build has them, so an app installed before
 * they were added keeps working (the video features say "update the app" instead of crashing).
 */
import { NativeModules, TurboModuleRegistry } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { File } from 'expo-file-system';
import { isTrimmed, standardVideoSize, type Trim } from './videoMath';

type CameraKit = typeof import('expo-camera');
type VideoKit = typeof import('expo-video');
type Trimmer = typeof import('react-native-video-trim');

let camera: CameraKit | null | undefined;
let video: VideoKit | null | undefined;
let trimmer: Trimmer | null | undefined;

function load<T>(present: () => unknown, mod: () => T): T | null {
  try {
    return present() ? mod() : null;
  } catch {
    return null;
  }
}

export function getCameraKit(): CameraKit | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (camera === undefined) camera = load(() => requireOptionalNativeModule('ExpoCamera'), () => require('expo-camera') as CameraKit);
  return camera;
}
export function getVideoKit(): VideoKit | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (video === undefined) video = load(() => requireOptionalNativeModule('ExpoVideo'), () => require('expo-video') as VideoKit);
  return video;
}
export function getTrimmer(): Trimmer | null {
  if (trimmer === undefined) {
    trimmer = load(
      () => TurboModuleRegistry.get('VideoTrim') ?? (NativeModules as Record<string, unknown>).VideoTrim,
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      () => require('react-native-video-trim') as Trimmer,
    );
  }
  return trimmer;
}

/** The in-app camera and video sending need all three. */
export const canUseVideo = () => !!getCameraKit() && !!getVideoKit() && !!getTrimmer();

const asFileUri = (p: string) => (p.startsWith('file:') || p.startsWith('content:') ? p : `file://${p}`);

export function fileBytes(uri: string): number {
  try {
    return new File(uri).size ?? 0;
  } catch {
    return 0;
  }
}

/** A frame of the video as a small JPEG file (timeline strip, bubble preview). */
export async function frameAt(uri: string, sec: number, maxWidth = 160): Promise<string | null> {
  const t = getTrimmer();
  if (!t) return null;
  try {
    const r = await t.getFrameAt(uri, { time: Math.max(0, Math.round(sec * 1000)), format: 'jpeg', quality: 60, maxWidth });
    return r?.outputPath ? asFileUri(r.outputPath) : null;
  } catch {
    return null;
  }
}

/**
 * The tiny preview that travels inside the encrypted message (so the receiver sees the video's first
 * frame before downloading it). Kept under ~14 KB; null if it can't be made.
 */
export async function inlineThumb(uri: string): Promise<{ dataUri: string; fileUri: string } | null> {
  const f = await frameAt(uri, 0.1, 96);
  if (!f) return null;
  try {
    const b64 = await new File(f).base64();
    if (!b64 || b64.length > 14_000) return null;
    return { dataUri: `data:image/jpeg;base64,${b64}`, fileUri: f };
  } catch {
    return null;
  }
}

/**
 * The file that is actually sent: cut to `trim`, without sound when muted, re-encoded to ~2 Mbps and
 * ≤1280 px unless HD. Returns null when this build can't edit videos.
 */
export async function prepareVideo(uri: string, o: { trim: Trim; total: number; mute: boolean; hd: boolean; width?: number; height?: number }): Promise<string | null> {
  const t = getTrimmer();
  if (!t) return null;
  let src = uri;
  const cut = isTrimmed(o.trim, o.total);
  if (cut || (o.hd && o.mute)) {
    const r = await t.trim(src, { startTime: Math.round(o.trim.start * 1000), endTime: Math.round(o.trim.end * 1000), removeAudio: o.mute, outputExt: 'mp4' });
    if (!r?.success || !r.outputPath) throw new Error('trim_failed');
    src = asFileUri(r.outputPath);
  }
  if (!o.hd) {
    const size = standardVideoSize(o.width, o.height);
    const r = await t.compress(src, { quality: 'medium', bitrate: -1, frameRate: -1, outputExt: 'mp4', removeAudio: o.mute && !cut, ...size });
    if (!r?.outputPath) throw new Error('compress_failed');
    src = asFileUri(r.outputPath);
  }
  return src;
}
