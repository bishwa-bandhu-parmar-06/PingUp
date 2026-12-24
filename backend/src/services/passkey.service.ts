/** Passkey sign-in (WebAuthn via Android Credential Manager). The server keeps public keys only. */
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { passkeys, users, webauthnChallenges } from '../db/schema.js';
import { AppError, badRequest, notFound, unauthorized, unavailable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { sanitizeText } from '../utils/text.js';
import { proveIdentity, type Reauth } from './auth.service.js';
import { twoStepNotice } from './mail.service.js';
import { issueSession, type Device } from './token.service.js';
import { requirePinIfSet } from './twoStep.service.js';
import { toMe } from './user.service.js';

/** The verifier in use (tests swap these for canned answers). */
export const webauthn = { verifyRegistrationResponse, verifyAuthenticationResponse };

const CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_PASSKEYS = 10;

function rp(ctx: AppContext) {
  if (!ctx.config.passkeys) throw unavailable('passkeys_not_configured', 'Passkeys aren’t set up on this server');
  return ctx.config.passkeys;
}

export const passkeyConfig = (ctx: AppContext) => ({ enabled: !!ctx.config.passkeys, rpId: ctx.config.passkeys?.rpId ?? null });

async function saveChallenge(ctx: AppContext, purpose: 'register' | 'login', challenge: string, userId?: string) {
  await ctx.db.delete(webauthnChallenges).where(lt(webauthnChallenges.expiresAt, new Date()));
  const [row] = await ctx.db
    .insert(webauthnChallenges)
    .values({ purpose, challenge, userId: userId ?? null, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) })
    .returning({ id: webauthnChallenges.id });
  return row.id;
}

/** Single use: the row is deleted as it is read. */
async function takeChallenge(ctx: AppContext, id: string, purpose: 'register' | 'login', userId?: string) {
  const [row] = await ctx.db
    .delete(webauthnChallenges)
    .where(and(eq(webauthnChallenges.id, id), eq(webauthnChallenges.purpose, purpose), sql`${webauthnChallenges.expiresAt} > now()`))
    .returning();
  if (!row || (userId && row.userId !== userId)) throw unauthorized('passkey_challenge_expired', 'That took too long — please try again');
  return row.challenge;
}

const toView = (p: typeof passkeys.$inferSelect) => ({
  id: p.id, name: p.name, backedUp: p.backedUp, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
});

export async function listPasskeys(ctx: AppContext, me: string) {
  const rows = await ctx.db.select().from(passkeys).where(eq(passkeys.userId, me)).orderBy(asc(passkeys.createdAt));
  return { passkeys: rows.map(toView), ...passkeyConfig(ctx) };
}

const tooMany = () => badRequest('too_many_passkeys', `You can have up to ${MAX_PASSKEYS} passkeys — remove one first`);

/** Adding a passkey starts here and needs re-authentication (password or emailed code), like the two-step PIN. */
export async function registrationOptions(ctx: AppContext, me: string, proof: Reauth = {}) {
  const { rpId, rpName } = rp(ctx);
  const [u] = await ctx.db.select().from(users).where(eq(users.id, me)).limit(1);
  if (!u) throw unauthorized();
  const existing = await ctx.db.select({ credentialId: passkeys.credentialId, transports: passkeys.transports }).from(passkeys).where(eq(passkeys.userId, me));
  if (existing.length >= MAX_PASSKEYS) throw tooMany();
  await proveIdentity(ctx, u, proof);
  const options = await generateRegistrationOptions({
    rpName, rpID: rpId,
    userName: u.username, userDisplayName: u.name,
    userID: new TextEncoder().encode(u.id),
    attestationType: 'none',
    excludeCredentials: existing.map((c) => ({ id: c.credentialId, transports: c.transports ?? undefined })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  return { challengeId: await saveChallenge(ctx, 'register', options.challenge, me), options };
}

export async function registerPasskey(ctx: AppContext, me: string, input: { challengeId: string; name?: string; credential: unknown }) {
  const { rpId, origins } = rp(ctx);
  const expectedChallenge = await takeChallenge(ctx, input.challengeId, 'register', me);
  let result: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    result = await webauthn.verifyRegistrationResponse({
      response: input.credential as RegistrationResponseJSON, expectedChallenge, expectedOrigin: origins, expectedRPID: rpId, requireUserVerification: true,
    });
  } catch (err) {
    logger.security('passkey_register_failed', { userId: me, err: (err as Error).message });
    throw badRequest('passkey_invalid', 'This passkey couldn’t be checked — please try again');
  }
  if (!result.verified) throw badRequest('passkey_invalid', 'This passkey couldn’t be checked — please try again');
  const { credential, credentialBackedUp } = result.registrationInfo;
  const name = sanitizeText(input.name ?? '', 64) || 'Passkey';
  // the limit is checked again under a per-user lock, so parallel registrations can't pass it
  const row = await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from users where id = ${me} for update`);
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(passkeys).where(eq(passkeys.userId, me));
    if (n >= MAX_PASSKEYS) throw tooMany();
    const [r] = await tx
      .insert(passkeys)
      .values({
        userId: me, credentialId: credential.id, publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter, transports: credential.transports ?? null, name, backedUp: credentialBackedUp,
      })
      .onConflictDoNothing()
      .returning();
    return r;
  });
  if (!row) throw new AppError(409, 'passkey_exists', 'This passkey is already registered');
  logger.security('passkey_added', { userId: me });
  const [u] = await ctx.db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.id, me)).limit(1);
  if (u) void Promise.resolve().then(() => ctx.mailer.send(twoStepNotice(u.email, u.name, 'passkey_added'))).catch(() => {});
  return { passkey: toView(row) };
}

export async function renamePasskey(ctx: AppContext, me: string, id: string, name: string) {
  const [row] = await ctx.db.update(passkeys).set({ name: sanitizeText(name, 64) || 'Passkey' }).where(and(eq(passkeys.id, id), eq(passkeys.userId, me))).returning();
  if (!row) throw notFound('Passkey');
  return { passkey: toView(row) };
}

export async function deletePasskey(ctx: AppContext, me: string, id: string) {
  const rows = await ctx.db.delete(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.userId, me))).returning({ id: passkeys.id });
  if (!rows.length) throw notFound('Passkey');
  logger.security('passkey_removed', { userId: me });
}

/** Discoverable-credential sign-in: no account is named before the passkey answers. */
export async function loginOptions(ctx: AppContext) {
  const { rpId } = rp(ctx);
  const options = await generateAuthenticationOptions({ rpID: rpId, userVerification: 'required' });
  return { challengeId: await saveChallenge(ctx, 'login', options.challenge), options };
}

const PASSKEY_FAILED = 'That passkey didn’t work — try another sign-in method';

export async function loginWithPasskey(ctx: AppContext, input: { challengeId: string; credential: { id: string }; device?: Device }) {
  const { rpId, origins } = rp(ctx);
  const expectedChallenge = await takeChallenge(ctx, input.challengeId, 'login');
  const [pk] = await ctx.db.select().from(passkeys).where(eq(passkeys.credentialId, input.credential.id)).limit(1);
  if (!pk) throw unauthorized('passkey_unknown', 'This passkey isn’t linked to a PingUp account any more');
  let result: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    result = await webauthn.verifyAuthenticationResponse({
      response: input.credential as AuthenticationResponseJSON, expectedChallenge, expectedOrigin: origins, expectedRPID: rpId, requireUserVerification: true,
      credential: { id: pk.credentialId, publicKey: new Uint8Array(Buffer.from(pk.publicKey, 'base64url')), counter: pk.counter, transports: pk.transports ?? undefined },
    });
  } catch (err) {
    logger.security('passkey_login_failed', { userId: pk.userId, err: (err as Error).message });
    throw unauthorized('passkey_invalid', PASSKEY_FAILED);
  }
  if (!result.verified) throw unauthorized('passkey_invalid', PASSKEY_FAILED);
  await ctx.db.update(passkeys).set({ counter: result.authenticationInfo.newCounter, backedUp: result.authenticationInfo.credentialBackedUp, lastUsedAt: new Date() }).where(eq(passkeys.id, pk.id));
  const [user] = await ctx.db.select().from(users).where(eq(users.id, pk.userId)).limit(1);
  if (!user) throw unauthorized('passkey_unknown', 'This passkey isn’t linked to a PingUp account any more');
  logger.security('passkey_login', { userId: user.id });
  await requirePinIfSet(ctx, user, 'passkey');
  const tokens = await issueSession(ctx, user, input.device);
  return { ...tokens, user: toMe(user), needsMobileSetup: !user.mobile };
}
