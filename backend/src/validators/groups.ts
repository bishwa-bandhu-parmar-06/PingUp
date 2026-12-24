import { z } from 'zod';
import { LIMITS, cleanText, requiredText, uuid, uuidList } from './common.js';

/** Group slow mode choices: off, 10 s, 30 s, 1 min, 5 min, 15 min, 1 h */
export const SLOW_MODE_SECONDS = [0, 10, 30, 60, 300, 900, 3600] as const;

const permissions = z.object({
  adminOnlyAdd: z.boolean().optional(),
  adminOnlyInvite: z.boolean().optional(),
  approvalRequired: z.boolean().optional(),
  adminOnlyMessages: z.boolean().optional(),
  adminOnlyEdit: z.boolean().optional(),
  slowModeSeconds: z.literal([...SLOW_MODE_SECONDS]).optional(),
});

export const createGroupSchema = z.object({
  // optional like WhatsApp: an unnamed group shows its members' names
  title: z.union([requiredText(LIMITS.groupName), z.literal('')]).optional(),
  disappearingSeconds: z.number().int().optional(),
  permissions: permissions.optional(),
  description: cleanText(LIMITS.groupDescription, { multiline: true }).optional(),
  avatarUrl: z.url({ protocol: /^https?$/ }).max(2048).optional(),
  memberIds: uuidList(255),
});

export const updateGroupSchema = z
  .object({
    title: requiredText(LIMITS.groupName).optional(),
    description: z.union([cleanText(LIMITS.groupDescription, { multiline: true }), z.literal('')]).optional(),
    avatarUrl: z.url({ protocol: /^https?$/ }).max(2048).nullable().optional(),
  })
  .extend(permissions.shape)
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const addMembersSchema = z.object({ userIds: uuidList(255) });
export const joinSchema = z.object({ code: z.string().regex(/^[A-Za-z0-9]{6,24}$/, 'Invalid invite code') });
export const answerRequestSchema = z.object({ approve: z.boolean() });
export const memberTagSchema = z.object({
  // 30 characters; an emoji counts as one, not as its two UTF-16 units
  tag: z.union([requiredText(60).refine((t) => [...t].length <= 30, 'Use up to 30 characters'), z.literal('')]),
  // an admin labelling someone else (left out: my own label)
  userId: uuid.optional(),
});
export const memberRoleSchema = z.object({ role: z.enum(['member', 'admin', 'moderator']) });
export const inviteCodeParam = z.string().regex(/^[A-Za-z0-9]{6,24}$/, 'Invalid invite code');
