import { z } from 'zod';
import { LIMITS, cleanText, requiredText, uuidList } from './common.js';

/** Most groups a community can link (the announcement group not counted). */
export const MAX_COMMUNITY_GROUPS = 50;

const avatar = z.url({ protocol: /^https?$/ }).max(2048);

export const createCommunitySchema = z.object({
  name: requiredText(LIMITS.groupName),
  description: cleanText(LIMITS.groupDescription, { multiline: true }).optional(),
  avatarUrl: avatar.optional(),
  // existing groups (I admin) to link right away
  groupIds: z.array(z.uuid()).max(MAX_COMMUNITY_GROUPS).transform((a) => [...new Set(a)]).optional(),
});

export const updateCommunitySchema = z
  .object({
    name: requiredText(LIMITS.groupName).optional(),
    description: z.union([cleanText(LIMITS.groupDescription, { multiline: true }), z.literal('')]).optional(),
    avatarUrl: avatar.nullable().optional(),
    adminOnlyAddGroups: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const linkGroupsSchema = z.object({ chatIds: uuidList(MAX_COMMUNITY_GROUPS) });

export const newCommunityGroupSchema = z.object({
  title: requiredText(LIMITS.groupName),
  description: cleanText(LIMITS.groupDescription, { multiline: true }).optional(),
  // empty: the group starts with just me, members join from the community
  memberIds: z.array(z.uuid()).max(255).transform((a) => [...new Set(a)]).optional(),
  approvalRequired: z.boolean().optional(),
});

export const communityMembersSchema = z.object({ userIds: uuidList(255) });
