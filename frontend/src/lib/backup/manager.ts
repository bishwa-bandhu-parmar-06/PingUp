/**
 * Chat backup & restore, and the privacy guard between accounts on one phone.
 *
 *  same account signs in again   → local history is kept (logout never wipes it); if this phone has
 *                                  no history but a backup of this account exists, it's restored —
 *                                  silently when the backup key is still in the Keystore, otherwise
 *                                  after the user types the backup passphrase (reinstall)
 *  a different account signs in  → a backup of another account is NEVER opened or merged. The user is
 *                                  asked to remove it now; otherwise it's deleted 24 hours later
 *                                  (`pendingBackupDeletionAt`), checked on every launch and sign-in
 *
 * Pure: files, prefs, the Keystore and the message database come in as deps (expo in the app,
 * memory / node:sqlite in tests).
 */
import type { ChatId, Message } from '@/data/types';
import { fromB64, toB64 } from '@/lib/e2ee/bytes';
import type { SecureStoreLike } from '@/lib/e2ee/store';
import {
  BACKUP_FORMAT, backupFileName, decodeBackup, DEFAULT_KDF, deriveBackupKey, encodeBackup, isBackupFileName, newKdf, ownerTag, readHeader, tagOfFileName,
  type KdfParams,
} from './format';

/** A different account's backup is removed this long after the user is told about it. */
export const FOREIGN_BACKUP_TTL_MS = 24 * 60 * 60 * 1000;
export type BackupFrequency = 'daily' | 'weekly' | 'monthly' | 'off';
export const FREQUENCY_MS: Record<Exclude<BackupFrequency, 'off'>, number> = { daily: 86_400_000, weekly: 7 * 86_400_000, monthly: 30 * 86_400_000 };

/** The backup folder (one file per account). Writes must be atomic: a half-written file never replaces a good one. */
export interface BackupFs {
  list(): Promise<string[]>;
  read(name: string): Promise<Uint8Array>;
  write(name: string, bytes: Uint8Array): Promise<void>;
  remove(name: string): Promise<void>;
  size?(name: string): Promise<number | undefined>;
}
export interface BackupPrefs {
  get(k: string): Promise<string | null | undefined>;
  set(k: string, v: string): Promise<void>;
}
export interface BackupData {
  hasHistory(owner: string): Promise<boolean>;
  exportOwner(owner: string): Promise<{ messages: Message[]; unread: Record<ChatId, number>; locked?: ChatId[] }>;
  importOwner(owner: string, data: { messages: Message[]; unread: Record<ChatId, number>; locked?: ChatId[] }): Promise<number>;
}
export interface BackupDeps {
  fs: BackupFs;
  prefs: BackupPrefs;
  /** Android Keystore (device-only): the derived backup key, so automatic backups need no passphrase */
  secrets: SecureStoreLike;
  data: BackupData;
  now?: () => number;
  /** scrypt cost (tests use a tiny one) */
  kdfCost?: { N: number; r: number; p: number };
}

export interface BackupStatus { enabled: boolean; frequency: BackupFrequency; lastBackupAt: number | null; size: number | null; hasFile: boolean }
export interface ForeignBackup { file: string; deleteAt: number }
export type SignInCheck = {
  /** what happened to this account's own history */
  own: 'kept' | 'restored' | 'needs_passphrase' | 'none';
  restoredCount?: number;
  /** when the backup that can be restored was made */
  backupAt?: number;
  /** other accounts' backups on this phone (never restored); each is deleted at `deleteAt` */
  foreign: ForeignBackup[];
};

/** Pref keys (the app-wide prefs table, not per account). */
export const PENDING_DELETION_KEY = 'backup.pendingBackupDeletionAt';
const settingsKey = (tag: string) => `backup.settings.${tag}`;
const secretKey = (tag: string) => `pingup.backup.${tag}.key`;

interface StoredKey { key: string; kdf: KdfParams }
interface Settings { frequency: BackupFrequency; lastBackupAt: number | null }

export function createBackupManager(deps: BackupDeps) {
  const { fs, prefs, secrets, data } = deps;
  const now = deps.now ?? Date.now;
  const cost = deps.kdfCost ?? DEFAULT_KDF;

  /* ---------------- small stores ---------------- */
  async function loadKey(owner: string): Promise<{ key: Uint8Array; kdf: KdfParams } | null> {
    const raw = await secrets.getItemAsync(secretKey(ownerTag(owner))).catch(() => null);
    if (!raw) return null;
    try {
      const s = JSON.parse(raw) as StoredKey;
      return { key: fromB64(s.key), kdf: s.kdf };
    } catch {
      return null;
    }
  }
  const saveKey = (owner: string, key: Uint8Array, kdf: KdfParams) =>
    secrets.setItemAsync(secretKey(ownerTag(owner)), JSON.stringify({ key: toB64(key), kdf } satisfies StoredKey));

  async function settings(owner: string): Promise<Settings> {
    const raw = await prefs.get(settingsKey(ownerTag(owner)));
    try {
      if (raw) return { frequency: 'daily', lastBackupAt: null, ...(JSON.parse(raw) as Partial<Settings>) };
    } catch { /* fall through */ }
    return { frequency: 'daily', lastBackupAt: null };
  }
  const saveSettings = async (owner: string, patch: Partial<Settings>) =>
    prefs.set(settingsKey(ownerTag(owner)), JSON.stringify({ ...(await settings(owner)), ...patch }));

  async function pending(): Promise<Record<string, number>> {
    try {
      const v = JSON.parse((await prefs.get(PENDING_DELETION_KEY)) ?? '{}') as Record<string, number>;
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }
  const savePending = (p: Record<string, number>) => prefs.set(PENDING_DELETION_KEY, JSON.stringify(p));

  const backupFiles = async () => (await fs.list().catch(() => [] as string[])).filter(isBackupFileName);
  /** owner tag from the header (authoritative); falls back to the file name if the file is unreadable */
  async function tagOf(name: string): Promise<string | null> {
    try {
      return readHeader(await fs.read(name)).header.owner;
    } catch {
      return tagOfFileName(name);
    }
  }

  /* ---------------- backup ---------------- */
  /** Write an encrypted backup of this account's history now (needs backup turned on). */
  async function backupNow(owner: string): Promise<{ at: number; messages: number }> {
    const k = await loadKey(owner);
    if (!k) throw new Error('backup_off');
    const at = now();
    const { messages, unread, locked } = await data.exportOwner(owner);
    const bytes = encodeBackup(k.key, k.kdf, { v: BACKUP_FORMAT, ownerId: owner, createdAt: at, messages, unread, locked: locked ?? [] });
    await fs.write(backupFileName(owner), bytes);
    await saveSettings(owner, { lastBackupAt: at });
    return { at, messages: messages.length };
  }

  /** Turn backup on: derive the key from the passphrase, keep it in the Keystore, back up once. */
  async function enable(owner: string, passphrase: string, frequency: BackupFrequency = 'daily') {
    const kdf = newKdf(cost);
    const key = await deriveBackupKey(passphrase, kdf);
    await saveKey(owner, key, kdf);
    await saveSettings(owner, { frequency });
    return backupNow(owner);
  }

  /** Turn backup off and delete this account's backup on this phone (copies exported elsewhere are untouched). */
  async function disable(owner: string) {
    await secrets.deleteItemAsync(secretKey(ownerTag(owner))).catch(() => {});
    await fs.remove(backupFileName(owner)).catch(() => {});
    await saveSettings(owner, { lastBackupAt: null });
  }

  async function status(owner: string): Promise<BackupStatus> {
    const s = await settings(owner);
    const name = backupFileName(owner);
    const hasFile = (await backupFiles()).includes(name);
    return { enabled: !!(await loadKey(owner)), frequency: s.frequency, lastBackupAt: hasFile ? s.lastBackupAt : null, size: hasFile ? ((await fs.size?.(name)) ?? null) : null, hasFile };
  }

  /** Periodic backup: runs only when it's on, not set to manual, and the last one is old enough. */
  async function autoBackupIfDue(owner: string): Promise<boolean> {
    const s = await settings(owner);
    if (s.frequency === 'off' || !(await loadKey(owner))) return false;
    if (s.lastBackupAt && now() - s.lastBackupAt < FREQUENCY_MS[s.frequency]) return false;
    await backupNow(owner);
    return true;
  }

  /* ---------------- restore ---------------- */
  /**
   * Restore this account's history from a backup (its own file on this phone, or bytes the user
   * picked). A backup of a different account is refused before it's decrypted.
   * With a passphrase, the derived key is kept so automatic backups continue afterwards.
   */
  async function restore(owner: string, opts: { passphrase?: string; bytes?: Uint8Array } = {}): Promise<number> {
    const file = opts.bytes ?? (await fs.read(backupFileName(owner)).catch(() => null));
    if (!file) throw new Error('no_backup');
    const { header } = readHeader(file);
    if (header.owner !== ownerTag(owner)) throw new Error('foreign_backup');
    let key: Uint8Array;
    if (opts.passphrase !== undefined) {
      key = await deriveBackupKey(opts.passphrase, header.kdf);
    } else {
      const k = await loadKey(owner);
      if (!k) throw new Error('needs_passphrase');
      key = k.key;
    }
    const payload = decodeBackup(file, key, owner);
    const added = await data.importOwner(owner, payload);
    if (opts.passphrase !== undefined) await saveKey(owner, key, header.kdf);
    // my own backup is mine again: cancel any deletion another account scheduled for it
    const p = await pending();
    if (p[backupFileName(owner)] !== undefined) {
      delete p[backupFileName(owner)];
      await savePending(p);
    }
    return added;
  }

  /** When my backup on this phone was made (header only; no key needed). */
  async function ownBackupAt(owner: string): Promise<number | null> {
    try {
      const { header } = readHeader(await fs.read(backupFileName(owner)));
      return header.owner === ownerTag(owner) ? header.createdAt : null;
    } catch {
      return null;
    }
  }

  /* ---------------- other accounts' backups ---------------- */
  /** Backups on this phone that belong to someone other than `owner`, with their deletion time if scheduled. */
  async function foreignBackups(owner: string): Promise<{ file: string; deleteAt?: number }[]> {
    const mine = ownerTag(owner);
    const p = await pending();
    const out: { file: string; deleteAt?: number }[] = [];
    for (const f of await backupFiles()) {
      if ((await tagOf(f)) !== mine) out.push({ file: f, deleteAt: p[f] });
    }
    return out;
  }
  /** "Remove now" */
  async function removeForeign(owner: string, files: string[]) {
    const mine = backupFileName(owner);
    const p = await pending();
    for (const f of files) {
      if (f === mine || !isBackupFileName(f)) continue; // never my own backup
      await fs.remove(f).catch(() => {});
      delete p[f];
    }
    await savePending(p);
  }
  /** "Keep for now": deleted 24 hours from now (an earlier deadline is never pushed back). */
  async function scheduleForeignDeletion(files: string[]): Promise<ForeignBackup[]> {
    const p = await pending();
    const at = now() + FOREIGN_BACKUP_TTL_MS;
    for (const f of files) if (isBackupFileName(f)) p[f] = Math.min(p[f] ?? Infinity, at);
    await savePending(p);
    return files.map((f) => ({ file: f, deleteAt: p[f] }));
  }
  /** On every launch and sign-in: delete backups whose 24 hours are up. Returns the removed files. */
  async function purgeExpired(): Promise<string[]> {
    const p = await pending();
    const present = new Set(await backupFiles());
    const removed: string[] = [];
    let changed = false;
    for (const [f, at] of Object.entries(p)) {
      if (!present.has(f)) { delete p[f]; changed = true; continue; }
      if (at <= now()) {
        try {
          await fs.remove(f);
          removed.push(f);
          delete p[f];
          changed = true;
        } catch { /* retried on the next launch */ }
      }
    }
    if (changed) await savePending(p);
    return removed;
  }

  /* ---------------- sign-in ---------------- */
  /**
   * Run right after an account signs in on this phone:
   *  1. purge other accounts' backups whose 24 hours are up
   *  2. list other accounts' backups (never restored) — the caller asks the user; any not yet
   *     scheduled are scheduled now, so "ignore the dialog" still ends in deletion
   *  3. this account: history on the phone → kept as is; none, but a backup → restored (or asks
   *     for the passphrase when the key isn't in this phone's Keystore any more)
   */
  async function onSignedIn(owner: string): Promise<SignInCheck> {
    await purgeExpired();
    const others = await foreignBackups(owner);
    const unscheduled = others.filter((o) => o.deleteAt === undefined).map((o) => o.file);
    const scheduled = unscheduled.length ? await scheduleForeignDeletion(unscheduled) : [];
    const foreign: ForeignBackup[] = [
      ...others.filter((o) => o.deleteAt !== undefined).map((o) => ({ file: o.file, deleteAt: o.deleteAt! })),
      ...scheduled,
    ];
    // my own backup is never on the deletion list while I'm signed in
    const p = await pending();
    if (p[backupFileName(owner)] !== undefined) {
      delete p[backupFileName(owner)];
      await savePending(p);
    }

    if (await data.hasHistory(owner)) return { own: 'kept', foreign };
    const backupAt = await ownBackupAt(owner);
    if (backupAt === null) return { own: 'none', foreign };
    if (!(await loadKey(owner))) return { own: 'needs_passphrase', backupAt, foreign };
    try {
      const restoredCount = await restore(owner);
      return { own: 'restored', restoredCount, backupAt, foreign };
    } catch {
      return { own: 'needs_passphrase', backupAt, foreign };
    }
  }

  return {
    ownerTag, backupFileName,
    enable, disable, status, backupNow, autoBackupIfDue,
    restore, ownBackupAt,
    foreignBackups, removeForeign, scheduleForeignDeletion, purgeExpired,
    onSignedIn,
    setFrequency: (owner: string, frequency: BackupFrequency) => saveSettings(owner, { frequency }),
    /** Read a picked file's header (to tell the user whose / how old it is before asking anything). */
    inspect(bytes: Uint8Array, owner: string): { mine: boolean; createdAt: number } {
      const { header } = readHeader(bytes);
      return { mine: header.owner === ownerTag(owner), createdAt: header.createdAt };
    },
  };
}
export type BackupManager = ReturnType<typeof createBackupManager>;
