/** Google Drive copy of the encrypted chat backup, in the app-private appDataFolder. Drive only receives the same
 *  .pubak file that is already encrypted with the user's passphrase. Google tokens stay on this phone only. */
import { Directory, File, Paths, UploadType } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { refreshAsync, revokeAsync } from 'expo-auth-session';
import { discovery } from 'expo-auth-session/providers/google';
import { getCatalog } from '@/lib/storage/expo';
import { currentNetwork, currentNetworkAsync } from '@/lib/dataSettings';
import { installSecureRandom } from '@/lib/e2ee/device';
import { api, GOOGLE_CLIENT_IDS } from '@/services/api';
import { BACKUP_DIR, getBackupManager } from './device';
import { backupFileName, ownerTag } from './format';
import {
  DEFAULT_DRIVE, driveFileName, driveFilesToPrune, driveTaskWanted, driveUploadDue, ownDriveBackups, parseDriveSettings,
  type DriveFile, type DriveSettings,
} from './driveCore';
import { syncDriveTask } from './driveTask';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,createdTime,size,appProperties';
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const tokenKey = (owner: string) => `pingup.drive.${ownerTag(owner)}.token`;
const settingsKey = (owner: string) => `drive.settings.${ownerTag(owner)}`;

interface StoredToken { refreshToken?: string; accessToken: string; expiresAt: number }
/** the Android OAuth client on phones (no client secret on the device) */
const clientId = () => GOOGLE_CLIENT_IDS.android || GOOGLE_CLIENT_IDS.web;

export async function driveSettings(owner: string): Promise<DriveSettings> {
  return parseDriveSettings(await getCatalog().getPref(settingsKey(owner)).catch(() => null));
}
export async function saveDriveSettings(owner: string, patch: Partial<DriveSettings>) {
  const next = { ...(await driveSettings(owner)), ...patch };
  await getCatalog().setPref(settingsKey(owner), JSON.stringify(next));
  void driveLinked(owner).then((linked) => syncDriveTask(driveTaskWanted(next, linked)));
  return next;
}

export async function driveLinked(owner: string) {
  return !!(await SecureStore.getItemAsync(tokenKey(owner), OPTS).catch(() => null));
}

/** Keeps what Google's sign-in returned (refresh token in the Android Keystore, never sent to PingUp). */
export async function saveDriveToken(owner: string, t: { accessToken: string; refreshToken?: string; expiresIn?: number }, email: string | null) {
  const old = await readToken(owner);
  const v: StoredToken = { accessToken: t.accessToken, refreshToken: t.refreshToken ?? old?.refreshToken, expiresAt: Date.now() + (t.expiresIn ?? 3600) * 1000 };
  await SecureStore.setItemAsync(tokenKey(owner), JSON.stringify(v), OPTS);
  await saveDriveSettings(owner, { accountEmail: email });
}

async function readToken(owner: string): Promise<StoredToken | null> {
  try {
    const raw = await SecureStore.getItemAsync(tokenKey(owner), OPTS);
    return raw ? (JSON.parse(raw) as StoredToken) : null;
  } catch {
    return null;
  }
}

async function accessToken(owner: string): Promise<string> {
  const t = await readToken(owner);
  if (!t) throw new Error('drive_not_linked');
  if (t.expiresAt - 60_000 > Date.now()) return t.accessToken;
  if (!t.refreshToken) throw new Error('drive_relink');
  try {
    const r = await refreshAsync({ clientId: clientId(), refreshToken: t.refreshToken }, discovery);
    await SecureStore.setItemAsync(tokenKey(owner), JSON.stringify({ accessToken: r.accessToken, refreshToken: r.refreshToken ?? t.refreshToken, expiresAt: Date.now() + (r.expiresIn ?? 3600) * 1000 } satisfies StoredToken), OPTS);
    return r.accessToken;
  } catch {
    throw new Error('drive_relink'); // access was revoked in the Google account: link again
  }
}

async function call<T>(owner: string, url: string, init: RequestInit = {}): Promise<{ res: Response; json: T | null }> {
  const res = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${await accessToken(owner)}` } });
  if (res.status === 401 || res.status === 403) throw new Error('drive_relink');
  if (!res.ok && res.status !== 204) throw new Error(`drive_http_${res.status}`);
  const json = res.status === 204 ? null : ((await res.json().catch(() => null)) as T | null);
  return { res, json };
}

async function listFiles(owner: string): Promise<DriveFile[]> {
  const q = encodeURIComponent(`appProperties has { key='owner' and value='${ownerTag(owner)}' } and trashed = false`);
  const { json } = await call<{ files?: DriveFile[] }>(owner, `${API}/files?spaces=appDataFolder&q=${q}&fields=files(id,name,createdTime,size,appProperties)&pageSize=50`);
  return json?.files ?? [];
}

/** This account's copies in Drive, newest first. */
export async function listDriveBackups(owner: string) {
  return ownDriveBackups(await listFiles(owner), ownerTag(owner));
}

/** Uploads this phone's current encrypted backup, then keeps only the newest copies. */
export async function uploadToDrive(owner: string, opts: { fresh?: boolean } = {}): Promise<number> {
  const mgr = getBackupManager();
  if (!mgr) throw new Error('backup_unsupported');
  // a fresh local backup first (same passphrase key; nothing new is asked)
  if (opts.fresh !== false) await mgr.backupNow(owner);
  const file = new File(new Directory(Paths.document, BACKUP_DIR), backupFileName(owner));
  if (!file.exists) throw new Error('no_backup');
  const at = Date.now();
  const tag = ownerTag(owner);
  const start = await fetch(UPLOAD, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken(owner)}`, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/octet-stream' },
    body: JSON.stringify({ name: driveFileName(tag, at), parents: ['appDataFolder'], mimeType: 'application/octet-stream', appProperties: { owner: tag, createdAt: String(at) } }),
  });
  if (start.status === 401 || start.status === 403) throw new Error('drive_relink');
  const session = start.headers.get('location');
  if (!start.ok || !session) throw new Error(`drive_http_${start.status}`);
  const r = await file.upload(session, { httpMethod: 'PUT', uploadType: UploadType.BINARY_CONTENT, mimeType: 'application/octet-stream', headers: { 'Content-Type': 'application/octet-stream' } });
  if (r.status < 200 || r.status >= 300) throw new Error(`drive_http_${r.status}`);
  // only after the new copy is safely there
  for (const f of driveFilesToPrune(await listFiles(owner), tag)) {
    await call(owner, `${API}/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' }).catch(() => {});
  }
  await saveDriveSettings(owner, { lastUploadAt: at });
  return at;
}

/** Downloads one Drive copy (still encrypted) and returns its bytes; the cache copy is deleted. */
export async function downloadFromDrive(owner: string, fileId: string): Promise<Uint8Array> {
  const dest = new File(Paths.cache, `drive-restore-${Date.now()}.pubak`);
  try {
    const f = await File.downloadFileAsync(`${API}/files/${encodeURIComponent(fileId)}?alt=media`, dest, { headers: { Authorization: `Bearer ${await accessToken(owner)}` } });
    return await f.bytes();
  } finally {
    try { if (dest.exists) dest.delete(); } catch { /* cache: Android cleans it */ }
  }
}

/** Stop using Drive on this phone: revoke Google's grant, forget the token (copies in Drive stay unless removed). */
export async function unlinkDrive(owner: string, removeCopies = false) {
  const t = await readToken(owner);
  if (removeCopies && t) {
    for (const f of await listDriveBackups(owner).catch(() => [])) await call(owner, `${API}/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' }).catch(() => {});
  }
  if (t) await revokeAsync({ token: t.refreshToken ?? t.accessToken, clientId: clientId() }, discovery).catch(() => {});
  await SecureStore.deleteItemAsync(tokenKey(owner), OPTS).catch(() => {});
  await saveDriveSettings(owner, { ...DEFAULT_DRIVE }).catch(() => {});
}

/** Logout / clear local data: forget this account's Drive link on the phone (nothing is deleted in Drive). */
export async function forgetDrive(owner: string) {
  await SecureStore.deleteItemAsync(tokenKey(owner), OPTS).catch(() => {});
  await getCatalog().setPref(settingsKey(owner), JSON.stringify(DEFAULT_DRIVE)).catch(() => {});
  await syncDriveTask(false);
}

let running = false;
/** App start / back to the app: uploads when due (frequency, Wi-Fi only). Needs chat backup on. */
export async function driveBackupIfDue(owner: string, opts: { onWifi?: boolean } = {}): Promise<boolean> {
  if (running) return false;
  running = true;
  try {
    const mgr = getBackupManager();
    if (!mgr || !(await mgr.status(owner)).enabled) return false;
    const s = await driveSettings(owner);
    if (!driveUploadDue(s, { now: Date.now(), linked: await driveLinked(owner), onWifi: opts.onWifi ?? currentNetwork() === 'wifi' })) return false;
    await uploadToDrive(owner);
    return true;
  } finally {
    running = false;
  }
}

/** The background task (driveTask.ts), possibly with no UI: same due rule; signed out, it unregisters itself. */
export async function driveBackupInBackground(): Promise<boolean> {
  installSecureRandom();
  const owner = await api.currentUserId().catch(() => undefined);
  if (!owner) {
    await syncDriveTask(false);
    return false;
  }
  return driveBackupIfDue(owner, { onWifi: (await currentNetworkAsync()) === 'wifi' });
}
