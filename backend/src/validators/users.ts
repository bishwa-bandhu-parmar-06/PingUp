import { z } from 'zod';
import { LIMITS, cleanText, requiredText } from './common.js';

const level = z.enum(['everyone', 'contacts', 'except', 'nobody']);
const idList = z.array(z.uuid()).max(2000);

export const updateProfileSchema = z
  .object({
    name: requiredText(LIMITS.name).optional(),
    about: cleanText(LIMITS.about).optional(),
    // must be a photo this user uploaded through /media/upload-url (purpose "avatar") — checked in the service
    avatarUrl: z.url({ protocol: /^https?$/ }).max(2048).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const settingsSchema = z
  .object({
    privacy: z
      .object({ lastSeen: level.optional(), avatar: level.optional(), about: level.optional(), online: z.enum(['everyone', 'same']).optional(), groups: z.enum(['everyone', 'contacts', 'except']).optional() })
      .optional(),
    /** "My contacts except…" lists (each replaces the saved one) */
    exceptions: z.object({ lastSeen: idList.optional(), avatar: idList.optional(), about: idList.optional(), groups: idList.optional() }).optional(),
    readReceipts: z.boolean().optional(),
    keepArchived: z.boolean().optional(),
    defaultDisappearingSeconds: z.union([z.literal(0), z.literal(86_400), z.literal(604_800), z.literal(7_776_000)]).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const searchSchema = z.object({ q: z.string().trim().min(2).max(LIMITS.search), limit: z.coerce.number().int().min(1).max(50).default(20) });
/** One typed number from New chat search (any format; normalised server-side with the auth helper). */
export const lookupNumberSchema = z.object({ mobile: z.string().trim().min(3).max(32) });
export const lookupSchema = z.object({ mobiles: z.array(z.string().max(24)).min(1).max(500) });
/** Hashed contact sync: sha256(E.164) in hex, at most 500 per request (the app sends batches). */
export const CONTACT_SYNC_MAX = 500;
export const contactSyncSchema = z.object({
  hashes: z.array(z.string().regex(/^[a-fA-F0-9]{64}$/, 'Expected SHA-256 hex hashes')).min(1).max(CONTACT_SYNC_MAX, `At most ${CONTACT_SYNC_MAX} numbers per request`),
});
export const pushTokenSchema = z.object({ token: z.string().min(10).max(4096).nullable() });
