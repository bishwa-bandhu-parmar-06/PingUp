/** Two-step verification: a 6-digit PIN asked after password / code / Google / passkey sign-in, before any
 *  session is issued. Only an argon2id hash is stored. */
import { randomUUID } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import jwt from 'jsonwebtoken';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { twoStepPins, users, type User } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from '../utils/errors.js';
import { maskEmail, normalizeEmail } from '../utils/identity.js';
import { logger } from '../utils/logger.js';
import {
  applyGoogleLink, applyInboxProof, applyPasswordReset, consumeOtpForUser, noticePasswordRemoved, proveIdentity, refuseReviewer, requestOtpForUser, type Reauth,
} from './auth.service.js';
import { twoStepNotice, type TwoStepEvent } from './mail.service.js';
import { issueSession, revokeOtherDevices, type Device } from './token.service.js';
import { toMe } from './user.service.js';

const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
/** wrong PINs before a lockout; each lockout waits longer (minutes) */
export const PIN_MAX_FAILURES = 5;
export const PIN_LOCK_MINUTES = [5, 30, 60, 240, 720, 1440] as const;
/** "Forgot PIN" with no verified recovery email: the PIN is removed after this wait */
export const PIN_RESET_WAIT_MS = 7 * 86_400_000;
const CHALLENGE_TTL_SECONDS = 15 * 60;
const AUDIENCE = 'pingup-2sv';

/** Same digit six times, or a straight run (123456, 987654). */
export const weakPin = (pin: string) => /^(\d)\1{5}$/.test(pin) || '01234567890'.includes(pin) || '09876543210'.includes(pin);

export type SignInVia = 'password' | 'otp' | 'google' | 'google_link' | 'passkey' | 'reset';
/** gs/gd: the Google account to link after the PIN, and whether by emailed code; pr: from older tokens */
interface ChallengeClaims { sub: string; tv: number; via: SignInVia; pr?: boolean; gs?: string; gd?: boolean; jti: string; exp: number }
export interface ChallengeExtra { googleSub?: string; viaCode?: boolean }

const emailNotVerified = () => forbidden('email_not_verified', 'Confirm your email first: use a code sent to it instead of your password');

const loadPin = async (ctx: AppContext, userId: string) => (await ctx.db.select().from(twoStepPins).where(eq(twoStepPins.userId, userId)).limit(1))[0];
const loadUser = async (ctx: AppContext, userId: string): Promise<User> => {
  const [u] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u) throw unauthorized();
  return u;
};

const notify = (ctx: AppContext, u: Pick<User, 'id' | 'email' | 'name'>, event: TwoStepEvent, extra: string[] = []) => {
  for (const to of new Set([u.email, ...extra])) {
    void Promise.resolve()
      .then(() => ctx.mailer.send(twoStepNotice(to, u.name, event)))
      .catch((err: unknown) => logger.error('two-step notice failed', { userId: u.id, event, err: (err as Error).message }));
  }
};

export function signChallenge(ctx: AppContext, user: Pick<User, 'id' | 'tokenVersion'>, via: SignInVia, extra: ChallengeExtra = {}) {
  const more = { ...(extra.googleSub ? { gs: extra.googleSub } : {}), ...(extra.viaCode ? { gd: true } : {}) };
  return jwt.sign({ purpose: '2sv', tv: user.tokenVersion, via, ...more }, ctx.config.jwt.accessSecret, {
    algorithm: 'HS256', subject: user.id, issuer: 'pingup', audience: AUDIENCE, expiresIn: CHALLENGE_TTL_SECONDS, jwtid: randomUUID(),
  });
}

export function verifyChallenge(ctx: AppContext, token: string): ChallengeClaims {
  try {
    const p = jwt.verify(token, ctx.config.jwt.accessSecret, { algorithms: ['HS256'], issuer: 'pingup', audience: AUDIENCE }) as jwt.JwtPayload;
    if (p.purpose !== '2sv' || typeof p.sub !== 'string' || typeof p.tv !== 'number' || typeof p.via !== 'string' || typeof p.jti !== 'string' || typeof p.exp !== 'number') throw new Error('claims');
    if (p.via === 'google_link' && typeof p.gs !== 'string') throw new Error('claims');
    return { sub: p.sub, tv: p.tv, via: p.via as SignInVia, pr: p.pr === true, gs: typeof p.gs === 'string' ? p.gs : undefined, gd: p.gd === true, jti: p.jti, exp: p.exp };
  } catch {
    throw unauthorized('two_step_expired', 'This sign-in took too long — please log in again');
  }
}

/** Challenges that already issued a session (kept until they expire): each one signs in once. */
const usedChallenges = new Map<string, number>();
const challengeUsed = (c: ChallengeClaims) => {
  const now = Date.now();
  if (usedChallenges.size > 5_000) for (const [k, exp] of usedChallenges) if (exp <= now) usedChallenges.delete(k);
  return usedChallenges.has(c.jti);
};
/** Marks it used; false when a parallel request got there first. */
const spendChallenge = (c: ChallengeClaims) => {
  if (challengeUsed(c)) return false;
  usedChallenges.set(c.jti, c.exp * 1000);
  return true;
};
const challengeSpent = () => unauthorized('two_step_expired', 'This sign-in was already used — please log in again');

const resetAvailableAt = (row: { resetRequestedAt: Date | null }) => (row.resetRequestedAt ? new Date(row.resetRequestedAt.getTime() + PIN_RESET_WAIT_MS) : null);

/** Called right before a sign-in would issue a session: with a PIN set, answers 403 two_step_required instead. */
export async function requirePinIfSet(ctx: AppContext, user: User, via: SignInVia, extra: ChallengeExtra = {}) {
  const row = await loadPin(ctx, user.id);
  if (!row) return;
  logger.security('two_step_challenged', { userId: user.id, via });
  throw new AppError(403, 'two_step_required', 'Enter your two-step verification PIN', {
    challengeToken: signChallenge(ctx, user, via, extra),
    expiresIn: CHALLENGE_TTL_SECONDS,
    recoveryEmail: row.recoveryEmail && row.recoveryEmailVerifiedAt ? maskEmail(row.recoveryEmail) : null,
    resetAvailableAt: resetAvailableAt(row)?.toISOString() ?? null,
  });
}

const lockedError = (until: Date) => {
  const seconds = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000));
  const min = Math.ceil(seconds / 60);
  const wait = min >= 120 ? `${Math.round(min / 60)} hours` : `${min} minute${min === 1 ? '' : 's'}`;
  return new AppError(429, 'pin_locked', `Too many wrong PINs. Try again in ${wait}, or use Forgot PIN`, { retryAfterSeconds: seconds });
};

/** Which counters a PIN check uses: sign-in guesses and the signed-in owner's own checks lock out separately. */
export type PinScope = 'signin' | 'owner';
const COUNTERS = {
  signin: { failures: twoStepPins.failures, lockouts: twoStepPins.lockouts, lockedUntil: twoStepPins.lockedUntil, keys: ['failures', 'lockouts', 'lockedUntil'] },
  owner: { failures: twoStepPins.ownerFailures, lockouts: twoStepPins.ownerLockouts, lockedUntil: twoStepPins.ownerLockedUntil, keys: ['ownerFailures', 'ownerLockouts', 'ownerLockedUntil'] },
} as const;

/** Checks a PIN with a per-account lockout kept in the database (survives restarts and spans every device). Each try
 *  is claimed atomically before the hash is checked, so parallel guesses can't exceed the limit. */
export async function checkPin(ctx: AppContext, user: Pick<User, 'id' | 'email' | 'name' | 'emailVerifiedAt'>, pin: string, scope: PinScope = 'signin'): Promise<void> {
  const row = await loadPin(ctx, user.id);
  if (!row) throw badRequest('two_step_off', 'Two-step verification is off');
  const c = COUNTERS[scope];
  const [fKey, lKey, uKey] = c.keys;
  const now = new Date();
  const [claimed] = await ctx.db
    .update(twoStepPins)
    .set({ [fKey]: sql`${c.failures} + 1` })
    .where(and(eq(twoStepPins.userId, user.id), sql`${c.failures} < ${PIN_MAX_FAILURES}`, or(isNull(c.lockedUntil), lt(c.lockedUntil, now))))
    .returning({ failures: c.failures, lockouts: c.lockouts });
  if (!claimed) {
    const fresh = await loadPin(ctx, user.id);
    const until = fresh?.[uKey];
    throw lockedError(until && until > now ? until : new Date(now.getTime() + 60_000));
  }
  const ok = /^\d{6}$/.test(pin) && (await verify(row.pinHash, pin).catch(() => false));
  if (ok) {
    // a right PIN also cancels a pending "Forgot PIN" wait: the owner still knows it (if the email was ever proven)
    await ctx.db.update(twoStepPins).set({ [fKey]: 0, [lKey]: 0, [uKey]: null, ...(user.emailVerifiedAt ? { resetRequestedAt: null } : {}) }).where(eq(twoStepPins.userId, user.id));
    if (row.resetRequestedAt && user.emailVerifiedAt) logger.security('two_step_reset_cancelled', { userId: user.id, by: 'pin' });
    return;
  }
  logger.security('two_step_pin_wrong', { userId: user.id, failures: claimed.failures, scope });
  if (claimed.failures >= PIN_MAX_FAILURES) {
    const minutes = PIN_LOCK_MINUTES[Math.min(claimed.lockouts, PIN_LOCK_MINUTES.length - 1)];
    const until = new Date(now.getTime() + minutes * 60_000);
    await ctx.db.update(twoStepPins).set({ [fKey]: 0, [lKey]: sql`${c.lockouts} + 1`, [uKey]: until }).where(eq(twoStepPins.userId, user.id));
    logger.security('two_step_locked', { userId: user.id, minutes, scope });
    notify(ctx, user, 'lockout');
    throw lockedError(until);
  }
  throw new AppError(401, 'invalid_pin', 'That PIN is wrong', { attemptsLeft: PIN_MAX_FAILURES - claimed.failures });
}

/** What the sign-in still owes after the PIN: the new password of a reset, and the caller's address. */
export interface Pending { newPassword?: string; ip?: string }
const needsPassword = (claims: ChallengeClaims, pending: Pending) => {
  if (claims.via === 'reset' && !pending.newPassword) throw badRequest('password_required', 'Enter your new password again');
};

/** Applies what the first step deferred (reset, Google link, a code's inbox proof), then issues the session. */
async function finishSignIn(ctx: AppContext, claims: ChallengeClaims, user: User, device?: Device, pending: Pending = {}) {
  let removed = !!claims.pr;
  if (claims.via === 'reset') {
    user = await applyPasswordReset(ctx, user, claims.tv, pending.newPassword!, pending.ip);
  } else if (claims.via === 'google_link') {
    const linked = await applyGoogleLink(ctx, user, claims.gs!, !!claims.gd);
    user = linked.user;
    removed = linked.passwordRemoved;
  } else if (claims.via === 'otp' && !user.emailVerifiedAt) {
    const proven = await applyInboxProof(ctx, user, 'login');
    if (proven.passwordRemoved) { removed = true; noticePasswordRemoved(ctx, proven); }
    user = proven;
  }
  const tokens = await issueSession(ctx, user, device);
  // an unproven password removed by this code login: other devices go too (as loginWithOtp does)
  if (removed && claims.via === 'otp') await revokeOtherDevices(ctx, user.id, tokens.deviceId, 'signed_in_elsewhere');
  return { ...tokens, user: toMe(user), needsMobileSetup: !user.mobile, isNewUser: false, passwordRemoved: removed };
}

const challengeUser = async (ctx: AppContext, token: string) => {
  const claims = verifyChallenge(ctx, token);
  const user = await loadUser(ctx, claims.sub).catch(() => {
    throw unauthorized('two_step_expired', 'This sign-in took too long — please log in again');
  });
  // a password reset (or similar) since the first step: start over
  if (user.tokenVersion !== claims.tv) throw unauthorized('two_step_expired', 'Your account was just changed — please log in again');
  if (challengeUsed(claims)) throw challengeSpent();
  return { claims, user };
};

/** Sign-in step 2: the PIN. */
export async function verifySignInPin(ctx: AppContext, challengeToken: string, pin: string, device?: Device, pending: Pending = {}) {
  const { claims, user } = await challengeUser(ctx, challengeToken);
  needsPassword(claims, pending);
  if (!(await loadPin(ctx, user.id))) return finishOnce(ctx, claims, user, device, pending); // turned off meanwhile
  await checkPin(ctx, user, pin);
  logger.security('two_step_passed', { userId: user.id, via: claims.via });
  return finishOnce(ctx, claims, user, device, pending);
}

/** One session per challenge, even for parallel right answers. */
const finishOnce = (ctx: AppContext, claims: ChallengeClaims, user: User, device?: Device, pending?: Pending) => {
  if (!spendChallenge(claims)) throw challengeSpent();
  return finishSignIn(ctx, claims, user, device, pending);
};

/** Forgot PIN while signing in: a code to the verified recovery email (the fast path), or the 7-day wait. The wait
 *  is always available (`method: 'wait'`), so a lost or someone else's recovery inbox never locks the owner out. */
export async function forgotPin(ctx: AppContext, challengeToken: string, method?: 'email' | 'wait') {
  const { user } = await challengeUser(ctx, challengeToken);
  const row = await loadPin(ctx, user.id);
  if (!row) return { method: 'none' as const };
  const recovery = row.recoveryEmail && row.recoveryEmailVerifiedAt ? row.recoveryEmail : null;
  if (recovery && method !== 'wait') {
    const sent = await requestOtpForUser(ctx, { id: user.id, name: user.name, email: recovery }, 'two_step_reset', recovery);
    return { method: 'email' as const, email: maskEmail(recovery), sent, resetAvailableAt: resetAvailableAt(row)?.toISOString() ?? null, waitAvailable: true as const };
  }
  let requestedAt = row.resetRequestedAt;
  if (!requestedAt) {
    // set once: asking again never restarts (or shortens) the wait
    [{ requestedAt }] = await ctx.db
      .update(twoStepPins)
      .set({ resetRequestedAt: sql`coalesce(${twoStepPins.resetRequestedAt}, now())` })
      .where(eq(twoStepPins.userId, user.id))
      .returning({ requestedAt: twoStepPins.resetRequestedAt });
    logger.security('two_step_reset_requested', { userId: user.id });
    notify(ctx, user, 'reset_requested', recovery ? [recovery] : []);
  }
  return { method: 'wait' as const, resetAvailableAt: new Date(requestedAt!.getTime() + PIN_RESET_WAIT_MS).toISOString() };
}

/** Removes the PIN (and its recovery email) after Forgot PIN, then signs in. Proof: the recovery-email code, or
 *  the 7-day wait being over. */
export async function resetPin(ctx: AppContext, challengeToken: string, code: string | undefined, device?: Device, pending: Pending = {}) {
  const { claims, user } = await challengeUser(ctx, challengeToken);
  needsPassword(claims, pending);
  const row = await loadPin(ctx, user.id);
  if (!row) return finishOnce(ctx, claims, user, device, pending);
  if (code !== undefined) {
    if (!row.recoveryEmail || !row.recoveryEmailVerifiedAt) throw badRequest('no_recovery_email', 'This account has no recovery email');
    await consumeOtpForUser(ctx, user, 'two_step_reset', code, undefined, row.recoveryEmail);
  } else {
    const at = resetAvailableAt(row);
    if (!at) throw badRequest('reset_not_requested', 'Tap Forgot PIN first');
    if (at.getTime() > Date.now()) throw new AppError(403, 'reset_waiting', 'You can reset your PIN after the waiting period', { resetAvailableAt: at.toISOString() });
  }
  if (!spendChallenge(claims)) throw challengeSpent();
  await ctx.db.delete(twoStepPins).where(eq(twoStepPins.userId, user.id));
  logger.security('two_step_reset', { userId: user.id, via: code !== undefined ? 'recovery_email' : 'wait' });
  notify(ctx, user, 'reset_done', row.recoveryEmail && row.recoveryEmailVerifiedAt ? [row.recoveryEmail] : []);
  return finishSignIn(ctx, claims, user, device, pending);
}

/* ---------------- Settings › Account › Two-step verification ---------------- */
export async function twoStepStatus(ctx: AppContext, me: string) {
  const row = await loadPin(ctx, me);
  if (!row) return { enabled: false as const };
  return {
    enabled: true as const,
    recoveryEmail: row.recoveryEmail ? maskEmail(row.recoveryEmail) : null,
    recoveryEmailVerified: !!row.recoveryEmailVerifiedAt,
    resetAvailableAt: resetAvailableAt(row)?.toISOString() ?? null,
    lockedUntil: row.lockedUntil && row.lockedUntil > new Date() ? row.lockedUntil.toISOString() : null,
    ownerLockedUntil: row.ownerLockedUntil && row.ownerLockedUntil > new Date() ? row.ownerLockedUntil.toISOString() : null,
    enabledAt: row.createdAt.toISOString(),
  };
}

const sendRecoveryCode = async (ctx: AppContext, u: User, email: string) =>
  requestOtpForUser(ctx, { id: u.id, name: u.name, email }, 'two_step_email', email);

/** Turning it on needs re-authentication: a stolen session alone must not be able to lock the owner out. */
export async function enableTwoStep(ctx: AppContext, me: string, input: { pin: string; email?: string } & Reauth) {
  const u = await loadUser(ctx, me);
  refuseReviewer(ctx, u);
  if (weakPin(input.pin)) throw badRequest('weak_pin', 'Choose a PIN that’s harder to guess');
  if (await loadPin(ctx, me)) throw conflict('two_step_on', 'Two-step verification is already on');
  await proveIdentity(ctx, u, input);
  // an emailed code has just proven the inbox; a password alone hasn't, and the PIN would shut its real owner out
  if (!(await loadUser(ctx, me)).emailVerifiedAt) throw emailNotVerified();
  const email = input.email ? normalizeEmail(input.email) : null;
  const inserted = await ctx.db
    .insert(twoStepPins)
    .values({ userId: me, pinHash: await hash(input.pin, ARGON), recoveryEmail: email })
    .onConflictDoNothing()
    .returning({ userId: twoStepPins.userId });
  if (!inserted.length) throw conflict('two_step_on', 'Two-step verification is already on');
  logger.security('two_step_enabled', { userId: me, recoveryEmail: !!email });
  notify(ctx, u, 'enabled');
  const codeSent = email ? await sendRecoveryCode(ctx, u, email) : false;
  return { ...(await twoStepStatus(ctx, me)), codeSent };
}

export async function changePin(ctx: AppContext, me: string, currentPin: string, newPin: string) {
  const u = await loadUser(ctx, me);
  if (weakPin(newPin)) throw badRequest('weak_pin', 'Choose a PIN that’s harder to guess');
  await checkPin(ctx, u, currentPin, 'owner');
  await ctx.db.update(twoStepPins).set({ pinHash: await hash(newPin, ARGON), updatedAt: new Date() }).where(eq(twoStepPins.userId, me));
  logger.security('two_step_pin_changed', { userId: me });
  notify(ctx, u, 'pin_changed');
  return twoStepStatus(ctx, me);
}

export async function disableTwoStep(ctx: AppContext, me: string, pin: string) {
  const u = await loadUser(ctx, me);
  const row = await loadPin(ctx, me);
  await checkPin(ctx, u, pin, 'owner');
  await ctx.db.delete(twoStepPins).where(eq(twoStepPins.userId, me));
  logger.security('two_step_disabled', { userId: me });
  notify(ctx, u, 'disabled', row?.recoveryEmail && row.recoveryEmailVerifiedAt ? [row.recoveryEmail] : []);
  return { enabled: false as const };
}

/** Add, change or remove (email null) the recovery email. Needs the PIN; adding or changing one also needs
 *  re-authentication, and the new address must be confirmed by code. */
export async function setRecoveryEmail(ctx: AppContext, me: string, pin: string, email: string | null, proof: Reauth = {}) {
  const u = await loadUser(ctx, me);
  const next = email ? normalizeEmail(email) : null;
  // the PIN first: a wrong one must not use up the emailed code
  await checkPin(ctx, u, pin, 'owner');
  if (next) await proveIdentity(ctx, u, proof);
  await ctx.db.update(twoStepPins).set({ recoveryEmail: next, recoveryEmailVerifiedAt: null, updatedAt: new Date() }).where(eq(twoStepPins.userId, me));
  logger.security('two_step_email_changed', { userId: me, removed: !next });
  const codeSent = next ? await sendRecoveryCode(ctx, u, next) : false;
  return { ...(await twoStepStatus(ctx, me)), codeSent };
}

export async function resendRecoveryCode(ctx: AppContext, me: string) {
  const u = await loadUser(ctx, me);
  const row = await loadPin(ctx, me);
  if (!row?.recoveryEmail) throw notFound('Recovery email');
  if (row.recoveryEmailVerifiedAt) return { sent: false, alreadyVerified: true };
  return { sent: await sendRecoveryCode(ctx, u, row.recoveryEmail), alreadyVerified: false };
}

export async function verifyRecoveryEmail(ctx: AppContext, me: string, code: string) {
  const u = await loadUser(ctx, me);
  const row = await loadPin(ctx, me);
  if (!row?.recoveryEmail) throw notFound('Recovery email');
  if (!row.recoveryEmailVerifiedAt) {
    await consumeOtpForUser(ctx, u, 'two_step_email', code, undefined, row.recoveryEmail);
    // only the address the code was sent to (it may have been changed meanwhile)
    await ctx.db.update(twoStepPins).set({ recoveryEmailVerifiedAt: new Date() }).where(and(eq(twoStepPins.userId, me), eq(twoStepPins.recoveryEmail, row.recoveryEmail)));
    logger.security('two_step_email_verified', { userId: me });
  }
  return twoStepStatus(ctx, me);
}

/** The periodic in-app reminder: proves the owner still remembers the PIN (same lockout). */
export async function confirmPin(ctx: AppContext, me: string, pin: string) {
  await checkPin(ctx, await loadUser(ctx, me), pin, 'owner');
  return { ok: true };
}

/** The signed-in owner stops a "Forgot PIN" wait someone started. Not with an unproven email (a PIN from before that
 *  was required): the inbox's real owner may be the one waiting. */
export async function cancelPinReset(ctx: AppContext, me: string) {
  if (!(await loadUser(ctx, me)).emailVerifiedAt) throw emailNotVerified();
  const [row] = await ctx.db.update(twoStepPins).set({ resetRequestedAt: null }).where(eq(twoStepPins.userId, me)).returning({ userId: twoStepPins.userId });
  if (row) logger.security('two_step_reset_cancelled', { userId: me, by: 'owner' });
  return twoStepStatus(ctx, me);
}
