import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const sha256Hex = (input: string) => createHash('sha256').update(input).digest('hex');
export const hmacHex = (secret: string, input: string) => createHmac('sha256', secret).update(input).digest('hex');

/** URL-safe random token (default 48 bytes → 64 chars, ~384 bits). */
export const randomToken = (bytes = 48) => randomBytes(bytes).toString('base64url');

/** Uniformly random numeric code, e.g. "042917" (crypto.randomInt has no modulo bias). */
export const randomDigits = (n = 6) => Array.from({ length: n }, () => randomInt(0, 10)).join('');

/** Invite codes: unambiguous alphabet (no 0/O/1/I/l). */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const randomCode = (n = 10) => Array.from({ length: n }, () => ALPHABET[randomInt(0, ALPHABET.length)]).join('');

/** Constant-time comparison for equal-length hex/ascii strings. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
