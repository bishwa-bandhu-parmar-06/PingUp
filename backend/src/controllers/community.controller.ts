import type { Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import * as cm from '../services/community.service.js';
import { parse } from '../validators/common.js';
import { communityMembersSchema, createCommunitySchema, linkGroupsSchema, newCommunityGroupSchema, updateCommunitySchema } from '../validators/communities.js';
import { inviteCodeParam, joinSchema } from '../validators/groups.js';
import { idParam } from './users.controller.js';

/** Communities (structure only; their groups' messages stay end-to-end encrypted). */
export const communitiesController = (ctx: AppContext) => ({
  list: async (req: Request, res: Response) => res.json(await cm.listMyCommunities(ctx, me(req))),
  create: async (req: Request, res: Response) => res.status(201).json(await cm.createCommunity(ctx, me(req), parse(createCommunitySchema, req.body))),
  info: async (req: Request, res: Response) => res.json(await cm.communityInfo(ctx, me(req), idParam(req))),
  update: async (req: Request, res: Response) => res.json(await cm.updateCommunity(ctx, me(req), idParam(req), parse(updateCommunitySchema, req.body))),
  deactivate: async (req: Request, res: Response) => res.json(await cm.deactivateCommunity(ctx, me(req), idParam(req))),
  members: async (req: Request, res: Response) => res.json(await cm.communityMembers(ctx, me(req), idParam(req))),
  addMembers: async (req: Request, res: Response) => res.json(await cm.addCommunityMembers(ctx, me(req), idParam(req), parse(communityMembersSchema, req.body).userIds)),
  removeMember: async (req: Request, res: Response) => {
    await cm.removeCommunityMember(ctx, me(req), idParam(req), idParam(req, 'userId'));
    res.status(204).end();
  },
  promote: async (req: Request, res: Response) => res.json(await cm.setCommunityAdmin(ctx, me(req), idParam(req), idParam(req, 'userId'), true)),
  demote: async (req: Request, res: Response) => res.json(await cm.setCommunityAdmin(ctx, me(req), idParam(req), idParam(req, 'userId'), false)),
  rotateInvite: async (req: Request, res: Response) => res.json(await cm.rotateCommunityInvite(ctx, me(req), idParam(req))),
  exit: async (req: Request, res: Response) => res.json(await cm.leaveCommunity(ctx, me(req), idParam(req))),
  link: async (req: Request, res: Response) => res.json(await cm.linkGroups(ctx, me(req), idParam(req), parse(linkGroupsSchema, req.body).chatIds)),
  newGroup: async (req: Request, res: Response) => res.status(201).json(await cm.createCommunityGroup(ctx, me(req), idParam(req), parse(newCommunityGroupSchema, req.body))),
  unlink: async (req: Request, res: Response) => res.json(await cm.unlinkGroup(ctx, me(req), idParam(req), idParam(req, 'chatId'))),
  joinGroup: async (req: Request, res: Response) => res.json(await cm.joinCommunityGroup(ctx, me(req), idParam(req), idParam(req, 'chatId'))),
  preview: async (req: Request, res: Response) => res.json(await cm.communityInvitePreview(ctx, me(req), parse(inviteCodeParam, req.params.code))),
  join: async (req: Request, res: Response) => res.json(await cm.joinCommunityByInvite(ctx, me(req), parse(joinSchema, req.body).code)),
});
