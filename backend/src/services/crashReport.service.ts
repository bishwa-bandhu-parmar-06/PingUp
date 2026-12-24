import { lt } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { crashReports } from '../db/schema.js';
import type { CrashReportInput } from '../validators/crash.js';

export const CRASH_RETENTION_DAYS = 30;
const DAY = 86_400_000;

/** A JS / native code location ("fn@index.android.bundle:1:2"), not an email. */
const CODE_FILE = /\.(?:bundle|jsbundle|hbc|m?js|cjs|jsx?|tsx?|kt|java)$/i;
const notFrame = (m: string, ...rest: unknown[]) => {
  const at = rest[rest.length - 2] as number;
  const src = rest[rest.length - 1] as string;
  return CODE_FILE.test(m) && /^:\d/.test(src.slice(at + m.length)) ? m : '[email]';
};

/** Same rules as maskCrashText in frontend crashReportsCore.ts: keep them identical. */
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

/** Masks only; scrubServerSide cuts to length. */
function maskCrashText(s: string): string {
  let out = s;
  for (const [re, to] of SCRUB) out = out.replace(re, to as string);
  return out;
}

/** Last line of defence: the phone already scrubbed these; anything still looking personal is masked. */
export function scrubServerSide(s: string, max = 300) {
  // cut after masking: a mask can make the text longer than the column
  return maskCrashText(s).slice(0, max);
}

export async function saveCrashReports(ctx: AppContext, userId: string, reports: CrashReportInput[]) {
  const now = Date.now();
  await ctx.db.insert(crashReports).values(reports.map((r) => ({
    userId,
    kind: r.kind,
    errorName: scrubServerSide(r.errorName, 200),
    frames: r.frames.map((f) => scrubServerSide(f, 300)),
    appVersion: scrubServerSide(r.appVersion, 40),
    osVersion: scrubServerSide(r.osVersion, 40),
    deviceModel: scrubServerSide(r.deviceModel, 80),
    happenedAt: new Date(Math.min(now, Math.max(now - CRASH_RETENTION_DAYS * DAY, r.at))),
  })));
  return { saved: reports.length };
}

/** Cleanup job: crash reports older than 30 days. */
export async function purgeCrashReports(ctx: AppContext, now = new Date()) {
  const gone = await ctx.db.delete(crashReports).where(lt(crashReports.createdAt, new Date(now.getTime() - CRASH_RETENTION_DAYS * DAY))).returning({ id: crashReports.id });
  return gone.length;
}
