/** Google Drive copy of the encrypted chat backup: pure rules (no React Native), unit tested. Drive only ever gets
 *  the same .pubak file that is already encrypted on the phone. */
export type DriveFrequency = 'off' | 'daily' | 'weekly' | 'monthly';
export const DRIVE_FREQUENCY_MS: Record<Exclude<DriveFrequency, 'off'>, number> = { daily: 86_400_000, weekly: 7 * 86_400_000, monthly: 30 * 86_400_000 };
/** copies kept in Drive per account (newest first) */
export const DRIVE_KEEP = 2;
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

export interface DriveSettings {
  frequency: DriveFrequency;
  wifiOnly: boolean;
  lastUploadAt: number | null;
  /** shown in Settings only (from Google's ID token) */
  accountEmail: string | null;
}
export const DEFAULT_DRIVE: DriveSettings = { frequency: 'off', wifiOnly: true, lastUploadAt: null, accountEmail: null };

export function parseDriveSettings(raw: string | null | undefined): DriveSettings {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<DriveSettings>) : {};
    return {
      frequency: v.frequency && ['off', 'daily', 'weekly', 'monthly'].includes(v.frequency) ? v.frequency : 'off',
      wifiOnly: typeof v.wifiOnly === 'boolean' ? v.wifiOnly : true,
      lastUploadAt: typeof v.lastUploadAt === 'number' && Number.isFinite(v.lastUploadAt) ? v.lastUploadAt : null,
      accountEmail: typeof v.accountEmail === 'string' ? v.accountEmail.slice(0, 254) : null,
    };
  } catch {
    return { ...DEFAULT_DRIVE };
  }
}

/** Is an automatic upload due? Needs a linked Google account, a frequency and (if asked) Wi-Fi. */
export function driveUploadDue(s: DriveSettings, ctx: { now: number; linked: boolean; onWifi: boolean }): boolean {
  if (s.frequency === 'off' || !ctx.linked) return false;
  if (s.wifiOnly && !ctx.onWifi) return false;
  return !s.lastUploadAt || ctx.now - s.lastUploadAt >= DRIVE_FREQUENCY_MS[s.frequency];
}

/** Keep the background task registered only while automatic Drive backup can run. */
export const driveTaskWanted = (s: DriveSettings, linked: boolean) => s.frequency !== 'off' && linked;

export interface DriveFile { id: string; name: string; createdTime?: string; size?: string; appProperties?: Record<string, string> }

/** This account's backups in Drive, newest first (others' are never touched). */
export function ownDriveBackups(files: readonly DriveFile[], ownerTag: string): DriveFile[] {
  const at = (f: DriveFile) => Number(f.appProperties?.createdAt) || Date.parse(f.createdTime ?? '') || 0;
  return files.filter((f) => f.appProperties?.owner === ownerTag && /^pingup-[0-9a-f]{32}-\d+\.pubak$/.test(f.name)).sort((a, b) => at(b) - at(a));
}
/** Copies past the newest DRIVE_KEEP, to delete after a successful upload. */
export const driveFilesToPrune = (files: readonly DriveFile[], ownerTag: string, keep = DRIVE_KEEP) => ownDriveBackups(files, ownerTag).slice(keep);
/** One name per upload, so the previous copy survives until the new one is complete. */
export const driveFileName = (ownerTag: string, at: number) => `pingup-${ownerTag}-${at}.pubak`;
export const driveBackupAt = (f: DriveFile) => Number(f.appProperties?.createdAt) || Date.parse(f.createdTime ?? '') || null;

/** Email from a Google ID token (display only; never trusted for anything). */
export function emailFromIdToken(idToken?: string | null): string | null {
  try {
    const part = idToken?.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    const json = typeof atob === 'function' ? atob(b64) : '';
    const v = JSON.parse(json) as { email?: unknown };
    return typeof v.email === 'string' ? v.email : null;
  } catch {
    return null;
  }
}
