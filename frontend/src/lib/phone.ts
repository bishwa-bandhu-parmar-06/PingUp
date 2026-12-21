/**
 * Phone numbers from the address book → E.164 (+919876543210), the exact string the server hashes
 * (sha256 hex) for contact discovery. Must agree with the backend's libphonenumber normalisation for
 * Indian mobiles; anything we can't place confidently is skipped (it simply won't match).
 */
export const DEFAULT_CALLING_CODE = '91';

export function normalizeE164(raw: string, callingCode = DEFAULT_CALLING_CODE): string | undefined {
  let s = raw.trim();
  if (!s) return undefined;
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  const plus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  if (plus) {
    if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return undefined;
    return `+${digits}`;
  }
  if (callingCode === '91') {
    if (/^[2-9]\d{9}$/.test(digits)) return `+91${digits}`; // 98765 43210 · 22 2345 6789
    if (/^0[2-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`; // 098765 43210 · 022 2345 6789
    if (/^91[2-9]\d{9}$/.test(digits)) return `+${digits}`; // 91 98765 43210
    return undefined;
  }
  // other default countries: national number without trunk 0
  const national = digits.replace(/^0+/, '');
  return national.length >= 6 && national.length <= 14 ? `+${callingCode}${national}` : undefined;
}

/** "+91 98765 43210" — for showing a number back to the user. */
export function prettyE164(e164: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(e164);
  return m ? `+91 ${m[1]} ${m[2]}` : e164;
}

/* Account numbers: India only for now — the +91 is fixed, the person types the 10 digits. */

/** Whatever was typed or pasted (+91…, 0…, spaces) → just the national digits, at most 10. */
export function indianDigits(raw: string): string {
  return stripIndianPrefix(raw).slice(0, 10);
}
/** Drops 0091 / +91 / 91 / a trunk 0 in front of the national number (nothing else). */
export function stripIndianPrefix(raw: string): string {
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
  else if (d.length > 10 && d.startsWith('0')) d = d.slice(1);
  return d;
}
/** 10 digits starting 6–9 → "+91XXXXXXXXXX", else undefined (same rule as the server). */
export const indianMobileE164 = (digits: string) => (/^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : undefined);
/** "+919876543210" → "9876543210" (for pre-filling the box); other numbers → "". */
export const localDigits = (e164?: string | null) => (e164 && /^\+91\d{10}$/.test(e164) ? e164.slice(3) : '');
/** "9876543210" → "98765 43210" while typing. */
export const groupDigits = (d: string) => (d.length > 5 ? `${d.slice(0, 5)} ${d.slice(5)}` : d);
