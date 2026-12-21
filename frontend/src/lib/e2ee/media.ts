/**
 * Encrypted attachments. Every photo / voice note / document gets a fresh random AES-256-GCM key and
 * IV on the sender's phone; only the encrypted blob is uploaded (Cloudinary sees `.enc` bytes). The
 * key, IV and the blob's SHA-256 travel inside the end-to-end encrypted message, so only the people in
 * the chat can fetch, verify and open the file.
 */
import { equal, fromB64, randomBytes, toB64, type Bytes } from './bytes';
import { hash256, open, seal } from './primitives';

/** Inside the encrypted message: where the blob is and how to open it. */
export interface EncryptedMediaRef {
  url: string;
  /** the storage key (lets the server delete the blob after everyone downloaded it) */
  storageKey?: string;
  key: string;
  iv: string;
  /** SHA-256 of the encrypted blob — checked before decrypting */
  sha256: string;
  mimeType: string;
  /** plaintext size */
  size: number;
  fileName?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  /** video: tiny first-frame JPEG as a data: URI */
  thumb?: string;
  /** video sent as a GIF */
  gif?: boolean;
}

/** Biggest attachment we'll encrypt in memory on the phone. */
export const MAX_ENCRYPTED_MEDIA_BYTES = 32 * 1024 * 1024;

export function encryptMedia(plaintext: Bytes): { blob: Bytes; key: string; iv: string; sha256: string } {
  if (plaintext.length > MAX_ENCRYPTED_MEDIA_BYTES) throw new Error('file_too_large');
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const blob = seal(key, iv, plaintext);
  return { blob, key: toB64(key), iv: toB64(iv), sha256: toB64(hash256(blob)) };
}

/** Verifies the hash first (a swapped or truncated blob is rejected), then decrypts (GCM authenticates too). */
export function decryptMedia(blob: Bytes, ref: Pick<EncryptedMediaRef, 'key' | 'iv' | 'sha256'>): Bytes {
  if (!equal(hash256(blob), fromB64(ref.sha256))) throw new Error('media_hash_mismatch');
  return open(fromB64(ref.key), fromB64(ref.iv), blob);
}
