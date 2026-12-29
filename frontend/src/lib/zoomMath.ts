/** Photo zoom maths (pure — unit tested; also runs on the UI thread). Positions are measured from the screen's centre. */
export const MAX_ZOOM = 5;
export const DOUBLE_TAP_ZOOM = 2.5;

export interface Size { width: number; height: number }

/** the size a photo has on screen at 1×, fitted inside the box */
export function fitted(box: Size, photo: Size | null): Size {
  if (!photo || !(photo.width > 0) || !(photo.height > 0)) return box;
  const k = Math.min(box.width / photo.width, box.height / photo.height);
  return { width: photo.width * k, height: photo.height * k };
}

export function clampZoom(scale: number): number {
  'worklet';
  return Number.isFinite(scale) ? Math.min(MAX_ZOOM, Math.max(1, scale)) : 1;
}

/** how far the photo may move along one side: only until its edge reaches the screen's */
export function clampPan(pos: number, shown: number, box: number, scale: number): number {
  'worklet';
  const max = Math.max(0, (shown * scale - box) / 2);
  return Math.min(max, Math.max(-max, pos));
}

/** the position that keeps the spot under the fingers under them while the scale changes */
export function zoomAround(pos: number, focalStart: number, focalNow: number, scaleStart: number, scale: number): number {
  'worklet';
  return focalNow - ((focalStart - pos) * scale) / scaleStart;
}
