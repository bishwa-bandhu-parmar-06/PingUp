/** Encrypted chat backup file: the key comes from a passphrase only the user knows, so nobody else can read it. */
import { scryptAsync } from '@noble/hashes/scrypt.js';
import type { ChatId, Message } from '@/data/types';
import { t } from '@/i18n/core';
import { concat, fromB64, fromUtf8, randomBytes, toB64, toHex, u32, utf8, type Bytes } from '@/lib/e2ee/bytes';
import { hash256, open, seal } from '@/lib/e2ee/primitives';

const MAGIC = utf8('PUBACKUP');
export const BACKUP_FORMAT = 1;
/** File extension of a PingUp backup. */
export const BACKUP_EXT = '.pubak';

export interface KdfParams { alg: 'scrypt'; N: number; r: number; p: number; salt: string }
/** scrypt cost: 2^15 × 8 ≈ 32 MB and about a second or two on a mid-range phone. */
export const DEFAULT_KDF = { N: 2 ** 15, r: 8, p: 1 } as const;

export interface BackupHeader {
  v: number;
  /** ownerTag(userId) — see above */
  owner: string;
  createdAt: number;
  kdf: KdfParams;
  iv: string;
}
export interface BackupPayload {
  v: number;
  ownerId: string;
  createdAt: number;
  messages: Message[];
  unread: Record<ChatId, number>;
  /** Chat lock flags (ids only). Older backups don't have it. The secret code is never backed up. */
  locked?: ChatId[];
  /** broadcast lists and small sticker packs (storage/messageDb BACKUP_EXTRAS); older backups don't have it */
  extras?: Record<string, string>;
}

/** Salted hash of a user id: the same id always gives the same tag; the tag doesn't reveal the id. */
export const ownerTag = (userId: string) => toHex(hash256(utf8(`pingup-backup-owner-v1|${userId}`))).slice(0, 32);
/** One backup file per account, named by its owner tag. */
export const backupFileName = (userId: string) => `pingup-${ownerTag(userId)}${BACKUP_EXT}`;
export const isBackupFileName = (name: string) => /^pingup-[0-9a-f]{32}\.pubak$/.test(name);
/** The owner tag a backup file name carries (the header is still checked on restore). */
export const tagOfFileName = (name: string) => (isBackupFileName(name) ? name.slice(7, 39) : null);

export const MIN_PASSPHRASE = 8;
export function passphraseProblem(pass: string, confirm?: string): string {
  if (pass.length < MIN_PASSPHRASE) return t('storage.passTooShort', { min: MIN_PASSPHRASE });
  if (pass.length > 128) return t('storage.passTooLong', { max: 128 });
  if (confirm !== undefined && confirm !== pass) return t('storage.passMismatch');
  return '';
}

export function newKdf(cost: { N: number; r: number; p: number } = DEFAULT_KDF): KdfParams {
  return { alg: 'scrypt', ...cost, salt: toB64(randomBytes(16)) };
}
/** Passphrase → 256-bit backup key (async: the UI keeps running while scrypt works). */
export async function deriveBackupKey(passphrase: string, kdf: KdfParams): Promise<Bytes> {
  if (kdf.alg !== 'scrypt') throw new Error('unsupported_kdf');
  return scryptAsync(utf8(passphrase.normalize('NFKC')), fromB64(kdf.salt), { N: kdf.N, r: kdf.r, p: kdf.p, dkLen: 32, asyncTick: 25, maxmem: 2 ** 27 });
}

export function encodeBackup(key: Bytes, kdf: KdfParams, payload: BackupPayload): Bytes {
  const iv = randomBytes(12);
  const header: BackupHeader = { v: BACKUP_FORMAT, owner: ownerTag(payload.ownerId), createdAt: payload.createdAt, kdf, iv: toB64(iv) };
  const hb = utf8(JSON.stringify(header));
  const ct = seal(key, iv, utf8(JSON.stringify(payload)), hb);
  return concat(MAGIC, u32(hb.length), hb, ct);
}

/** Reads the plaintext header only (no key needed). Throws 'not_a_backup' for anything else. */
export function readHeader(file: Bytes): { header: BackupHeader; headerBytes: Bytes; ciphertext: Bytes } {
  if (file.length < 12 + 16 || MAGIC.some((b, i) => file[i] !== b)) throw new Error('not_a_backup');
  const len = ((file[8] << 24) | (file[9] << 16) | (file[10] << 8) | file[11]) >>> 0;
  if (len <= 0 || len > 4096 || 12 + len >= file.length) throw new Error('not_a_backup');
  const headerBytes = file.subarray(12, 12 + len);
  let header: BackupHeader;
  try {
    header = JSON.parse(fromUtf8(headerBytes)) as BackupHeader;
  } catch {
    throw new Error('not_a_backup');
  }
  if (typeof header?.owner !== 'string' || typeof header.iv !== 'string' || header.kdf?.alg !== 'scrypt') throw new Error('not_a_backup');
  if (header.v > BACKUP_FORMAT) throw new Error('backup_too_new');
  return { header, headerBytes, ciphertext: file.subarray(12 + len) };
}

/** Decrypts a backup for `userId`. Refuses a backup of another account before touching the ciphertext
 *  ('foreign_backup'), and checks the owner again inside the encrypted payload. */
export function decodeBackup(file: Bytes, key: Bytes, userId: string): BackupPayload {
  const { header, headerBytes, ciphertext } = readHeader(file);
  if (header.owner !== ownerTag(userId)) throw new Error('foreign_backup');
  let plain: Bytes;
  try {
    plain = open(key, fromB64(header.iv), ciphertext, headerBytes);
  } catch {
    throw new Error('wrong_passphrase');
  }
  const payload = JSON.parse(fromUtf8(plain)) as BackupPayload;
  if (payload.ownerId !== userId) throw new Error('foreign_backup');
  if (!Array.isArray(payload.messages)) throw new Error('not_a_backup');
  return payload;
}
