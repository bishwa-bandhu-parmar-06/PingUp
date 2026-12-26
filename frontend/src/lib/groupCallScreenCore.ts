/** Group call screen decisions (tiles, controls, background camera). Pure: no React Native imports. */

export interface GridCell { width: '50%' | '100%'; height: '50%' | '100%' }

/** Tile sizes for 1-4 people in one flat, wrapping grid, so a tile never moves to another parent (no video re-mount). */
export function gridCells(count: number): GridCell[] {
  const n = Math.max(0, Math.min(4, count));
  if (n <= 1) return n ? [{ width: '100%', height: '100%' }] : [];
  if (n === 2) return [{ width: '100%', height: '50%' }, { width: '100%', height: '50%' }];
  const half: GridCell = { width: '50%', height: '50%' };
  // 3: two on top, the third across the bottom
  return n === 3 ? [half, half, { width: '100%', height: '50%' }] : [half, half, half, half];
}

/** What a tile says under the photo: still ringing, or joined but their sound / video hasn't arrived yet. */
export function tileStatus(p: { self: boolean; ringing: boolean; joined: boolean; hasStream: boolean; sendsNothing: boolean; link?: string }): 'ringing' | 'connecting' | 'reconnecting' | null {
  if (p.self) return null;
  if (p.ringing && !p.joined) return 'ringing';
  // their connection dropped: the mesh is repairing it
  if (p.joined && (p.link === 'disconnected' || p.link === 'failed')) return 'reconnecting';
  // nothing to wait for from someone with neither microphone nor camera
  return p.joined && !p.hasStream && !p.sendsNothing ? 'connecting' : null;
}

export type GroupControl = 'switchCamera' | 'speaker' | 'camera' | 'mic' | 'react' | 'end';
/** Bottom bar: the speaker stays in video calls too (earpiece / loudspeaker), the camera rests while sharing. */
export function groupControls(p: { video: boolean; sharing: boolean }): { keys: GroupControl[]; size: number } {
  const keys: GroupControl[] = [];
  if (p.video && !p.sharing) keys.push('switchCamera');
  keys.push('speaker');
  if (!p.sharing) keys.push('camera');
  keys.push('mic', 'react', 'end');
  // six buttons still fit a 360 dp phone
  return { keys, size: keys.length > 5 ? 48 : 56 };
}

/** The app left the screen (lock, Home without PiP): my camera pauses, so nobody watches a frozen or pocket picture. */
export function pauseCameraNow(p: { background: boolean; pip: boolean; video: boolean; sharing: boolean; held: boolean }): boolean {
  return p.background && !p.pip && p.video && !p.sharing && !p.held;
}

/** Back in front: the camera comes back only if this pause turned it off and nobody changed it since. */
export function resumeCameraNow(p: { pausedByUs: boolean; foreground: boolean; video: boolean; inRoom: boolean }): boolean {
  return p.pausedByUs && p.foreground && p.inRoom && !p.video;
}

/** Runs `fn` once: a double tap (or a tap plus the auto-close) never pops two screens. */
export function once(fn: () => void): { run: () => void; readonly done: boolean } {
  let done = false;
  return {
    run: () => { if (done) return; done = true; fn(); },
    get done() { return done; },
  };
}
