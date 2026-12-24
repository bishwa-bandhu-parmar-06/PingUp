import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { CRASH_SECURE_KEYS, buildCrashReport, enqueue, nativeKind, parseQueue, type CrashKind, type CrashReport } from './crashReportsCore';
import type { CrashEntry } from './crashReport';
import { errorFrames } from './logger';

/** Settings › Help › Send crash reports automatically (off unless the person turns it on, this phone only). */
const ON_KEY = CRASH_SECURE_KEYS.on;
const QUEUE_KEY = CRASH_SECURE_KEYS.queue;
const subs = new Set<() => void>();

const read = (k: string) => { try { return SecureStore.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null) => {
  try { if (v === null) void SecureStore.deleteItemAsync(k); else SecureStore.setItem(k, v); } catch { /* next crash tries again */ }
};
let enabled = read(ON_KEY) === '1';

const constants = (Platform.constants ?? {}) as { Release?: string; Model?: string; Manufacturer?: string };
const device = () => ({
  appVersion: Constants.expoConfig?.version ?? 'unknown',
  osVersion: `Android ${constants.Release ?? String(Platform.Version)}`,
  deviceModel: [constants.Manufacturer, constants.Model].filter(Boolean).join(' ') || 'unknown',
});

function add(kind: CrashKind, errorName: unknown, frames: unknown[], at = Date.now()) {
  // off: nothing is kept, so turning it on later never sends older crashes
  if (!enabled) return;
  write(QUEUE_KEY, JSON.stringify(enqueue(parseQueue(read(QUEUE_KEY)), buildCrashReport(kind, { errorName, frames, at }, device()))));
}

/** A JavaScript error that closed the app or a screen (written before the app may close). */
export function noteJsCrash(err: unknown, fatal: boolean) {
  const e = err instanceof Error ? err : null;
  add(fatal ? 'js_fatal' : 'js_error', e?.name, e ? errorFrames(e, 20) : []);
}

/** Why the app stopped last time (CrashLog.kt), as crashEntries() turned it into log lines. */
export function noteNativeCrashes(entries: CrashEntry[]) {
  for (const c of entries) {
    const kind = nativeKind(c.data.reason);
    if (!kind) continue;
    const text = (v: unknown) => (typeof v === 'string' ? v : (v as { text?: unknown } | null)?.text);
    const frames = Array.isArray(c.data.at) ? c.data.at.map(text) : [];
    add(kind, text(c.data.error), frames, Date.now() - (typeof c.data.agoSec === 'number' ? c.data.agoSec * 1000 : 0));
  }
}

let sending = false;
/** Sends what's waiting (signed in only); kept for the next try if it fails. */
export async function flushCrashReports(post: (reports: CrashReport[]) => Promise<unknown>) {
  if (sending) return;
  const queue = parseQueue(read(QUEUE_KEY));
  if (!enabled) { if (queue.length) write(QUEUE_KEY, null); return; }
  if (!queue.length) return;
  sending = true;
  try {
    await post(queue);
    // anything added while sending stays
    const left = parseQueue(read(QUEUE_KEY)).filter((r) => !queue.some((q) => q.at === r.at && q.errorName === r.errorName));
    write(QUEUE_KEY, left.length ? JSON.stringify(left) : null);
  } catch {
    /* offline or signed out: next start */
  } finally {
    sending = false;
  }
}

export const crashAutoSend = {
  get: () => enabled,
  set(on: boolean) {
    enabled = on;
    write(ON_KEY, on ? '1' : null);
    if (!on) write(QUEUE_KEY, null);
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) { subs.add(f); return () => void subs.delete(f); },
};
