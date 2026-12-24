/** Opt-in crash reports: what may leave the phone (pure, unit tested). Only the error's name, code locations and
 *  versions; never the error message, chats, contacts, names or tokens. */
export type CrashKind = 'js_fatal' | 'js_error' | 'native_crash' | 'native' | 'anr';
export interface CrashReport { kind: CrashKind; errorName: string; frames: string[]; appVersion: string; osVersion: string; deviceModel: string; at: number }
export interface DeviceInfo { appVersion: string; osVersion: string; deviceModel: string }

export const MAX_QUEUED = 5;
/** opt-in switch and queue: per person, so a session end clears both */
export const CRASH_SECURE_KEYS = { on: 'pingup.crashAutoSend.v1', queue: 'pingup.crashQueue.v1' } as const;
const MAX_FRAMES = 20;

/** A JS / native code location ("fn@index.android.bundle:1:2"), not an email. */
const CODE_FILE = /\.(?:bundle|jsbundle|hbc|m?js|cjs|jsx?|tsx?|kt|java)$/i;
const notFrame = (m: string, ...rest: unknown[]) => {
  const at = rest[rest.length - 2] as number;
  const src = rest[rest.length - 1] as string;
  return CODE_FILE.test(m) && /^:\d/.test(src.slice(at + m.length)) ? m : '[email]';
};

/** Keep identical in effect with scrubServerSide in backend crashReport.service.ts. */
const SCRUB: [RegExp, string | ((m: string, ...rest: unknown[]) => string)][] = [
  [/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}\b/g, '[jwt]'],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [token]'],
  // an email (also "a@b.com:443"), but not a code location
  [/[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)+/g, notFrame],
  [/(https?:\/\/[^\s?#]+)[?#]\S*/g, '$1'],
  // usernames in links (/u/name, by-username/name)
  [/(\/u\/|by-username\/)[^/\s?#:]+/gi, '$1[user]'],
  // IP addresses (LAN too), with their port
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[ip]'],
  [/(^|[^\w:.])\[?(?:(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?)\]?(?::\d{1,5})?(?![\w:])/gi, '$1[ip]'],
  // home folders carry a person's account name (only at a path's start, never inside /api/.../users/)
  [/(^|[^\w./-]|file:\/\/)(\/(?:Users|home)\/)[^/\\\s:]+/g, '$1$2[user]'],
  [/([A-Za-z]:[\\/][Uu]sers[\\/])[^/\\\s:]+/g, '$1[user]'],
  [/(\/data\/(?:user|data)\/\d+\/)[^/\s]+/g, '$1[app]'],
  // file names in paths (photo / document names), keeping the extension; code locations ("x.js:10") stay
  [/(^|[^/\\])([/\\])[^/\\\s:()[\]@]+?\.([A-Za-z0-9]{1,8})(?![\w.-]|:\d)/g, '$1$2[file].$3'],
  [/\b[A-Fa-f0-9]{32,}\b/g, '[hex]'],
  [/[A-Za-z0-9+/]*[+/][A-Za-z0-9+/]*={0,2}/g, (m) => (m.length >= 32 ? '[b64]' : m)],
  [/\b[\w-]{40,}\b/g, '[secret]'],
  [/[A-Za-z0-9+/]{32,}={0,2}/g, '[b64]'],
  [/\+?\d[\d\s-]{8,}\d/g, '[phone]'],
  [/(password|passwd|pwd|otp|token|secret|key)\s*[:=]\s*\S+/gi, '$1=[redacted]'],
];

/** Masks only (no character filter, no length cap): the server runs the same rules. */
export function maskCrashText(s: string): string {
  let out = s;
  for (const [re, to] of SCRUB) out = out.replace(re, to as string);
  return out;
}

/** Masks anything that looks personal; then only characters the server accepts remain. */
export function scrubCrashText(s: string, max = 200): string {
  let out = maskCrashText(s);
  out = out.replace(/\s+/g, ' ').replace(/[^\w .,:;()<>$@#/+=\-[\]]/g, '_').trim();
  return out.slice(0, max);
}

/** An error's type ("TypeError", "java.lang.IllegalStateException"): a short identifier or nothing. */
export function safeErrorName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : '';
  return /^[A-Za-z_$][\w$.]{0,150}$/.test(n) ? n : 'Error';
}

export function buildCrashReport(kind: CrashKind, input: { errorName: unknown; frames: unknown[]; at: number }, device: DeviceInfo): CrashReport {
  const frames = input.frames
    .map((f) => (typeof f === 'string' ? scrubCrashText(f) : ''))
    .filter(Boolean)
    .slice(0, MAX_FRAMES);
  return {
    kind,
    errorName: scrubCrashText(safeErrorName(input.errorName)) || 'Error',
    frames,
    appVersion: scrubCrashText(device.appVersion, 40) || 'unknown',
    osVersion: scrubCrashText(device.osVersion, 40) || 'unknown',
    deviceModel: scrubCrashText(device.deviceModel, 80) || 'unknown',
    at: Math.max(1, Math.round(input.at)),
  };
}

/** What CrashLog.kt reported → a report kind; null for stops the phone caused (low memory, killed…). */
export function nativeKind(reason: unknown): CrashKind | null {
  if (reason === 'crash') return 'native_crash';
  if (reason === 'native_crash' || reason === 'start_failed') return 'native';
  if (reason === 'not_responding') return 'anr';
  return null;
}

/** Newest kept; the same crash twice in a row is sent once. */
export function enqueue(queue: CrashReport[], r: CrashReport): CrashReport[] {
  const same = (a: CrashReport) => a.kind === r.kind && a.errorName === r.errorName && a.frames.slice(0, 3).join() === r.frames.slice(0, 3).join();
  return [...queue.filter((q) => !same(q)), r].slice(-MAX_QUEUED);
}

export function parseQueue(raw: string | null | undefined): CrashReport[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object' && typeof (x as CrashReport).errorName === 'string' && Array.isArray((x as CrashReport).frames)) as CrashReport[]).slice(-MAX_QUEUED) : [];
  } catch {
    return [];
  }
}
