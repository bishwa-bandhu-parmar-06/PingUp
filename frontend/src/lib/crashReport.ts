import { codeFrames, errorName, type LogData, type LogLevel } from './logger';

export interface CrashEntry { level: LogLevel; event: string; data: LogData }

/** the phone stopped the app; PingUp itself didn't fail */
const BY_PHONE = ['low_memory', 'killed', 'too_much_battery'];

/** What the phone says about earlier stops (CrashLog.kt) → log lines. `agoSec`: before this start. */
export function crashEntries(json: string, now: number): CrashEntry[] {
  let list: unknown;
  try {
    list = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: CrashEntry[] = [];
  for (const x of list.slice(-10) as (Record<string, unknown> | null)[]) {
    if (!x || typeof x.reason !== 'string') continue;
    const frames = Array.isArray(x.frames) ? codeFrames(x.frames) : [];
    out.push({
      level: BY_PHONE.includes(x.reason) ? 'warn' : 'error',
      event: 'app_stopped',
      data: {
        reason: x.reason,
        agoSec: typeof x.time === 'number' ? Math.max(0, Math.round((now - x.time) / 1000)) : undefined,
        status: x.status, inUse: x.inUse, memoryMb: x.memoryMb,
        error: errorName(x.error), message: x.message || undefined,
        ...(frames.length ? { at: frames } : {}),
      },
    });
  }
  return out;
}
