/** Safety numbers: a 60-digit number both people compute from their identity keys (same construction as Signal's). */
import { concat, utf8, type Bytes } from './bytes';
import { hash512 } from './primitives';

const VERSION = Uint8Array.of(0, 0);
export const SAFETY_ITERATIONS = 5200;

/** 30 digits for one person. */
export function fingerprintHalf(identityKey: Bytes, stableId: string, iterations = SAFETY_ITERATIONS): string {
  let h = hash512(concat(VERSION, identityKey, utf8(stableId)));
  for (let i = 0; i < iterations; i++) h = hash512(concat(h, identityKey));
  let out = '';
  for (let i = 0; i < 30; i += 5) {
    // 5 bytes → a 40-bit number → 5 digits
    const n = h[i] * 2 ** 32 + h[i + 1] * 2 ** 24 + h[i + 2] * 2 ** 16 + h[i + 3] * 2 ** 8 + h[i + 4];
    out += String(n % 100000).padStart(5, '0');
  }
  return out;
}

/** The 60-digit safety number — identical on both phones. */
export function safetyNumber(mine: { userId: string; identityKey: Bytes }, theirs: { userId: string; identityKey: Bytes }, iterations = SAFETY_ITERATIONS): string {
  const a = fingerprintHalf(mine.identityKey, mine.userId, iterations);
  const b = fingerprintHalf(theirs.identityKey, theirs.userId, iterations);
  return a < b ? a + b : b + a;
}

/** "12345 67890 …" — 12 groups of 5, shown as 3 rows of 4 groups. */
export const formatSafetyNumber = (n: string) => (n.match(/\d{5}/g) ?? []).join(' ');

/** What the QR code holds (scanning it is the same as comparing the digits). */
export const safetyQrPayload = (n: string) => `pingup-sn:1:${n}`;
/** A scanned QR against this chat's code: both phones compute the same number, so the payloads match. */
export function safetyQrCheck(scanned: string, n: string): 'match' | 'mismatch' | 'not-a-code' {
  const v = scanned.trim().toLowerCase();
  if (!/^pingup-sn:1:\d{60}$/.test(v)) return 'not-a-code';
  return v === safetyQrPayload(n).toLowerCase() ? 'match' : 'mismatch';
}
