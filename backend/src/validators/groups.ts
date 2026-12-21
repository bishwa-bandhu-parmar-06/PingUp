import { z } from 'zod';
import { LIMITS, cleanText, requiredText, uuid, uuidList } from './common.js';

const permissions = z.object({
  adminOnlyAdd: z.boolean().optional(),
  adminOnlyInvite: z.boolean().optional(),
  approvalRequired: z.boolean().optional(),
  adminOnlyMessages: z.boolean().optional(),
  adminOnlyEdit: z.boolean().optional(),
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
export const memberParam = z.object({ id: uuid, userId: uuid });
export const answerRequestSchema = z.object({ approve: z.boolean() });
export const memberTagSchema = z.object({ tag: z.union([requiredText(30), z.literal('')]) });
export const inviteCodeParam = z.string().regex(/^[A-Za-z0-9]{6,24}$/, 'Invalid invite code');
