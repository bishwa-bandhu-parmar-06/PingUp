import { z } from 'zod';
import { badRequest } from '../utils/errors.js';
import { LIMITS, sanitizeText } from '../utils/text.js';

/** Parse with zod or throw a 400 `validation_failed` listing the offending fields. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const i of r.error.issues) fields[i.path.join('.') || '_'] ??= i.message;
  throw badRequest('validation_failed', 'Some fields are invalid', { fields });
}

export const uuid = z.uuid();
export const uuidList = (max: number) => z.array(z.uuid()).min(1).max(max).transform((a) => [...new Set(a)]);

/** Sanitised text field (after sanitising it must still be non-empty unless `optional`). */
export const cleanText = (max: number, opts: { multiline?: boolean } = {}) =>
  z.string().max(max * 4).transform((s) => sanitizeText(s, max, opts));
export const requiredText = (max: number, opts: { multiline?: boolean } = {}) =>
  cleanText(max, opts).refine((s) => s.length > 0, 'Required');

export const emoji = z
  .string()
  .min(1)
  .max(16)
  .refine((s) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) && !/[\p{L}\p{N}<>]/u.test(s.replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '')), 'Must be an emoji');

export const device = z
  .object({
    name: z.string().max(80).optional(),
    platform: z.enum(['ios', 'android', 'web', 'other']).optional(),
  })
  .optional();

export const paging = z.object({
  /** cursor: the oldest message id you have (exact, no gaps) — or an ISO time */
  before: z.union([z.uuid(), z.iso.datetime({ offset: true })]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export { LIMITS };
