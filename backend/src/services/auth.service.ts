import { randomUUID } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { otps, passkeys, twoStepPins, users, type User } from '../db/schema.js';
import { hmacHex, randomDigits, safeEqual, sha256Hex } from '../utils/crypto.js';
import { AppError, badRequest, conflict, forbidden, unauthorized, unavailable, uniqueViolation } from '../utils/errors.js';
import { USERNAME_RE, classifyIdentifier, isIndianMobile, isNumericUsername, isReservedUsername, maskEmail, normalizeEmail, normalizeMobile, normalizeUsername } from '../utils/identity.js';
import { LIMITS, sanitizeText } from '../utils/text.js';
import { logger } from '../utils/logger.js';
import { loginGuardFor } from './loginGuard.js';
import { emailChangedNotice, otpEmail, passwordRemovedNotice } from './mail.service.js';
import { sessions } from '../db/schema.js';
import {
  issueSession, revokeAllForUser, revokeOtherDevices, signResetToken, verifyResetToken, type Device, type TokenPair,
} from './token.service.js';
import { toMe } from './user.service.js';
import { requirePinIfSet } from './twoStep.service.js';

/** OWASP-recommended argon2id parameters (19 MiB, t=2, p=1). */
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
export const hashPassword = (pw: string) => hash(pw, ARGON);

let dummyHash: Promise<string> | undefined;
/** Burn the same time as a real check so "no such user" isn't distinguishable by latency. */
const verifyDummy = async (pw: string) => {
  dummyHash ??= hash('not-a-real-password-🔒', ARGON);
  await verify(await dummyHash, pw).catch(() => false);
};

export async function findByIdentifier(ctx: AppContext, identifier: string): Promise<User | undefined> {
  const id = classifyIdentifier(identifier, ctx.config.defaultCountry);
  if (!id) return undefined;
  const by = async (col: typeof users.email | typeof users.mobile | typeof users.username, v: string): Promise<User | undefined> =>
    (await ctx.db.select().from(users).where(eq(col, v)).limit(1))[0];
  if (id.kind === 'email') return (await by(users.email, id.value)) ?? restoreReviewer(ctx, id.value);
  if (id.kind === 'username') return by(users.username, id.value);
  // an old username made only of digits can look like a phone number
  const typed = normalizeUsername(identifier);
  return (await by(users.mobile, id.value)) ?? (USERNAME_RE.test(typed) ? by(users.username, typed) : undefined);
}

/** A Play reviewer may delete the review account while testing: make it again the next time it is asked for. */
async function restoreReviewer(ctx: AppContext, email: string): Promise<User | undefined> {
  const { review } = ctx.config;
  if (!review || email !== review.email) return undefined;
  try {
    const { seedReviewer } = await import('../db/seedReviewer.js');
    await seedReviewer(ctx.db, review);
  } catch (err) {
    if (!uniqueViolation(err)) logger.error('review account not restored', { err: (err as Error).message });
  }
  return (await ctx.db.select().from(users).where(eq(users.email, email)).limit(1))[0];
}

/** The next Play reviewer signs in with the same email, password and code: nothing may change them. */
export function refuseReviewer(ctx: AppContext, user: Pick<User, 'email'>) {
  if (ctx.config.review && user.email === ctx.config.review.email) throw forbidden('review_account', 'This is the app review account, so its email, password and PIN can’t be changed');
}

export interface AuthResult extends TokenPair {
  user: ReturnType<typeof toMe>;
  emailVerificationSent?: boolean;
  /** code login: the old password was chosen before anyone proved this email, so it was removed */
  passwordRemoved?: boolean;
}

/* ------------------------------------------------------------------ */
/* Sign up & password login                                            */
/* ------------------------------------------------------------------ */
export async function signup(
  ctx: AppContext,
  input: { name: string; username: string; email: string; mobile: string; password: string; consent: { termsVersion: string; ageConfirmed: true }; device?: Device },
): Promise<AuthResult> {
  const mobile = normalizeMobile(input.mobile, ctx.config.defaultCountry);
  if (!mobile || !isIndianMobile(mobile)) throw badRequest('validation_failed', 'Some fields are invalid', { fields: { mobile: INDIAN_ONLY } });

  // friendly duplicate errors first (the unique indexes below are the real guarantee under races)
  const taken = await availability(ctx, { username: input.username, email: input.email, mobile });
  for (const field of ['username', 'email', 'mobile'] as const) {
    if (taken[field] === false) throw conflict(`${field}_taken`, DUP_MSG[field], { field });
  }
  const passwordHash = await hashPassword(input.password);
  try {
    const [user] = await ctx.db
      .insert(users)
      .values({
        name: input.name, username: input.username, email: input.email, mobile, mobileHash: mobileHashOf(mobile), passwordHash,
        // proof of consent (DPDP s.6(10)): which terms, and when the age was confirmed
        termsVersion: input.consent.termsVersion, termsAcceptedAt: new Date(), ageConfirmedAt: new Date(),
      })
      .returning();
    const tokens = await issueSession(ctx, user, input.device);
    // the address is only *claimed* until the owner types the code we email now (Settings can resend it)
    await requestOtpForUser(ctx, user, 'verify_email');
    return { ...tokens, user: toMe(user), emailVerificationSent: true };
  } catch (err) {
    const c = uniqueViolation(err);
    if (c) {
      const field = c.includes('username') ? 'username' : c.includes('email') ? 'email' : c.includes('mobile') ? 'mobile' : 'username';
      throw conflict(`${field}_taken`, DUP_MSG[field], { field });
    }
    throw err;
  }
}

const INDIAN_ONLY = 'Enter a 10-digit Indian mobile number (+91)';

const DUP_MSG = {
  username: 'That username is taken',
  email: 'An account with this email already exists — log in, continue with Google, or reset your password',
  mobile: 'An account with this mobile number already exists',
} as const;

/** true = available, false = taken, undefined = not asked / invalid. */
export async function availability(ctx: AppContext, q: { username?: string; email?: string; mobile?: string }) {
  const out: { username?: boolean; email?: boolean; mobile?: boolean } = {};
  const check = async (col: typeof users.username | typeof users.email | typeof users.mobile, v: string) =>
    (await ctx.db.select({ id: users.id }).from(users).where(eq(col, v)).limit(1)).length === 0;
  if (q.username) {
    const u = normalizeUsername(q.username);
    out.username = isReservedUsername(u) || isNumericUsername(u) ? false : await check(users.username, u);
  }
  if (q.email) out.email = await check(users.email, q.email.trim().toLowerCase());
  if (q.mobile) {
    const m = normalizeMobile(q.mobile, ctx.config.defaultCountry);
    if (m) out.mobile = await check(users.mobile, m);
  }
  return out;
}

/** Lockout key for an identifier: its normalised form, so "User@Mail.com" and "user@mail.com" share one counter. */
const guardKey = (ctx: AppContext, identifier: string) => {
  const id = classifyIdentifier(identifier, ctx.config.defaultCountry);
  return id ? `${id.kind}:${id.value}` : `raw:${identifier.trim().toLowerCase()}`;
};
/** Wrong guesses count per account and address: a stranger who knows your email locks out only themselves. */
const fromIp = (key: string, ip = '') => `${key}|${ip}`;
/** Password guesses from all addresses together: this many times LOGIN_MAX_FAILURES. Emailed codes still work. */
const ACCOUNT_CAP = 5;
const passwordLock = (ctx: AppContext, key: string, ip?: string) => {
  const guard = loginGuardFor(ctx.config);
  return {
    locked: () => guard.lockedFor(fromIp(key, ip)) || guard.lockedFor(key),
    fail: () => {
      const all = guard.fail(key, { max: ctx.config.login.maxFailures * ACCOUNT_CAP });
      return guard.fail(fromIp(key, ip), { local: true }) || all;
    },
    clear: () => guard.clear(fromIp(key, ip)),
  };
};
const lockedError = (seconds: number) =>
  new AppError(429, 'too_many_attempts', `Too many failed attempts — try again in ${Math.max(1, Math.ceil(seconds / 60))} min, or reset your password`, { retryAfterSeconds: seconds });

const codesLockedError = (seconds: number) => {
  const n = Math.max(1, Math.ceil(seconds / 60));
  return new AppError(429, 'too_many_attempts', `Too many attempts. Try again in ${n} minute${n === 1 ? '' : 's'}`, { retryAfterSeconds: seconds });
};

/** One answer for unknown identifier, wrong password and password-less (Google-only) account alike. */
export const INVALID_CREDENTIALS = 'Invalid credentials';

export async function loginWithPassword(ctx: AppContext, identifier: string, password: string, device?: Device, ip?: string): Promise<AuthResult> {
  const lock = passwordLock(ctx, guardKey(ctx, identifier), ip);
  // lockout, checked before any password work (same for real and unknown identifiers)
  const locked = lock.locked();
  if (locked) throw lockedError(locked);

  const user = await findByIdentifier(ctx, identifier);
  // Google-only accounts have no password: same answer (and similar latency) as a wrong one
  const ok = !user
    ? (await verifyDummy(password), false)
    : user.passwordHash ? await verify(user.passwordHash, password).catch(() => false) : (await verifyDummy(password), false);
  if (!user || !ok) {
    const lockedNow = lock.fail();
    // the typed identifier is never logged; a known account is named by its internal id only
    logger.security('login_failed', { userId: user?.id ?? null, lockedOut: !!lockedNow });
    if (lockedNow) throw lockedError(lockedNow);
    throw unauthorized('invalid_credentials', INVALID_CREDENTIALS);
  }
  lock.clear();
  await requirePinIfSet(ctx, user, 'password');
  const tokens = await issueSession(ctx, user, device);
  return { ...tokens, user: toMe(user) };
}

/* ------------------------------------------------------------------ */
/* Google sign-in + one-time profile completion                         */
/* ------------------------------------------------------------------ */
/** Contact-sync key: sha256 of the E.164 number (hex). The app computes the same from the address book. */
export const mobileHashOf = (e164: string) => sha256Hex(e164);

export interface GoogleAuthResult extends AuthResult {
  /** true until the account has a mobile number → the app shows "Complete your profile" */
  needsMobileSetup: boolean;
  isNewUser: boolean;
  /** an unproven email+password account was linked: its password was removed (set one via Forgot password) */
  passwordRemoved: boolean;
}

/** priya.sharma+x@gmail.com → an available username like "priya.sharma" or "priya.sharma427". */
async function freeUsername(ctx: AppContext, email: string): Promise<string> {
  let base = email.split('@')[0].toLowerCase().replace(/\+.*$/, '').replace(/[^a-z0-9._]/g, '').replace(/\.{2,}/g, '.').replace(/^\.+|\.+$/g, '');
  if (base.length < 3 || isNumericUsername(base)) base = `user${base}`;
  base = base.slice(0, 18).replace(/\.+$/, '');
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? base : `${base}${randomDigits(i < 10 ? 3 : 5)}`;
    if (!USERNAME_RE.test(candidate) || isReservedUsername(candidate)) continue;
    const [hit] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.username, candidate)).limit(1);
    if (!hit) return candidate;
  }
  return `user${randomDigits(8)}`;
}

/** Sign in with a Google ID token (verified server-side). */
export async function signInWithGoogle(ctx: AppContext, idToken: string, device?: Device): Promise<GoogleAuthResult> {
  if (!ctx.google) throw unavailable('google_not_configured', 'Google sign-in isn’t set up on this server yet');
  const g = await ctx.google.verify(idToken);
  // only a Google-verified address may be matched to (or create) an account
  if (!g.emailVerified) throw unauthorized('google_email_unverified', 'Your Google email address isn’t verified');
  const email = normalizeEmail(g.email);

  let [user] = await ctx.db.select().from(users).where(eq(users.googleId, g.sub)).limit(1);
  let isNewUser = false;
  const passwordRemoved = false;
  if (user && !user.emailVerifiedAt) {
    [user] = await ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id)).returning();
  }
  if (!user) {
    const [byEmail] = await ctx.db.select().from(users).where(eq(users.email, email)).limit(1);
    if (byEmail) {
      if (byEmail.googleId && byEmail.googleId !== g.sub) throw conflict('google_account_mismatch', 'This email is linked to a different Google account');
      if (!byEmail.emailVerifiedAt) {
        // Anti-takeover: the address was only *claimed* at signup, so whoever set this account up may not be the
        // inbox owner.
        logger.security('google_link_needs_proof', { userId: byEmail.id });
        throw new AppError(409, 'google_link_requires_verification',
          'An unverified PingUp account already uses this email. Confirm it with its password or an emailed code to link Google.',
          { email: maskEmail(byEmail.email), hasPassword: !!byEmail.passwordHash });
      }
      // both sides verified (Google says email_verified, the owner proved the inbox before) → link, after the PIN
      await requirePinIfSet(ctx, byEmail, 'google_link', { googleSub: g.sub });
      user = (await applyGoogleLink(ctx, byEmail, g.sub, false)).user;
    }
  }
  if (!user) {
    const name = sanitizeText(g.name ?? '', LIMITS.name) || email.split('@')[0].slice(0, LIMITS.name);
    const avatarUrl = g.picture && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//i.test(g.picture) ? g.picture.slice(0, 2048) : null;
    for (let attempt = 0; !user && attempt < 3; attempt++) {
      try {
        [user] = await ctx.db
          .insert(users)
          .values({ name, username: await freeUsername(ctx, email), email, googleId: g.sub, emailVerifiedAt: new Date(), avatarUrl, mobile: null, passwordHash: null })
          .returning();
        isNewUser = true;
      } catch (err) {
        const c = uniqueViolation(err);
        if (!c) throw err;
        // raced with another sign-in of the same Google account → use that row
        const [existing] = await ctx.db.select().from(users).where(eq(users.googleId, g.sub)).limit(1);
        if (existing) user = existing;
        else if (!c.includes('username')) throw conflict('email_taken', DUP_MSG.email, { field: 'email' });
      }
    }
    if (!user) throw conflict('username_taken', 'Couldn’t pick a username — please try again');
  }
  if (!isNewUser) await requirePinIfSet(ctx, user, 'google');
  const tokens = await issueSession(ctx, user, device);
  return { ...tokens, user: toMe(user), needsMobileSetup: !user.mobile, isNewUser, passwordRemoved };
}

/** "Continue with Google" hit an existing account whose email was never verified
 *  (google_link_requires_verification). The caller proves it owns that account, then Google is linked. */
export async function linkGoogle(
  ctx: AppContext,
  input: { idToken: string; password?: string; code?: string; device?: Device },
  ip?: string,
): Promise<GoogleAuthResult> {
  if (!ctx.google) throw unavailable('google_not_configured', 'Google sign-in isn’t set up on this server yet');
  const g = await ctx.google.verify(input.idToken);
  if (!g.emailVerified) throw unauthorized('google_email_unverified', 'Your Google email address isn’t verified');
  const email = normalizeEmail(g.email);
  const [byGoogle] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.googleId, g.sub)).limit(1);
  const [target] = await ctx.db.select().from(users).where(eq(users.email, email)).limit(1);
  if (byGoogle && byGoogle.id !== target?.id) throw conflict('google_account_in_use', 'This Google account is already linked to another PingUp account');
  if (!target) throw unauthorized('invalid_credentials', INVALID_CREDENTIALS);
  if (target.googleId && target.googleId !== g.sub) throw conflict('google_account_mismatch', 'This email is linked to a different Google account');

  if (input.password !== undefined) {
    const lock = passwordLock(ctx, `email:${target.email}`, ip);
    const locked = lock.locked();
    if (locked) throw lockedError(locked);
    const ok = target.passwordHash ? await verify(target.passwordHash, input.password).catch(() => false) : (await verifyDummy(input.password), false);
    if (!ok) {
      const lockedNow = lock.fail();
      logger.security('google_link_failed', { userId: target.id, via: 'password' });
      if (lockedNow) throw lockedError(lockedNow);
      throw unauthorized('invalid_credentials', INVALID_CREDENTIALS);
    }
    lock.clear();
  } else if (input.code !== undefined) {
    await consumeOtpForUser(ctx, target, 'login', input.code, { name: `email:${target.email}`, ip });
  } else {
    throw badRequest('validation_failed', 'Enter the account password or the emailed code');
  }
  const viaCode = input.code !== undefined;
  // with a PIN on, nothing is linked or removed until the PIN step
  await requirePinIfSet(ctx, target, 'google_link', { googleSub: g.sub, viaCode });
  const { user, passwordRemoved } = await applyGoogleLink(ctx, target, g.sub, viaCode);
  const tokens = await issueSession(ctx, user, input.device);
  return { ...tokens, user: toMe(user), needsMobileSetup: !user.mobile, isNewUser: false, passwordRemoved };
}

/** Links Google to a proven account. By emailed code: the inbox is proven, the unproven password goes and every
 *  device is signed out. */
export async function applyGoogleLink(ctx: AppContext, target: User, googleSub: string, viaCode: boolean): Promise<{ user: User; passwordRemoved: boolean }> {
  const [other] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.googleId, googleSub)).limit(1);
  if (other && other.id !== target.id) throw conflict('google_account_in_use', 'This Google account is already linked to another PingUp account');
  const [fresh] = await ctx.db.select().from(users).where(eq(users.id, target.id)).limit(1);
  if (!fresh) throw unauthorized();
  if (fresh.googleId && fresh.googleId !== googleSub) throw conflict('google_account_mismatch', 'This email is linked to a different Google account');
  const now = new Date();
  let user: User;
  // the code's own inbox proof may have dropped it already (no PIN): count what the account had before
  const passwordRemoved = viaCode && !!target.passwordHash;
  if (viaCode) {
    [user] = await ctx.db
      .update(users)
      .set({ googleId: googleSub, emailVerifiedAt: now, passwordHash: null, tokenVersion: sql`${users.tokenVersion} + 1`, updatedAt: now })
      .where(eq(users.id, target.id))
      .returning();
    if (!target.emailVerifiedAt) await dropPasskeys(ctx, user.id, 'google_link');
    await revokeAllForUser(ctx, user.id);
    ctx.realtime.disconnectUser(user.id);
  } else {
    [user] = await ctx.db.update(users).set({ googleId: googleSub, emailVerifiedAt: fresh.emailVerifiedAt ?? now, updatedAt: now }).where(eq(users.id, target.id)).returning();
  }
  logger.security('google_linked', { userId: user.id, via: viaCode ? 'email_code' : fresh.emailVerifiedAt ? 'verified_email' : 'password', passwordRemoved });
  return { user, passwordRemoved };
}

/** Step 1 of linking by code: email a login code to the address in the (verified) Google token. The app never needs
 *  to know the full address; same silent answer whether or not an account uses it. */
export async function requestGoogleLinkCode(ctx: AppContext, idToken: string, ip?: string) {
  if (!ctx.google) throw unavailable('google_not_configured', 'Google sign-in isn’t set up on this server yet');
  const g = await ctx.google.verify(idToken);
  if (!g.emailVerified) throw unauthorized('google_email_unverified', 'Your Google email address isn’t verified');
  await requestOtp(ctx, normalizeEmail(g.email), 'login', ip);
}

/** Settings › Sign-in methods: link Google to the signed-in account (the Google email must be this account's). */
export async function linkGoogleToMe(ctx: AppContext, me: string, idToken: string) {
  if (!ctx.google) throw unavailable('google_not_configured', 'Google sign-in isn’t set up on this server yet');
  const g = await ctx.google.verify(idToken);
  if (!g.emailVerified) throw unauthorized('google_email_unverified', 'Your Google email address isn’t verified');
  const [u] = await ctx.db.select().from(users).where(eq(users.id, me)).limit(1);
  if (!u) throw unauthorized();
  if (normalizeEmail(g.email) !== u.email) throw conflict('google_email_mismatch', 'Use the Google account with the same email as your PingUp account');
  if (u.googleId === g.sub) return { user: toMe(u) };
  if (u.googleId) throw conflict('google_account_mismatch', 'A different Google account is already linked');
  const [other] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.googleId, g.sub)).limit(1);
  if (other) throw conflict('google_account_in_use', 'This Google account is already linked to another PingUp account');
  const [updated] = await ctx.db.update(users).set({ googleId: g.sub, emailVerifiedAt: u.emailVerifiedAt ?? new Date(), updatedAt: new Date() }).where(eq(users.id, me)).returning();
  logger.security('google_linked', { userId: me, via: 'settings' });
  return { user: toMe(updated) };
}

/** After Google sign-in (or any time): set my mobile number (E.164, unique — no SMS) and optionally a new username. */
export async function completeProfile(ctx: AppContext, me: string, input: { mobile: string; username?: string }) {
  const mobile = normalizeMobile(input.mobile, ctx.config.defaultCountry);
  if (!mobile || !isIndianMobile(mobile)) throw badRequest('validation_failed', 'Some fields are invalid', { fields: { mobile: INDIAN_ONLY } });
  const taken = async (col: typeof users.mobile | typeof users.username, v: string) =>
    (await ctx.db.select({ id: users.id }).from(users).where(and(eq(col, v), sql`${users.id} <> ${me}`)).limit(1)).length > 0;
  if (await taken(users.mobile, mobile)) throw conflict('mobile_taken', DUP_MSG.mobile, { field: 'mobile' });
  if (input.username && (await taken(users.username, input.username))) throw conflict('username_taken', DUP_MSG.username, { field: 'username' });
  try {
    const [u] = await ctx.db
      .update(users)
      .set({ mobile, mobileHash: mobileHashOf(mobile), ...(input.username ? { username: input.username } : {}), updatedAt: new Date() })
      .where(eq(users.id, me))
      .returning();
    return { user: toMe(u), needsMobileSetup: false };
  } catch (err) {
    const c = uniqueViolation(err);
    if (c) {
      const field = c.includes('username') ? 'username' : 'mobile';
      throw conflict(`${field}_taken`, DUP_MSG[field], { field });
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Email OTP (login, reset, email verification, password) — never SMS  */
/* ------------------------------------------------------------------ */
export type Purpose = 'login' | 'reset' | 'delete' | 'verify_email' | 'password' | 'change_email' | 'email_proof' | 'two_step_email' | 'two_step_reset' | 'reauth';
/** codes sent to another address than the account's: they prove nothing about the account email */
const OTHER_INBOX: Purpose[] = ['change_email', 'two_step_email', 'two_step_reset'];
/** `bind`: something the code is only good for (change_email: the new address), mixed into the hash */
const codeHash = (ctx: AppContext, otpId: string, purpose: Purpose, code: string, bind?: string) =>
  hmacHex(ctx.config.otp.secret, bind ? `${otpId}:${purpose}:${bind}:${code}` : `${otpId}:${purpose}:${code}`);

export const OTP_SENT_MESSAGE = 'If an account matches, we’ve emailed a 6-digit code to its registered address.';

/** Codes signed-out visitors can have sent to one account in 15 minutes, from all addresses and however they name it. */
const ACCOUNT_CODES = 20;
/** The same from one address, so a stranger can't use up the owner's by naming the account in several ways. */
const ACCOUNT_CODES_PER_IP = 5;
const SIGNED_OUT: Purpose[] = ['login', 'reset', 'delete'];
/** Wrong guesses at one account's codes in 15 minutes, from all addresses: this many times OTP_MAX_ATTEMPTS. */
const ACCOUNT_TRIES = 3;
const recentCodes = (userId: string) => and(eq(otps.userId, userId), inArray(otps.purpose, SIGNED_OUT), gt(otps.createdAt, new Date(Date.now() - 15 * 60_000)));

/** Guesses and code requests per account and internet address, in memory only. */
const tries = new Map<string, { n: number; until: number }>();
function countTry(key: string, minutes = 15): number {
  let e = tries.get(key);
  if (!e || e.until <= Date.now()) {
    const fresh = (e = { n: 0, until: Date.now() + minutes * 60_000 });
    tries.set(key, fresh);
    setTimeout(() => { if (tries.get(key) === fresh) tries.delete(key); }, minutes * 60_000).unref();
  }
  return ++e.n;
}

/** Sends a 6-digit code to the account's registered email only. The response is identical whether or not the
 *  account exists (no user enumeration); a per-account cooldown stops email bombing. */
export async function requestOtp(ctx: AppContext, identifier: string, purpose: Purpose, ip = ''): Promise<void> {
  const user = await findByIdentifier(ctx, identifier);
  if (!user) return;
  // Google Play review account: only a login asked for with that exact email gets the fixed code. Never for
  // other purposes: a known change_email code, for example, would let it "verify" someone else's address.
  const { review } = ctx.config;
  const fixedCode = review && purpose === 'login' && user.email === review.email && normalizeEmail(identifier) === review.email ? review.otp : undefined;
  const mine = `send:${user.id}|${ip}`;
  if (!fixedCode) {
    if (countTry(mine) > ACCOUNT_CODES_PER_IP * ctx.config.rateLimitMultiplier) return;
    const [{ n }] = await ctx.db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(otps)
      .where(recentCodes(user.id));
    if (n >= ACCOUNT_CODES * ctx.config.rateLimitMultiplier) return; // silent, like the cooldown: no account hints
  }
  const sent = await requestOtpForUser(ctx, user, purpose, undefined, fixedCode);
  const count = tries.get(mine);
  if (!sent && count) count.n--; // nothing went out, so it doesn't count
}

/** Ends the row id of a code tied to one address, so codes for different new addresses can be told apart. */
const bindTag = (ctx: AppContext, bind?: string) => (bind ? hmacHex(ctx.config.otp.secret, bind).slice(0, 12) : '');

/** Is an unused code from the last few seconds still waiting in the same inbox? Then no other is sent. */
async function codeStillFresh(ctx: AppContext, userId: string, purpose: Purpose, bind?: string): Promise<boolean> {
  const [last] = await ctx.db
    .select({ id: otps.id, createdAt: otps.createdAt, consumedAt: otps.consumedAt })
    .from(otps)
    .where(and(eq(otps.userId, userId), eq(otps.purpose, purpose)))
    .orderBy(desc(otps.createdAt))
    .limit(1);
  return !!last && !last.consumedAt && last.id.endsWith(bindTag(ctx, bind)) && Date.now() - last.createdAt.getTime() < ctx.config.otp.resendCooldownSeconds * 1000;
}

/** Emails `user` a fresh code (silently skipped inside the resend cooldown). Returns whether one was sent. */
export async function requestOtpForUser(ctx: AppContext, user: Pick<User, 'id' | 'email' | 'name'>, purpose: Purpose, bind?: string, fixedCode?: string): Promise<boolean> {
  const { ttlMinutes } = ctx.config.otp;
  // (a fixed code emails nothing, so there is no inbox to protect and signing in again at once must work)
  if (!fixedCode && (await codeStillFresh(ctx, user.id, purpose, bind))) return false; // silently throttled

  const tag = bindTag(ctx, bind);
  const id = randomUUID().slice(0, 36 - tag.length) + tag;
  const code = fixedCode ?? randomDigits(6);
  await ctx.db.transaction(async (tx) => {
    // A new code ends the earlier ones. Anyone can ask for a signed-out code, so there the last one stays valid too.
    const pending = await tx.select({ id: otps.id }).from(otps).where(and(eq(otps.userId, user.id), eq(otps.purpose, purpose), isNull(otps.consumedAt))).orderBy(desc(otps.createdAt));
    const ended = pending.slice(SIGNED_OUT.includes(purpose) ? 1 : 0).map((o) => o.id);
    if (ended.length) await tx.update(otps).set({ consumedAt: new Date() }).where(inArray(otps.id, ended));
    await tx.insert(otps).values({ id, userId: user.id, purpose, codeHash: codeHash(ctx, id, purpose, code, bind), expiresAt: new Date(Date.now() + ttlMinutes * 60_000) });
  });
  if (user.email === ctx.config.review?.email) return true; // the review address has no inbox
  // Not awaited: waiting for SMTP (or answering 503 when it fails) would make a real account slower /
  // different from an unknown one — an existence oracle. Failures are logged (never the code).
  void Promise.resolve()
    .then(() => ctx.mailer.send(otpEmail(user.email, user.name, code, purpose, ttlMinutes)))
    .catch((err: unknown) => logger.error('otp email failed', { userId: user.id, purpose, err: (err as Error).message }));
  return true;
}

const invalidCode = (left?: number, none = 'Too many wrong attempts — request a new code') =>
  new AppError(401, 'invalid_code', left === 0 ? none : 'That code is wrong or has expired', left !== undefined ? { attemptsLeft: left } : undefined);

/** How a signed-out person named the account, and from where. */
interface Guest { name: string; ip?: string }

/** Counts a signed-out guess by the name as typed, known account or not, so the answers never tell them apart.
 *  5 guesses (OTP_MAX_ATTEMPTS) per address, and ACCOUNT_TRIES times that from all addresses. */
function guestGuess(ctx: AppContext, guest: Guest) {
  const guard = loginGuardFor(ctx.config);
  const all = `otp:${guest.name}`;
  const key = fromIp(all, guest.ip);
  const max = ctx.config.otp.maxAttempts;
  const locked = guard.lockedFor(key) || guard.lockedFor(all);
  if (locked) throw codesLockedError(locked);
  const n = countTry(key);
  return {
    left: Math.max(0, max - n),
    fail: (left?: number) => {
      const lockedAll = n <= max ? guard.fail(all, { max: max * ACCOUNT_TRIES, local: true }) : 0;
      const lockedNow = guard.fail(key, { local: true }) || lockedAll;
      return lockedNow ? codesLockedError(lockedNow) : invalidCode(left, 'Too many wrong attempts — try again in 15 minutes');
    },
    clear: () => { tries.delete(key); guard.clear(key); },
  };
}

/** Checks a code typed by someone signed out; consumes it on success. Asking for new codes never resets a count. */
export async function consumeOtp(ctx: AppContext, identifier: string, purpose: Purpose, code: string, ip?: string): Promise<ProvenUser> {
  const user = await findByIdentifier(ctx, identifier);
  const guest = { name: guardKey(ctx, identifier), ip };
  if (!user) {
    const guess = guestGuess(ctx, guest);
    throw guess.fail(guess.left); // the same answer a real account gives
  }
  return consumeOtpForUser(ctx, user, purpose, code, guest);
}

type ProvenUser = User & { passwordRemoved?: boolean };
function signedInGuess(ctx: AppContext, user: User) {
  const guard = loginGuardFor(ctx.config);
  const key = `otp:user:${user.id}`;
  const locked = guard.lockedFor(key);
  if (locked) throw codesLockedError(locked);
  return {
    left: undefined,
    fail: (left?: number) => {
      const lockedNow = guard.fail(key);
      return lockedNow ? codesLockedError(lockedNow) : invalidCode(left);
    },
    clear: () => guard.clear(key),
  };
}

/** consumeOtp for a known account. `guest`: the person is signed out; without it, this is their own session. */
export async function consumeOtpForUser(ctx: AppContext, user: User, purpose: Purpose, code: string, guest?: Guest, bind?: string): Promise<ProvenUser> {
  const guess = guest ? guestGuess(ctx, guest) : signedInGuess(ctx, user);
  const max = ctx.config.otp.maxAttempts;
  const live = await ctx.db
    .select()
    .from(otps)
    .where(and(eq(otps.userId, user.id), eq(otps.purpose, purpose), isNull(otps.consumedAt), gt(otps.expiresAt, new Date())))
    .orderBy(desc(otps.createdAt))
    .limit(SIGNED_OUT.includes(purpose) ? 2 : 1);
  if (!live.length) throw guess.fail(guess.left);
  const [newest] = live;
  // Counted before the check, so tries sent together can't get more than `max` guesses. Signed out: per address,
  // whatever name was typed. Signed in: per code, apart from guesses strangers make at the same account.
  const mine = guest ? `guess:${user.id}|${guest.ip ?? ''}` : `guess:${newest.id}`;
  const tried = countTry(mine, guest ? 15 : 60); // no code lives longer than 60 (OTP_TTL_MINUTES)
  const left = guess.left ?? Math.max(0, max - tried);
  if (tried > max) throw guess.fail(left);
  if (guest) {
    const cap = max * ACCOUNT_TRIES;
    const [{ spent }] = await ctx.db.select({ spent: sql<number>`coalesce(sum(${otps.attempts}), 0)`.mapWith(Number) }).from(otps).where(recentCodes(user.id));
    const [counted] = await ctx.db
      .update(otps)
      .set({ attempts: sql`${otps.attempts} + 1` })
      .where(and(eq(otps.id, newest.id), sql`${otps.attempts} < ${cap}`))
      .returning({ id: otps.id });
    // Reached by other names than this one: a "too many" here would tell that they are the same account.
    if (!counted || spent >= cap) throw guess.fail(left);
  }
  const otp = live.find((o) => safeEqual(codeHash(ctx, o.id, purpose, code, bind), o.codeHash));
  if (!otp) throw guess.fail(left);
  // single use, even under concurrent verifies
  const used = await ctx.db.update(otps).set({ consumedAt: new Date() }).where(and(eq(otps.id, otp.id), isNull(otps.consumedAt))).returning({ id: otps.id });
  if (!used.length) throw guess.fail(guess.left);
  // a right code is no guess, and it ends the other one that was still valid
  if (guest) await ctx.db.update(otps).set({ attempts: sql`greatest(${otps.attempts} - 1, 0)` }).where(eq(otps.id, newest.id));
  if (live.length > 1) await ctx.db.update(otps).set({ consumedAt: new Date() }).where(and(inArray(otps.id, live.map((o) => o.id)), isNull(otps.consumedAt)));
  tries.delete(mine);
  guess.clear();
  // a code that reached the inbox proves the address (change_email proves the new one — its caller sets it)
  if (user.emailVerifiedAt || OTHER_INBOX.includes(purpose)) return user;
  // with a two-step PIN on, a signed-out code alone changes nothing: the PIN step applies it
  if (guest && (purpose === 'login' || purpose === 'reset') && (await hasPin(ctx, user.id))) return user;
  return applyInboxProof(ctx, user, purpose);
}

const hasPin = async (ctx: AppContext, userId: string) =>
  !!(await ctx.db.select({ id: twoStepPins.userId }).from(twoStepPins).where(eq(twoStepPins.userId, userId)).limit(1))[0];

/** Whoever added them may not be the inbox's owner: they must not keep a way in. */
async function dropPasskeys(ctx: AppContext, userId: string, by: 'reset' | 'inbox_proof' | 'google_link') {
  const dropped = await ctx.db.delete(passkeys).where(eq(passkeys.userId, userId)).returning({ id: passkeys.id });
  if (dropped.length) logger.security('passkeys_removed', { userId, by, count: dropped.length });
}

/** Marks the inbox proven; a first proof by a login code also drops the password and passkeys nobody proved. */
export async function applyInboxProof(ctx: AppContext, user: User, purpose: Purpose): Promise<ProvenUser> {
  if (user.emailVerifiedAt) return user;
  const drop = purpose === 'login' && !!user.passwordHash;
  const [u] = await ctx.db
    .update(users)
    .set({ emailVerifiedAt: new Date(), ...(drop ? { passwordHash: null, tokenVersion: sql`${users.tokenVersion} + 1` } : {}) })
    .where(and(eq(users.id, user.id), isNull(users.emailVerifiedAt)))
    .returning();
  if (u) {
    if (purpose === 'login') await dropPasskeys(ctx, user.id, 'inbox_proof');
    return { ...u, passwordRemoved: drop };
  }
  return (await ctx.db.select().from(users).where(eq(users.id, user.id)).limit(1))[0] ?? user; // verified a moment ago
}

/** Tells the owner their unproven password was removed (never fails the caller). */
export function noticePasswordRemoved(ctx: AppContext, user: Pick<User, 'id' | 'email' | 'name'>) {
  logger.security('unproven_password_removed', { userId: user.id });
  void Promise.resolve()
    .then(() => ctx.mailer.send(passwordRemovedNotice(user.email, user.name)))
    .catch((err: unknown) => logger.error('password removed notice failed', { userId: user.id, err: (err as Error).message }));
}

export async function loginWithOtp(ctx: AppContext, identifier: string, code: string, device?: Device, ip?: string): Promise<AuthResult> {
  const user = await consumeOtp(ctx, identifier, 'login', code, ip);
  if (user.passwordRemoved) noticePasswordRemoved(ctx, user);
  await requirePinIfSet(ctx, user, 'otp');
  const tokens = await issueSession(ctx, user, device);
  if (user.passwordRemoved) await revokeOtherDevices(ctx, user.id, tokens.deviceId, 'signed_in_elsewhere'); // also when multi-device login is on
  return { ...tokens, user: toMe(user), passwordRemoved: !!user.passwordRemoved };
}

/** Forgot password step 2: code → short-lived reset token. */
export async function verifyResetCode(ctx: AppContext, identifier: string, code: string, ip?: string) {
  const user = await consumeOtp(ctx, identifier, 'reset', code, ip);
  return { resetToken: signResetToken(ctx, user.id, user.tokenVersion), expiresIn: 900 };
}

/** Forgot password step 3: set the new password, sign out every device, and sign this one in. With a two-step PIN
 *  on, nothing changes until the PIN step (which sends the new password again). */
export async function resetPassword(ctx: AppContext, resetToken: string, newPassword: string, device?: Device, ip?: string): Promise<AuthResult> {
  const claims = verifyResetToken(ctx, resetToken);
  const [current] = await ctx.db.select().from(users).where(and(eq(users.id, claims.sub), eq(users.tokenVersion, claims.tv))).limit(1);
  if (!current) throw usedResetToken();
  await requirePinIfSet(ctx, current, 'reset');
  const user = await applyPasswordReset(ctx, current, claims.tv, newPassword, ip);
  const tokens = await issueSession(ctx, user, device);
  return { ...tokens, user: toMe(user) };
}

const usedResetToken = () => unauthorized('invalid_reset_token', 'This reset link was already used — request a new code');

/** The reset itself: new password, every device signed out, passkeys removed. `tv` makes it single-use. */
export async function applyPasswordReset(ctx: AppContext, proven: User, tv: number, newPassword: string, ip?: string): Promise<User> {
  // the reset code proved the inbox (deferred while a PIN was pending)
  await applyInboxProof(ctx, proven, 'reset');
  const passwordHash = await hashPassword(newPassword);
  const [user] = await ctx.db
    .update(users)
    .set({ passwordHash, tokenVersion: sql`${users.tokenVersion} + 1`, updatedAt: new Date() })
    .where(and(eq(users.id, proven.id), eq(users.tokenVersion, tv)))
    .returning();
  if (!user) throw usedResetToken();
  await ctx.db.update(otps).set({ consumedAt: new Date() }).where(and(eq(otps.userId, user.id), eq(otps.purpose, 'reset'), isNull(otps.consumedAt)));
  // a passkey added from a stolen session must not outlive the reset (the reset email says so)
  await dropPasskeys(ctx, user.id, 'reset');
  await revokeAllForUser(ctx, user.id);
  ctx.realtime.disconnectUser(user.id);
  logger.security('password_reset', { userId: user.id });
  // the owner just proved the inbox: lift any password-login lockout on their identifiers
  const guard = loginGuardFor(ctx.config);
  for (const k of [`email:${user.email}`, `username:${user.username}`, user.mobile ? `mobile:${user.mobile}` : '']) if (k) { guard.clear(k); guard.clear(fromIp(k, ip)); }
  return user;
}

/* ------------------------------------------------------------------ */
/* Settings › Account › Sign-in methods                                 */
/* ------------------------------------------------------------------ */
const loadUser = async (ctx: AppContext, me: string): Promise<User> => {
  const [u] = await ctx.db.select().from(users).where(eq(users.id, me)).limit(1);
  if (!u) throw unauthorized();
  return u;
};

/** Everything the Sign-in methods screen shows, plus this device. */
export async function signInMethods(ctx: AppContext, me: string, deviceId: string) {
  const u = await loadUser(ctx, me);
  const [d] = await ctx.db
    .select({ name: sessions.deviceName, platform: sessions.platform, createdAt: sessions.createdAt, lastUsedAt: sessions.lastUsedAt })
    .from(sessions)
    .where(and(eq(sessions.familyId, deviceId), eq(sessions.userId, me), isNull(sessions.revokedAt)))
    .limit(1);
  return {
    name: u.name,
    username: u.username,
    email: u.email,
    emailVerified: !!u.emailVerifiedAt,
    mobile: u.mobile,
    hasPassword: !!u.passwordHash,
    googleLinked: !!u.googleId,
    singleDevice: ctx.config.login.singleDevice,
    passkeysAvailable: !!ctx.config.passkeys,
    device: { id: deviceId, name: d?.name ?? null, platform: d?.platform ?? null, signedInAt: d?.createdAt.toISOString() ?? null, lastUsedAt: d?.lastUsedAt.toISOString() ?? null },
  };
}

/** Email a verification code to my (unverified) address. */
export async function requestEmailVerification(ctx: AppContext, me: string) {
  const u = await loadUser(ctx, me);
  if (u.emailVerifiedAt) return { alreadyVerified: true, sent: false };
  return { alreadyVerified: false, sent: await requestOtpForUser(ctx, u, 'verify_email') };
}

export async function verifyEmail(ctx: AppContext, me: string, code: string) {
  const u = await loadUser(ctx, me);
  if (u.emailVerifiedAt) return { user: toMe(u) };
  const verified = await consumeOtpForUser(ctx, u, 'verify_email', code);
  logger.security('email_verified', { userId: me });
  return { user: toMe(verified) };
}

/** Code for Set / Change password (when the current password isn't known). */
export async function requestPasswordCode(ctx: AppContext, me: string) {
  return { sent: await requestOtpForUser(ctx, await loadUser(ctx, me), 'password') };
}

/** The signed-in user's own password, with its own lockout (shared by password and email changes). */
async function checkCurrentPassword(ctx: AppContext, u: User, currentPassword: string) {
  if (!u.passwordHash) throw badRequest('no_password', 'This account has no password yet — use the emailed code');
  const guard = loginGuardFor(ctx.config);
  const key = `pwchange:${u.id}`;
  const locked = guard.lockedFor(key);
  if (locked) throw lockedError(locked);
  if (!(await verify(u.passwordHash, currentPassword).catch(() => false))) {
    const lockedNow = guard.fail(key);
    if (lockedNow) throw lockedError(lockedNow);
    throw unauthorized('invalid_password', 'Your current password is wrong');
  }
  guard.clear(key);
}

/** Proof it's really the owner before a security change (two-step PIN, recovery email, passkeys): the current
 *  password, or a `reauth` code just emailed to the account's own address. */
export interface Reauth { currentPassword?: string; code?: string }
export async function proveIdentity(ctx: AppContext, u: User, proof: Reauth): Promise<void> {
  if (proof.currentPassword !== undefined) return checkCurrentPassword(ctx, u, proof.currentPassword);
  if (proof.code !== undefined) {
    await consumeOtpForUser(ctx, u, 'reauth', proof.code);
    return;
  }
  throw new AppError(403, 'reauth_required', u.passwordHash ? 'Enter your password to confirm it’s you' : 'Enter the code we emailed you to confirm it’s you', { hasPassword: !!u.passwordHash });
}

/** A `reauth` code to the account's own email. */
export async function requestReauthCode(ctx: AppContext, me: string) {
  return { sent: await requestOtpForUser(ctx, await loadUser(ctx, me), 'reauth') };
}

/** Set a password (Google-only accounts) or change it. Proof: the current password, or a code just emailed to the
 *  account (`password` purpose). Signs out every other device; this one stays. */
export async function setPassword(ctx: AppContext, me: string, deviceId: string, input: { newPassword: string; currentPassword?: string; code?: string }) {
  const u = await loadUser(ctx, me);
  refuseReviewer(ctx, u);
  if (input.currentPassword !== undefined) {
    await checkCurrentPassword(ctx, u, input.currentPassword);
  } else if (input.code !== undefined) {
    await consumeOtpForUser(ctx, u, 'password', input.code);
  } else {
    throw badRequest('validation_failed', u.passwordHash ? 'Enter your current password or the emailed code' : 'Enter the code we emailed you');
  }
  const passwordHash = await hashPassword(input.newPassword);
  const [updated] = await ctx.db.update(users).set({ passwordHash, emailVerifiedAt: u.emailVerifiedAt ?? (input.code ? new Date() : null), updatedAt: new Date() }).where(eq(users.id, me)).returning();
  await revokeOtherDevices(ctx, me, deviceId, 'signed_in_elsewhere');
  logger.security(u.passwordHash ? 'password_changed' : 'password_set', { userId: me });
  return { user: toMe(updated) };
}

/** Change @username (3–24 chars, unique). */
export async function changeUsername(ctx: AppContext, me: string, raw: string) {
  // normalised + checked again here (not only in the validator): one rule however this is reached
  const username = normalizeUsername(raw);
  if (!USERNAME_RE.test(username) || isNumericUsername(username) || isReservedUsername(username)) throw badRequest('username_invalid', 'That username isn’t available', { field: 'username' });
  const [hit] = await ctx.db.select({ id: users.id }).from(users).where(and(eq(users.username, username), sql`${users.id} <> ${me}`)).limit(1);
  if (hit) throw conflict('username_taken', DUP_MSG.username, { field: 'username' });
  try {
    const [u] = await ctx.db.update(users).set({ username, updatedAt: new Date() }).where(eq(users.id, me)).returning();
    return { user: toMe(u) };
  } catch (err) {
    if (uniqueViolation(err)) throw conflict('username_taken', DUP_MSG.username, { field: 'username' });
    throw err;
  }
}

/** Change email without the password (Google-only accounts, or it's forgotten): a code to the CURRENT address. */
export async function requestEmailProofCode(ctx: AppContext, me: string) {
  return { sent: await requestOtpForUser(ctx, await loadUser(ctx, me), 'email_proof') };
}

/** Change email, step 1: a code goes to the NEW address (bound to it — it can't confirm any other). */
export async function requestEmailChange(ctx: AppContext, me: string, newEmail: string, proof: { currentPassword?: string; currentCode?: string }) {
  const u = await loadUser(ctx, me);
  const email = normalizeEmail(newEmail);
  refuseReviewer(ctx, u);
  if (email === normalizeEmail(u.email)) throw badRequest('same_email', 'That’s already your email');
  const [hit] = await ctx.db.select({ id: users.id }).from(users).where(and(eq(users.email, email), sql`${users.id} <> ${me}`)).limit(1);
  if (hit) throw conflict('email_taken', 'Another PingUp account uses this email', { field: 'email' });
  if (proof.currentPassword !== undefined) await checkCurrentPassword(ctx, u, proof.currentPassword);
  else if (proof.currentCode !== undefined) {
    // nothing new would be sent: keep the proof code usable
    if (await codeStillFresh(ctx, me, 'change_email', email)) return { sent: false, email: maskEmail(email) };
    await consumeOtpForUser(ctx, u, 'email_proof', proof.currentCode);
  } else throw new AppError(403, 'proof_required', u.passwordHash ? 'Enter your password to change your email' : 'Enter the code we emailed to your current address');
  const sent = await requestOtpForUser(ctx, { id: u.id, name: u.name, email }, 'change_email', email);
  return { sent, email: maskEmail(email) };
}

/** Change email, step 2: the code from the new inbox → the account's email (verified), old address told. */
export async function confirmEmailChange(ctx: AppContext, me: string, newEmail: string, code: string) {
  const u = await loadUser(ctx, me);
  const email = normalizeEmail(newEmail);
  refuseReviewer(ctx, u);
  if (email === normalizeEmail(u.email)) throw badRequest('same_email', 'That’s already your email');
  await consumeOtpForUser(ctx, u, 'change_email', code, undefined, email);
  let updated: User | undefined;
  try {
    updated = await ctx.db.transaction(async (tx) => {
      // the linked Google account belongs to the old address: it must not sign in any more
      const [row] = await tx.update(users).set({ email, emailVerifiedAt: new Date(), googleId: null, updatedAt: new Date() }).where(eq(users.id, me)).returning();
      // nor may a code already sent to the old inbox
      await tx.update(otps).set({ consumedAt: new Date() }).where(and(eq(otps.userId, me), isNull(otps.consumedAt)));
      return row;
    });
  } catch (err) {
    if (uniqueViolation(err)) throw conflict('email_taken', 'Another PingUp account uses this email', { field: 'email' });
    throw err;
  }
  logger.security('email_changed', { userId: me });
  void Promise.resolve()
    .then(() => ctx.mailer.send(emailChangedNotice(u.email, u.name, maskEmail(email), ctx.config.grievanceEmail)))
    .catch((err: unknown) => logger.error('email change notice failed', { userId: me, err: (err as Error).message }));
  return { user: toMe(updated ?? u) };
}

/** Change mobile number (normalised to E.164, unique; no SMS). */
export async function changeMobile(ctx: AppContext, me: string, mobile: string) {
  const r = await completeProfile(ctx, me, { mobile });
  return { user: r.user };
}
