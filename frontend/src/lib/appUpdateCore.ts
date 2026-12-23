/** App update rules (pure, unit tested). The versions come from the server: GET /app/version. */
export interface VersionInfo {
  /** newest version people can install; null = don't offer updates */
  latest: string | null;
  /** oldest version still allowed; null = never force an update */
  minimum: string | null;
  url: string;
  notes: string | null;
}
export type UpdateStatus = 'none' | 'optional' | 'required';
/** "Later" was tapped for this version at this time */
export interface UpdateLater { version: string; at: number }

const DAY = 86_400_000;
/** after "Later", the same version is offered again this often */
export const REMIND_AFTER_MS = 3 * DAY;
/** coming back to the app asks the server again at most this often */
export const CHECK_EVERY_MS = 6 * 3_600_000;

const parse = (v: string | null | undefined) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec((v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** a < b. Anything unreadable is "not older", so a bad value never blocks the app. */
export function isOlder(a: string, b: string | null | undefined): boolean {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] < y[i];
}

export function updateStatus(installed: string, info: VersionInfo | null): UpdateStatus {
  if (!info) return 'none';
  if (isOlder(installed, info.minimum)) return 'required';
  return isOlder(installed, info.latest) ? 'optional' : 'none';
}

/** Offer an optional update now? Not again for the same version until REMIND_AFTER_MS has passed. */
export function shouldOffer(latest: string | null, later: UpdateLater | null, now: number): boolean {
  if (!latest) return false;
  if (!later || later.version !== latest) return true;
  return now - later.at >= REMIND_AFTER_MS || later.at > now; // the phone's clock was moved back
}

export function parseLater(raw: string | null): UpdateLater | null {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<UpdateLater> | null;
    return v && typeof v.version === 'string' && typeof v.at === 'number' ? { version: v.version, at: v.at } : null;
  } catch {
    return null;
  }
}
