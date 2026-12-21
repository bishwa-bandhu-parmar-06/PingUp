import { z } from 'zod';
import { email, otpCode } from './auth.js';
import { cleanText } from './common.js';

/** DELETE /users/me — re-authenticate with the password or an emailed code. */
export const deleteAccountSchema = z
  .object({
    password: z.string().min(1).max(128).optional(),
    code: otpCode.optional(),
  })
  .refine((v) => v.password || v.code, 'Enter your password or the code we emailed you');

/** POST /users/me/consent */
export const consentSchema = z.object({
  termsVersion: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Unknown terms version'),
  ageConfirmed: z.literal(true, { error: 'You must confirm you are 18 or older' }),
});

const MAX_EVIDENCE = 10;
const evidence = z.object({
  /** the app's message id (E2EE message ids are client-generated strings) */
  messageId: z.string().trim().min(1).max(80),
  senderId: z.uuid().nullable(),
  sentAt: z.iso.datetime({ offset: true }),
  kind: z.enum(['text', 'image', 'video', 'audio', 'document', 'poll', 'system', 'call']),
  /** the message text as the reporter's phone decrypted it — what they chose to share with us */
  text: cleanText(4096, { multiline: true }).optional(),
  fileName: cleanText(120).optional(),
});

/** POST /reports */
export const reportSchema = z
  .object({
    targetType: z.enum(['user', 'message', 'group']),
    targetUserId: z.uuid().optional(),
    chatId: z.uuid().optional(),
    messageId: z.string().trim().min(1).max(80).optional(),
    reason: z.enum(['spam', 'harassment', 'hate', 'violence', 'sexual', 'child_safety', 'impersonation', 'scam', 'illegal', 'other']),
    details: cleanText(1000, { multiline: true }).optional(),
    evidence: z.array(evidence).max(MAX_EVIDENCE).default([]),
    block: z.boolean().optional(),
    exitGroup: z.boolean().optional(),
  })
  .refine((v) => v.targetType !== 'group' || !!v.chatId, { message: 'chatId is required for a group report', path: ['chatId'] })
  .refine((v) => v.targetType !== 'message' || !!v.chatId, { message: 'chatId is required for a message report', path: ['chatId'] });

/** Web deletion page forms */
export const webDeleteRequestSchema = z.object({ email });
export const webDeleteConfirmSchema = z.object({ email, code: otpCode });
