import type React from 'react';
import { NativeModules, TurboModuleRegistry } from 'react-native';
import type { View } from 'react-native';

type ViewHandle = React.ComponentRef<typeof View>;

type ViewShot = typeof import('react-native-view-shot');
let viewShot: ViewShot | null | undefined;
/**
 * react-native-view-shot, loaded only when this build has its native part (an app installed before it
 * was added keeps working: edits that need flattening say so instead of crashing).
 */
function getViewShot(): ViewShot | null {
  if (viewShot === undefined) {
    try {
      const native = TurboModuleRegistry.get('RNViewShot') ?? (NativeModules as Record<string, unknown>).RNViewShot;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      viewShot = native ? (require('react-native-view-shot') as ViewShot) : null;
    } catch {
      viewShot = null;
    }
  }
  return viewShot;
}

export const canFlatten = () => !!getViewShot();

/**
 * Render a mounted view (photo + drawings + stickers + text) into a JPEG file of `size` pixels — or a
 * PNG that keeps transparency (the sticker layer laid over a video status).
 */
export async function flattenView(view: ViewHandle | null, size: { width: number; height: number }, format: 'jpg' | 'png' = 'jpg'): Promise<string | null> {
  const lib = getViewShot();
  if (!lib || !view) return null;
  try {
    return await lib.captureRef(view, { format, quality: format === 'jpg' ? 0.92 : 1, result: 'tmpfile', width: size.width, height: size.height });
  } catch {
    return null;
  }
}
