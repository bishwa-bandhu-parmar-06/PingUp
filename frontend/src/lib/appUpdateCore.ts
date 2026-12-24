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

/** the first version that shows shared contacts and locations; older ones lose them */
export const NEW_KINDS_VERSION = '1.1.0';
/** Is every app still allowed new enough for the newer message kinds? Not known (yet) = no. */
export function peersCanRead(info: Pick<VersionInfo, 'minimum'> | null | undefined): boolean {
  return !!parse(info?.minimum) && !isOlder(info!.minimum!, NEW_KINDS_VERSION);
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

/** What Google Play's in-app updates can do on this phone (null: not a Play install, or Play unreachable). */
export interface PlayUpdateInfo { available: boolean; inProgress: boolean; flexible: boolean; immediate: boolean; status: string }
export type UpdateRoute = 'none' | 'immediate' | 'flexible' | 'downloaded' | 'store';

/** The server decides whether there is an update; Play only decides how it's installed. */
export function updateRoute(status: UpdateStatus, play: PlayUpdateInfo | null): UpdateRoute {
  if (status === 'none') return 'none';
  if (play?.status === 'downloaded') return 'downloaded';
  if (!play) return 'store';
  if (status === 'required') return (play.available || play.inProgress) && play.immediate ? 'immediate' : 'store';
  if (play.available && play.flexible) return 'flexible';
  return play.available && play.immediate ? 'immediate' : 'store';
}
