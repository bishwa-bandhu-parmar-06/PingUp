import { z } from 'zod';
import { EMAIL_RE, USERNAME_RE, isNumericUsername, isReservedUsername, normalizeEmail, normalizeUsername } from '../utils/identity.js';
import { LIMITS, sanitizeText } from '../utils/text.js';
import { device } from './common.js';

/** Same scoring as the app (frontend/src/lib/validation.ts). */
export function passwordStrength(pw: string): number {
  if (pw.length < 8) return 0;
  let s = 1;
  if (pw.length >= 12) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
  return Math.min(s, 4);
}

export const password = z
  .string()
  .min(8, 'At least 8 characters')
  .max(128, 'At most 128 characters')
  .refine((p) => passwordStrength(p) >= 2, 'Mix upper & lower case, numbers or symbols — or use 12+ characters');

export const username = z
  .string()
  .max(30)
  .transform(normalizeUsername)
  .refine((u) => USERNAME_RE.test(u), '3–24 characters: letters, numbers, dots and underscores')
  .refine((u) => !isNumericUsername(u), 'Usernames need at least one letter')
  .refine((u) => !isReservedUsername(u), 'That username isn’t available');

export const email = z
  .string()
  .max(254)
  .transform(normalizeEmail)
  .refine((e) => EMAIL_RE.test(e), 'Enter a valid email address');

/** Normalised to E.164 by the service (needs DEFAULT_COUNTRY), so only shape-checked here. */
export const mobile = z.string().trim().min(6).max(24);
export const identifier = z.string().trim().min(3, 'Enter your username, email or mobile number').max(254);
export const otpCode = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code');

/** DPDP Act consent captured at signup: the Terms / Privacy Policy version shown to the user (a date, e.g.
 *  "2026-12-20") and their confirmation that they meet the minimum age (18 — see src/legal.ts). */
export const consent = z.object({
  termsVersion: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Unknown terms version'),
  ageConfirmed: z.literal(true, { error: 'You must confirm you are 18 or older' }),
});

export const signupSchema = z.object({
  name: z.string().max(LIMITS.name * 4).transform((s) => sanitizeText(s, LIMITS.name)).refine((s) => s.length > 0, 'Enter your name'),
  username,
  email,
  mobile,
  password,
  consent,
  device,
});

export const loginSchema = z.object({ identifier, password: z.string().min(1).max(128), device });
/** Google ID token (a JWT) from the app's Google sign-in */
const idToken = z.string().trim().min(20).max(4096).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, 'Invalid Google token');
export const googleSchema = z.object({ idToken, device });
/** Link Google to an existing (unverified-email) account: prove it with its password OR an emailed login code. */
export const googleLinkSchema = z
  .object({ idToken, password: z.string().min(1).max(128).optional(), code: otpCode.optional(), device })
  .refine((v) => (v.password === undefined) !== (v.code === undefined), 'Send either the password or the code');
export const googleLinkMeSchema = z.object({ idToken });
export const googleLinkCodeSchema = z.object({ idToken });
export const emailVerifySchema = z.object({ code: otpCode });
export const emailChangeRequestSchema = z
  .object({ email, currentPassword: z.string().min(1).max(128).optional(), currentCode: otpCode.optional() })
  .refine((v) => !(v.currentPassword !== undefined && v.currentCode !== undefined), 'Send either the current password or the code');
export const emailChangeSchema = z.object({ email, code: otpCode });
export const setPasswordSchema = z
  .object({ newPassword: password, currentPassword: z.string().min(1).max(128).optional(), code: otpCode.optional() })
  .refine((v) => !(v.currentPassword !== undefined && v.code !== undefined), 'Send either the current password or the code');
export const usernameSchema = z.object({ username });
export const mobileSchema = z.object({ mobile });
export const completeProfileSchema = z.object({ mobile, username: username.optional() });
export const otpRequestSchema = z.object({ identifier });
export const otpVerifySchema = z.object({ identifier, code: otpCode, device });
export const resetVerifySchema = z.object({ identifier, code: otpCode });
export const resetSchema = z.object({ resetToken: z.string().min(20).max(2048), newPassword: password, device });
export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(256), device });
export const logoutSchema = z.object({ refreshToken: z.string().min(20).max(256).optional() });
export const availabilitySchema = z
  .object({ username: z.string().max(30).optional(), email: z.string().max(254).optional(), mobile: z.string().max(24).optional() })
  .refine((v) => v.username || v.email || v.mobile, 'Pass username, email or mobile');
