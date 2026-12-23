/** Camera, video playback and video trimming come from native packages (expo-camera, expo-video,
 *  react-native-video-trim). */
import { NativeModules, TurboModuleRegistry } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { File, Paths } from 'expo-file-system';
import { MAX_ENCRYPTED_MEDIA_BYTES } from './e2ee/media';
import { scrubMp4Location } from './mediaMeta';
import { fitsHd, HD_VIDEO_BPS, isTrimmed, sourceBitrate, standardVideoSize, type Trim, type VideoQuality } from './videoMath';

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

/** The tiny preview that travels inside the encrypted message (so the receiver sees the video's first frame before
 *  downloading it). Kept under ~14 KB; null if it can't be made. */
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

/** The file that is actually sent: trimmed, muted if asked, then re-encoded for standard or HD, or kept as recorded
 *  for original. */
export async function prepareVideo(uri: string, o: { trim: Trim; total: number; mute: boolean; hd: boolean; quality?: VideoQuality; width?: number; height?: number }): Promise<string | null> {
  const t = getTrimmer();
  if (!t) return null;
  const q: VideoQuality = o.quality ?? (o.hd ? 'original' : 'standard');
  let src = uri;
  const cut = isTrimmed(o.trim, o.total);
  const reencode = q === 'standard' || (q === 'hd' && !fitsHd(o.width, o.height, sourceBitrate(fileBytes(uri), o.total)));
  if (cut || (!reencode && o.mute)) {
    const r = await t.trim(src, { startTime: Math.round(o.trim.start * 1000), endTime: Math.round(o.trim.end * 1000), removeAudio: o.mute, outputExt: 'mp4' });
    if (!r?.success || !r.outputPath) throw new Error('trim_failed');
    src = asFileUri(r.outputPath);
  }
  if (reencode) {
    const hd = q === 'hd';
    const size = standardVideoSize(o.width, o.height, hd ? 1920 : 1280);
    const r = await t.compress(src, { quality: hd ? 'high' : 'medium', bitrate: hd ? HD_VIDEO_BPS : -1, frameRate: -1, outputExt: 'mp4', removeAudio: o.mute && !cut, ...size });
    if (!r?.outputPath) throw new Error('compress_failed');
    src = asFileUri(r.outputPath);
  }
  return withoutLocation(src);
}

/** The phone's camera stores where a video was recorded (MP4 '©xyz'): that box is cleared before the video leaves
 *  the phone. The picked file itself is never changed — a cleaned copy is written instead. */
async function withoutLocation(uri: string): Promise<string> {
  try {
    const f = new File(uri);
    if (!f.exists || (f.size ?? 0) > MAX_ENCRYPTED_MEDIA_BYTES) return uri; // too big to send anyway
    const bytes = await f.bytes();
    if (!scrubMp4Location(bytes)) return uri;
    const out = new File(Paths.cache, `vid-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.mp4`);
    out.create();
    await out.write(bytes);
    return out.uri;
  } catch {
    return uri;
  }
}
