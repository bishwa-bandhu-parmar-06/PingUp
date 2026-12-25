import { and, eq, isNull, or } from 'drizzle-orm';
import { verify } from '@node-rs/argon2';
import { TERMS_VERSION } from '../legal.js';
import { hashPassword, mobileHashOf } from '../services/auth.service.js';
import { sessions, twoStepPins, users } from './schema.js';
import type { DB } from './index.js';

const PROFILE = { name: 'Play Reviewer', username: 'playreviewer', mobile: '+919999900001' } as const;

/** Creates the Google Play review account, or restores it if it exists (matched by email): verified email, accepted
 *  terms, known password. Idempotent. A changed password also signs out whoever is using it. */
export async function seedReviewer(db: DB, input: { email: string; password?: string }): Promise<{ id: string; created: boolean }> {
  const { email, password } = input;
  const now = new Date();
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(users).where(or(eq(users.email, email), eq(users.username, PROFILE.username), eq(users.mobile, PROFILE.mobile)));
    const other = rows.find((u) => u.email !== email);
    if (other) {
      const field = other.username === PROFILE.username ? 'username' : 'mobile number';
      throw new Error(`The review ${field} already belongs to another account (id ${other.id}); nothing was changed`);
    }
    const values = {
      ...PROFILE, mobileHash: mobileHashOf(PROFILE.mobile),
      termsVersion: TERMS_VERSION, termsAcceptedAt: now, ageConfirmedAt: now, updatedAt: now,
    };
    const [existing] = rows;
    if (!existing) {
      const [u] = await tx.insert(users).values({ ...values, email, passwordHash: password ? await hashPassword(password) : null, emailVerifiedAt: now }).returning({ id: users.id });
      return { id: u.id, created: true };
    }
    const samePassword = !password || (!!existing.passwordHash && (await verify(existing.passwordHash, password).catch(() => false)));
    await tx
      .update(users)
      .set({
        ...values,
        googleId: null,
        emailVerifiedAt: existing.emailVerifiedAt ?? now,
        ...(samePassword ? {} : { passwordHash: await hashPassword(password), tokenVersion: existing.tokenVersion + 1 }),
      })
      .where(eq(users.id, existing.id));
    await tx.delete(twoStepPins).where(eq(twoStepPins.userId, existing.id)); // a PIN a reviewer set would lock out the next
    if (!samePassword) await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, existing.id), isNull(sessions.revokedAt)));
    return { id: existing.id, created: false };
  });
}
