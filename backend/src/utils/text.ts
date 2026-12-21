/**
 * Server-side text sanitising — the authoritative version of frontend/src/lib/validation.ts.
 * Strips C0/C1 control chars (keeps \n when multiline), bidi overrides/isolates and zero-width chars,
 * normalises to NFC, collapses runs of blank lines, trims, and caps by code point (never splits emoji).
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const BIDI = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;
const ZERO_WIDTH = /[\u200B\u200C\u2060\uFEFF]/g; // keep U+200D (ZWJ) — emoji sequences need it

export function sanitizeText(input: string, max: number, { multiline = false } = {}): string {
  let s = input.normalize('NFC').replace(/\r\n?/g, '\n').replace(BIDI, '').replace(ZERO_WIDTH, '');
  s = multiline ? s.replace(CONTROL, '').replace(/\n{4,}/g, '\n\n\n') : s.replace(/\n/g, ' ').replace(CONTROL, '').replace(/\s{2,}/g, ' ');
  s = s.trim();
  const cps = Array.from(s);
  return cps.length > max ? cps.slice(0, max).join('').trimEnd() : s;
}

export const LIMITS = {
  name: 40,
  about: 139,
  message: 4096,
  caption: 1024,
  groupName: 50,
  groupDescription: 512,
  statusText: 700,
  pollQuestion: 255,
  pollOption: 100,
  search: 80,
} as const;
