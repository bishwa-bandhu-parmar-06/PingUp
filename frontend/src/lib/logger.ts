import { expiredLogs, isLogFile, logFileName } from './storage/paths';

/** Diagnostics log — errors, warnings, socket disconnects, API failures and call failure codes only, one file per
 *  day in PingUp/Logs (kept 7 days). Message text never reaches the logger. */
export type LogLevel = 'error' | 'warn' | 'event';
export type LogData = Record<string, unknown>;

/** Keys whose values are never written (case-insensitive, matched anywhere in the key). */
const SENSITIVE_KEY = /pass|pwd|otp|code(?!d)|token|jwt|secret|auth|cookie|session|credential|email|phone|mobile|text|body|caption|content|sdp|candidate|apikey|api_key|signature|pin\b|^key$|name|priv|plain|cipher|^ct$|^iv$|sha256|chain|^rk$|^mk$|ratchet|keys?$/i;
/** Keys that are safe even though they look sensitive */
const ALLOWED_KEY = /^(errorCode|errCode|status|statusCode|reason|event|kind|level|route|method|path|attempt|count|ms|durationMs|platform|code_?name)$/i;

const SCRUB: [RegExp, string][] = [
  [/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}\b/g, '[jwt]'],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [token]'],
  [/[\w.+-]{1,64}@[\w-]+(\.[\w-]+)+/g, '[email]'],
  [/\+?\d[\d\s-]{8,}\d/g, '[phone]'],
  [/\b\d{4,8}\b/g, '[num]'],
  [/\b[A-Fa-f0-9]{32,}\b/g, '[hex]'],
  [/\b[\w-]{40,}\b/g, '[secret]'],
  // base64 (keys, IVs, ciphertext) — 16+ bytes' worth
  [/[A-Za-z0-9+/]{22,}={0,2}/g, '[b64]'],
  [/(https?:\/\/[^\s?#]+)[?#][^\s]*/g, '$1?[query]'],
  [/(password|passwd|pwd|otp|code|token|secret)\s*[:=]\s*\S+/gi, '$1=[redacted]'],
];

export function scrubString(s: string, max = 300): string {
  let out = s;
  for (const [re, to] of SCRUB) out = out.replace(re, to);
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

/** A place in the code: safe to log as it is (scrubbing would eat its line numbers). */
class CodeFrame { constructor(readonly text: string) {} }
/** Android stack lines ("app.pingup.X.run(File.kt:12)"); anything that isn't one is dropped. */
export const codeFrames = (lines: unknown[], max = 12) => lines
  .filter((l): l is string => typeof l === 'string' && /^[\w.$<>-]+\([\w.$ :<>?-]*\)$/.test(l))
  .slice(0, max).map((l) => new CodeFrame(l.slice(0, 200)));

/** An Android error's class name ("java.lang.IllegalStateException"): long ones look like base64 to the scrubber. */
export const errorName = (name: unknown) => (typeof name === 'string' && /^([a-z][a-z0-9_]*\.)+[A-Za-z][\w$]{0,79}$/.test(name) ? new CodeFrame(name) : name);

/** Where a JavaScript error happened: "fn@file:line:column", without the message. */
export function errorFrames(err: Error, max = 8): string[] {
  const out: string[] = [];
  for (const line of String(err.stack ?? '').split('\n')) {
    const m = /^\s*at (?:async )?(?:([\w.$<>[\] ]{1,80}) )?\(?(?:address at )?([^()\s]+):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    const file = m[2].split(/[?#]/)[0].split(/[\\/]/).pop()!.replace(/[^\w.-]/g, '').slice(0, 60);
    out.push(`${m[1] ?? 'anonymous'}@${file}:${m[3]}:${m[4]}`);
    if (out.length >= max) break;
  }
  return out;
}

/** Deep copy with sensitive keys removed and every string scrubbed. Depth/size bounded. */
export function redact(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return scrubString(value);
  if (value instanceof CodeFrame) return value.text;
  if (depth > 3) return '[…]';
  if (value instanceof Error) {
    const at = errorFrames(value);
    return { name: value.name, message: scrubString(value.message), ...(at.length ? { at } : {}) };
  }
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 25)) {
      if (SENSITIVE_KEY.test(k) && !ALLOWED_KEY.test(k)) continue;
      out[k] = redact(v, depth + 1);
    }
    return out;
  }
  return String(typeof value);
}

/** One log line: "2026-12-19T10:00:00.000Z WARN api_failure {"status":503}" */
export function formatLine(level: LogLevel, event: string, data: LogData | undefined, at: Date): string {
  const safeEvent = event.replace(/[^\w:.-]/g, '_').slice(0, 60);
  const payload = data ? JSON.stringify(redact(data)) : '';
  return `${at.toISOString()} ${level.toUpperCase()} ${safeEvent}${payload && payload !== '{}' ? ` ${payload}` : ''}`.replace(/[\r\n]+/g, ' ');
}

export interface LogSink {
  append(fileName: string, line: string): Promise<void>;
  /** used when the app is about to close, before an async write could finish */
  appendNow?(fileName: string, line: string): void;
  list(): { name: string; size: number }[];
  remove(fileName: string): Promise<void>;
  read(fileName: string): Promise<string>;
  uriOf(fileName: string): string;
}

const MAX_FILE_BYTES = 512 * 1024;

export function createLogger(deps: { sink?: LogSink; now?: () => Date; keepDays?: number; mirror?: (line: string) => void }) {
  const now = deps.now ?? (() => new Date());
  let rotatedFor = '';
  let chain: Promise<void> = Promise.resolve();
  let dropped = 0;

  const rotate = async (today: string) => {
    if (!deps.sink || rotatedFor === today) return;
    rotatedFor = today;
    for (const name of expiredLogs(deps.sink.list().map((f) => f.name), now(), deps.keepDays ?? 7)) await deps.sink.remove(name).catch(() => {});
  };

  const write = (level: LogLevel, event: string, data?: LogData) => {
    const at = now();
    const line = formatLine(level, event, data, at);
    deps.mirror?.(line);
    const sink = deps.sink;
    if (!sink) return;
    const file = logFileName(at);
    chain = chain
      .then(async () => {
        await rotate(file);
        const size = sink.list().find((f) => f.name === file)?.size ?? 0;
        if (size > MAX_FILE_BYTES) { dropped++; return; }
        await sink.append(file, `${line}\n`);
      })
      .catch(() => {});
  };

  return {
    error: (event: string, data?: LogData) => write('error', event, data),
    /** the app may close right after this: written before it returns */
    fatal(event: string, data?: LogData) {
      const at = now();
      if (!deps.sink?.appendNow) return write('error', event, data);
      const line = formatLine('error', event, data, at);
      deps.mirror?.(line);
      try { deps.sink.appendNow(logFileName(at), `${line}\n`); } catch { /* nothing more can be done */ }
    },
    warn: (event: string, data?: LogData) => write('warn', event, data),
    /** socket disconnects, call failure codes and the like */
    event: (event: string, data?: LogData) => write('event', event, data),
    /** resolves when everything logged so far is on disk */
    flush: () => chain,
    files: () => (deps.sink ? deps.sink.list().filter((f) => isLogFile(f.name)).sort((a, b) => b.name.localeCompare(a.name)) : []),
    read: (name: string) => (deps.sink && isLogFile(name) ? deps.sink.read(name) : Promise.resolve('')),
    uriOf: (name: string) => (deps.sink && isLogFile(name) ? deps.sink.uriOf(name) : ''),
    async clear() {
      await chain;
      for (const f of this.files()) await deps.sink?.remove(f.name).catch(() => {});
    },
    /** Summary for the diagnostics screen */
    async summary() {
      await chain;
      const files = this.files();
      let errors = 0;
      let warnings = 0;
      let events = 0;
      const recent: string[] = [];
      for (const f of files) {
        const lines = (await this.read(f.name)).split('\n').filter(Boolean);
        for (const l of lines) {
          if (l.includes(' ERROR ')) errors++;
          else if (l.includes(' WARN ')) warnings++;
          else events++;
        }
        if (recent.length < 40) recent.push(...lines.slice(-(40 - recent.length)).reverse());
      }
      return { files, errors, warnings, events, recent, dropped };
    },
  };
}
export type Logger = ReturnType<typeof createLogger>;
