/** Which sync layer background work uses: the open app's (when its JS is alive), or one made for a headless run.
 *  Only one may hold the keys at a time, so the app takes over (and stops) the headless one when it starts. */
import type { LiveSync } from '@/store/live';
import type { Action, AppState } from '@/store/reducer';

export interface MessageRuntime {
  live: Pick<LiveSync, 'syncInBackground' | 'send' | 'markRead' | 'wake' | 'halt'>;
  dispatch: (a: Action) => void;
  getState: () => AppState;
  /** resolves once what it changed is in the message database */
  flush: () => Promise<unknown>;
  /** the open app's own layer (not made for a headless run) */
  app: boolean;
  /** a headless layer: my read-receipt setting is known (from this phone's saved profile) */
  receiptsKnown?: () => boolean;
}
type Background = MessageRuntime & { stop: () => void };

let app: MessageRuntime | null = null;
let background: Background | null = null;

export const bgRuntime = {
  /** the app made its sync layer: the headless one stops first; returns detach, which also halts the app's layer
   *  (its retry timer must not decrypt next to a later headless layer) */
  attachApp(r: MessageRuntime): () => void {
    bgRuntime.releaseBackground();
    app = r;
    return () => {
      if (app === r) app = null;
      try { r.live.halt(); } catch { /* already stopped */ }
    };
  },
  current: (): MessageRuntime | null => app ?? background,
  setBackground(r: Background) {
    if (app) return r.stop();
    background = r;
  },
  releaseBackground() {
    const b = background;
    background = null;
    try { b?.stop(); } catch { /* already stopped */ }
  },
};
