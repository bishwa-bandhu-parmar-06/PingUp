import { requireOptionalNativeModule } from 'expo';
import { File, Paths } from 'expo-file-system';
import { t } from '@/i18n/core';
import { MAX_ENCRYPTED_MEDIA_BYTES } from './e2ee/media';
import { displaySize, isJpeg, isPng, stripJpegMetadata, stripPngMetadata } from './mediaMeta';
import { AVATAR, centerSquare, fitWithin, HD, keepAsIs, STANDARD } from './imageSize';

type ManipulatorModule = typeof import('expo-image-manipulator');
let manipulator: ManipulatorModule | null | undefined;
/** Loaded only if this build has the native module: an app installed before it was added keeps working (photos are
 *  sent un-resized) instead of crashing at start-up. */
function getManipulator(): ManipulatorModule | null {
  if (manipulator === undefined) {
    try {
      if (!requireOptionalNativeModule('ExpoImageManipulator')) manipulator = null;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      else manipulator = require('expo-image-manipulator') as ManipulatorModule;
    } catch {
      manipulator = null;
    }
  }
  return manipulator;
}

export interface PreparedImage { uri: string; width: number; height: number; mimeType: string }

/** Resize + re-encode a picked photo before it is encrypted and uploaded (fast uploads, small memory footprint).
 *  Falls back to a metadata-free copy of the original if the phone can't process it. */
export async function prepareImage(
  img: { uri: string; width?: number; height?: number; mimeType?: string },
  mode: 'standard' | 'hd' | 'original' | 'avatar' = 'standard',
): Promise<PreparedImage> {
  const original = { uri: img.uri, width: img.width ?? 0, height: img.height ?? 0, mimeType: img.mimeType ?? 'image/jpeg' };
  if (keepAsIs(img.mimeType)) return original;
  if (mode === 'original') return (await prepareOriginal(img)) ?? prepareImage(img, 'hd');
  const lib = getManipulator();
  if (!lib) return fallbackImage(img);
  const { ImageManipulator, SaveFormat } = lib;
  const rule = mode === 'hd' ? HD : mode === 'avatar' ? AVATAR : STANDARD;
  try {
    const ctx = ImageManipulator.manipulate(img.uri);
    let w = img.width ?? 0;
    let h = img.height ?? 0;
    // profile / group photo: the centred square (the picker's own crop already made it square)
    if (mode === 'avatar' && w && h && w !== h) {
      const sq = centerSquare(w, h);
      ctx.crop(sq);
      w = h = sq.width;
    }
    const target = fitWithin(w, h, rule.maxSide);
    // unknown size: let the long side be bounded by width (pickers almost always report sizes)
    if (target.resized) ctx.resize({ width: target.width, height: target.height });
    else if (!img.width || !img.height) ctx.resize({ width: rule.maxSide });
    const ref = await ctx.renderAsync();
    const out = await ref.saveAsync({ compress: rule.quality, format: SaveFormat.JPEG });
    return { uri: out.uri, width: out.width, height: out.height, mimeType: 'image/jpeg' };
  } catch {
    return fallbackImage(img);
  }
}

/** The photo's own bytes with location / camera details cut out (JPEG, PNG) — written to a new cache file. Null
 *  when it isn't a JPEG / PNG this can clean, it's over the encryption cap, or it failed. */
export async function metadataFreeCopy(img: { uri: string; width?: number; height?: number; mimeType?: string }): Promise<PreparedImage | null> {
  try {
    const bytes = await new File(img.uri).bytes();
    const png = isPng(bytes);
    const clean = isJpeg(bytes) ? stripJpegMetadata(bytes) : png ? stripPngMetadata(bytes) : null;
    if (!clean || clean.length > MAX_ENCRYPTED_MEDIA_BYTES) return null;
    const f = new File(Paths.cache, `clean-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.${png ? 'png' : 'jpg'}`);
    f.create();
    await f.write(clean);
    const size = displaySize(clean);
    return { uri: f.uri, width: size?.width ?? img.width ?? 0, height: size?.height ?? img.height ?? 0, mimeType: png ? 'image/png' : 'image/jpeg' };
  } catch {
    return null;
  }
}

/** When resizing isn't possible (an old build, a failure, too slow): never the raw file — its location would leave
 *  the phone. Throws a message to show when no clean copy can be made. */
export async function fallbackImage(img: { uri: string; width?: number; height?: number; mimeType?: string }): Promise<PreparedImage> {
  if (keepAsIs(img.mimeType)) return { uri: img.uri, width: img.width ?? 0, height: img.height ?? 0, mimeType: img.mimeType ?? 'image/gif' };
  const clean = await metadataFreeCopy(img);
  if (clean) return clean;
  // can't cut the details out: a fresh JPEG carries none of them; otherwise refuse
  const lib = getManipulator();
  if (lib) {
    try {
      const ref = await lib.ImageManipulator.manipulate(img.uri).renderAsync();
      const out = await ref.saveAsync({ compress: 0.92, format: lib.SaveFormat.JPEG });
      return { uri: out.uri, width: out.width, height: out.height, mimeType: 'image/jpeg' };
    } catch { /* refused below */ }
  }
  throw new Error(t('msgExtras.photoCleanFailed'));
}

/** "Original quality": full resolution, no recompression where possible — the file's own bytes with location /
 *  camera details cut out (JPEG, PNG; a turned JPEG keeps only its orientation). */
async function prepareOriginal(img: { uri: string; width?: number; height?: number; mimeType?: string }): Promise<PreparedImage | null> {
  const clean = await metadataFreeCopy(img);
  if (clean) return clean;
  const lib = getManipulator();
  if (!lib) return null;
  try {
    const ref = await lib.ImageManipulator.manipulate(img.uri).renderAsync();
    const out = await ref.saveAsync({ compress: 1, format: lib.SaveFormat.JPEG });
    if ((new File(out.uri).size ?? 0) > MAX_ENCRYPTED_MEDIA_BYTES) return null;
    return { uri: out.uri, width: out.width, height: out.height, mimeType: 'image/jpeg' };
  } catch {
    return null;
  }
}

/** A copy of the photo turned clockwise by `deg` (for saving / sharing what the viewer shows). Null when this build
 *  can't edit photos (older app without the native module) or it failed. */
export async function rotatedCopy(uri: string, deg: number): Promise<string | null> {
  const lib = getManipulator();
  if (!lib || !deg) return deg ? null : uri;
  try {
    const ref = await lib.ImageManipulator.manipulate(uri).rotate(deg).renderAsync();
    const out = await ref.saveAsync({ compress: 0.92, format: lib.SaveFormat.JPEG });
    return out.uri;
  } catch {
    return null;
  }
}

/** Whether this build can edit photos (crop / rotate / blur brush). */
export const canEditPhotos = () => !!getManipulator();

/** Photo editor: turn clockwise by `rotate` and/or cut to `crop` (in the photo's pixels, applied after turning).
 *  Returns the new file and its size, or null when this build can't edit photos. */
export async function cropRotate(uri: string, ops: { rotate?: number; crop?: { originX: number; originY: number; width: number; height: number } }): Promise<PreparedImage | null> {
  const lib = getManipulator();
  if (!lib) return null;
  try {
    const ctx = lib.ImageManipulator.manipulate(uri);
    if (ops.rotate) ctx.rotate(ops.rotate);
    if (ops.crop) ctx.crop(ops.crop);
    const ref = await ctx.renderAsync();
    const out = await ref.saveAsync({ compress: 0.95, format: lib.SaveFormat.JPEG });
    return { uri: out.uri, width: out.width, height: out.height, mimeType: 'image/jpeg' };
  } catch {
    return null;
  }
}

/** A tiny copy of the photo; stretched back over it, it is the blur brush's mosaic. */
export async function pixelatedCopy(uri: string, cells = 28): Promise<string | null> {
  const lib = getManipulator();
  if (!lib) return null;
  try {
    const ref = await lib.ImageManipulator.manipulate(uri).resize({ width: cells }).renderAsync();
    return (await ref.saveAsync({ compress: 0.9, format: lib.SaveFormat.PNG })).uri;
  } catch {
    return null;
  }
}
