import type { NextFunction, Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import * as calls from '../services/call.service.js';
import * as events from '../services/callevent.service.js';
import * as groups from '../services/group.service.js';
import { iceServersFor } from '../services/ice.service.js';
import { checkLocalUpload, createUploadUrl, storeLocalUpload } from '../services/media.service.js';
import * as status from '../services/status.service.js';
import { callEventSchema, createLinkSchema, linkCode, rsvpSchema, updateLinkSchema, uploadSchema } from '../validators/calls.js';
import { badRequest } from '../utils/errors.js';
import { parse } from '../validators/common.js';
import { addMembersSchema, answerRequestSchema, createGroupSchema, inviteCodeParam, joinSchema, memberRoleSchema, memberTagSchema, updateGroupSchema } from '../validators/groups.js';
import { audienceSchema, closeFriendsSchema, postStatusSchema, rescheduleStatusSchema, scheduleStatusSchema, statusReactSchema, statusReplySchema } from '../validators/status.js';
import { idParam } from './users.controller.js';

const localKey = (req: Request) => ([] as string[]).concat((req.params as Record<string, string | string[]>).key ?? []).join('/');

/** Groups, status updates, calls and media — the "social" surface of the API. */
export const groupsController = (ctx: AppContext) => ({
  create: async (req: Request, res: Response) => res.status(201).json(await groups.createGroup(ctx, me(req), parse(createGroupSchema, req.body))),
  info: async (req: Request, res: Response) => res.json(await groups.groupInfo(ctx, me(req), idParam(req))),
  update: async (req: Request, res: Response) => res.json(await groups.updateGroup(ctx, me(req), idParam(req), parse(updateGroupSchema, req.body))),
  addMembers: async (req: Request, res: Response) => res.json(await groups.addMembers(ctx, me(req), idParam(req), parse(addMembersSchema, req.body).userIds)),
  removeMember: async (req: Request, res: Response) => {
    await groups.removeMember(ctx, me(req), idParam(req), idParam(req, 'userId'));
    res.status(204).end();
  },
  promote: async (req: Request, res: Response) => {
    await groups.setAdmin(ctx, me(req), idParam(req), idParam(req, 'userId'), true);
    res.status(204).end();
  },
  demote: async (req: Request, res: Response) => {
    await groups.setAdmin(ctx, me(req), idParam(req), idParam(req, 'userId'), false);
    res.status(204).end();
  },
  rotateInvite: async (req: Request, res: Response) => res.json(await groups.rotateInvite(ctx, me(req), idParam(req))),
  join: async (req: Request, res: Response) => res.json(await groups.joinByInvite(ctx, me(req), parse(joinSchema, req.body).code)),
  exit: async (req: Request, res: Response) => res.json(await groups.exitGroup(ctx, me(req), idParam(req))),
  answerRequest: async (req: Request, res: Response) =>
    res.json(await groups.answerJoinRequest(ctx, me(req), idParam(req), idParam(req, 'userId'), parse(answerRequestSchema, req.body).approve)),
  tag: async (req: Request, res: Response) => {
    const body = parse(memberTagSchema, req.body);
    res.json(await groups.setMemberTag(ctx, me(req), idParam(req), body.tag, body.userId));
  },
  role: async (req: Request, res: Response) => res.json(await groups.setRole(ctx, me(req), idParam(req), idParam(req, 'userId'), parse(memberRoleSchema, req.body).role)),
  preview: async (req: Request, res: Response) => res.json(await groups.invitePreview(ctx, me(req), parse(inviteCodeParam, req.params.code))),
});

export const statusController = (ctx: AppContext) => ({
  feed: async (req: Request, res: Response) => res.json(await status.feed(ctx, me(req))),
  closeFriends: async (req: Request, res: Response) => res.json(await status.getCloseFriends(ctx, me(req))),
  setCloseFriends: async (req: Request, res: Response) => res.json(await status.setCloseFriends(ctx, me(req), parse(closeFriendsSchema, req.body).userIds)),
  post: async (req: Request, res: Response) => res.status(201).json(await status.postStatus(ctx, me(req), parse(postStatusSchema, req.body))),
  remove: async (req: Request, res: Response) => {
    await status.deleteStatus(ctx, me(req), idParam(req));
    res.status(204).end();
  },
  view: async (req: Request, res: Response) => {
    await status.viewStatus(ctx, me(req), idParam(req));
    res.status(204).end();
  },
  react: async (req: Request, res: Response) => res.json(await status.reactToStatus(ctx, me(req), idParam(req), parse(statusReactSchema, req.body).emoji)),
  reply: async (req: Request, res: Response) => res.status(201).json(await status.replyToStatus(ctx, me(req), idParam(req), parse(statusReplySchema, req.body))),
  viewers: async (req: Request, res: Response) => res.json({ viewers: await status.viewers(ctx, me(req), idParam(req)) }),
  mute: async (req: Request, res: Response) => res.json(await status.setStatusMute(ctx, me(req), idParam(req, 'userId'), true)),
  unmute: async (req: Request, res: Response) => res.json(await status.setStatusMute(ctx, me(req), idParam(req, 'userId'), false)),
  audience: async (req: Request, res: Response) => {
    const b = parse(audienceSchema, req.body);
    res.json(await status.setAudience(ctx, me(req), b.audience, { except: b.except ?? (b.audience === 'except' ? b.userIds : undefined), only: b.only ?? (b.audience === 'only' ? b.userIds : undefined) }));
  },
  getAudience: async (req: Request, res: Response) => res.json(await status.getAudience(ctx, me(req))),
  schedule: async (req: Request, res: Response) => res.status(201).json(await status.scheduleStatus(ctx, me(req), parse(scheduleStatusSchema, req.body))),
  scheduled: async (req: Request, res: Response) => res.json({ scheduled: await status.listScheduled(ctx, me(req)) }),
  reschedule: async (req: Request, res: Response) => res.json(await status.reschedule(ctx, me(req), idParam(req), parse(rescheduleStatusSchema, req.body).publishAt)),
  cancelScheduled: async (req: Request, res: Response) => {
    await status.cancelScheduled(ctx, me(req), idParam(req));
    res.status(204).end();
  },
});

export const callsController = (ctx: AppContext) => ({
  history: async (req: Request, res: Response) => res.json({ calls: await calls.callHistory(ctx, me(req)) }),
  current: async (req: Request, res: Response) => {
    const all = ctx.calls?.all(me(req)) ?? [];
    const g = ctx.groupCalls?.current(me(req)) ?? null;
    // moved into this room by "Add participant" (roomId = the old call id): what call:to-group said, which may be lost
    const moved = g?.state === 'joined' ? ctx.calls?.movedTo(me(req)) : null;
    // ringing: the gcall:incoming payload, so a cold-started phone can show the ring screen again
    const incoming = g?.state === 'ringing' ? await ctx.groupCalls?.incomingFor(me(req)) : null;
    const group = g && moved?.callId === g.roomId ? { ...g, callId: moved.callId, toGroup: moved } : g && incoming ? { ...g, incoming } : g;
    // `calls` only with call waiting / hold (two calls), so older phones see the same answer as before
    res.json({ direct: ctx.calls?.current(me(req)) ?? null, group, ...(all.length > 1 ? { calls: all } : {}) });
  },
  /** WebRTC ICE servers: STUN + the optional TURN relay (credentials only go to signed-in users) */
  iceServers: async (req: Request, res: Response) => {
    const r = iceServersFor(ctx.config.ice, me(req));
    res.setHeader('Cache-Control', `private, max-age=${r.ttlSeconds}`);
    res.json(r);
  },
  clear: async (req: Request, res: Response) => {
    await calls.clearCallHistory(ctx, me(req));
    res.status(204).end();
  },
  createLink: async (req: Request, res: Response) => {
    const d = parse(createLinkSchema, req.body ?? {});
    res.status(201).json(await events.createCallLink(ctx, me(req), d.media, d.requireApproval));
  },
  updateLink: async (req: Request, res: Response) => res.json(await events.updateCallLink(ctx, me(req), parse(linkCode, req.params.code), parse(updateLinkSchema, req.body ?? {}))),
  events: async (req: Request, res: Response) => res.json({ events: await events.listCallEvents(ctx, me(req), req.query.past === '1') }),
  event: async (req: Request, res: Response) => res.json(await events.getCallEvent(ctx, me(req), idParam(req))),
  createEvent: async (req: Request, res: Response) => res.status(201).json(await events.createCallEvent(ctx, me(req), parse(callEventSchema, req.body))),
  updateEvent: async (req: Request, res: Response) => res.json(await events.updateCallEvent(ctx, me(req), idParam(req), parse(callEventSchema, req.body))),
  cancelEvent: async (req: Request, res: Response) => {
    await events.cancelCallEvent(ctx, me(req), idParam(req));
    res.status(204).end();
  },
  rsvp: async (req: Request, res: Response) => res.json(await events.rsvpCallEvent(ctx, me(req), idParam(req), parse(rsvpSchema, req.body).going)),
});

export const mediaController = (ctx: AppContext) => ({
  // origin = how this phone reached us (LAN IP in Expo Go), so local-dev media URLs work on the device
  uploadUrl: async (req: Request, res: Response) => res.json(await createUploadUrl(ctx, me(req), parse(uploadSchema, req.body), `${req.protocol}://${req.get('host')}`)),
  /** Refuses a bad, tampered or expired upload link before its body is read into memory. */
  localCheck: (req: Request, _res: Response, next: NextFunction) => {
    const { size } = checkLocalUpload(ctx, localKey(req), req.query as Record<string, unknown>, req.get('content-type'));
    if (Number(req.get('content-length') ?? 0) > size) throw badRequest('size_mismatch', 'File size doesn’t match the upload');
    next();
  },
  /** Local storage provider only (development): receives the bytes for a signed upload URL. */
  localPut: async (req: Request, res: Response) => {
    const key = localKey(req);
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    res.status(201).json(await storeLocalUpload(ctx, key, req.query as Record<string, unknown>, req.get('content-type'), body));
  },
});
