import { useSyncExternalStore } from 'react';
import { requireOptionalNativeModule } from 'expo';

/** Picture-in-picture for video calls (modules/pingup-pip). Absent in Expo Go / tests / older builds: every call is a
 *  harmless no-op and `active` stays false. */
interface NativePip {
  isSupported(): boolean;
  isActive(): boolean;
  setEnabled(on: boolean, width: number, height: number, muted: boolean): Promise<void>;
  enter(): Promise<boolean>;
  addListener(event: 'onPipChange', fn: (e: { active: boolean }) => void): { remove(): void };
  addListener(event: 'onPipAction', fn: (e: { action: string }) => void): { remove(): void };
}

const mod = requireOptionalNativeModule<NativePip>('PingUpPip');

function run<T>(fn: (m: NativePip) => T, fallback: T): T {
  if (!mod) return fallback;
  try {
    return fn(mod);
  } catch {
    return fallback;
  }
}

let active = false;
const listeners = new Set<() => void>();
const set = (on: boolean) => {
  if (on === active) return;
  active = on;
  for (const l of listeners) l();
};
run((m) => m.addListener('onPipChange', (e) => set(!!e.active)), null);

export type PipAction = 'mute' | 'unmute' | 'hangup';

export const pip = {
  supported: () => run((m) => m.isSupported(), false),
  /** a video call is showing (or not): Home / Recents shrinks it into the PiP window */
  setEnabled: (on: boolean, opts: { width?: number; height?: number; muted?: boolean } = {}) =>
    run((m) => void m.setEnabled(on, opts.width ?? 9, opts.height ?? 16, !!opts.muted).catch(() => {}), undefined),
  /** off at once (Android's screen-share question opens over the call); CallFeaturesHost turns it back on */
  pause: () => run((m) => m.setEnabled(false, 9, 16, false).catch(() => {}), Promise.resolve()),
  /** the window's Mute / End call buttons */
  onAction: (fn: (a: PipAction) => void) => run((m) => m.addListener('onPipAction', (e) => {
    if (e.action === 'mute' || e.action === 'unmute' || e.action === 'hangup') fn(e.action);
  }), { remove() {} }),
  isActive: () => active,
  subscribe(l: () => void) { listeners.add(l); return () => void listeners.delete(l); },
};

/** true while the app is shown in the PiP window (draw the remote video only) */
export function usePip(): boolean {
  return useSyncExternalStore(pip.subscribe, pip.isActive, pip.isActive);
}

export { pipWanted } from './pipCore';
