import type { Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import * as users from '../services/user.service.js';
import { parse, uuid } from '../validators/common.js';
import { contactSyncSchema, lookupNumberSchema, lookupSchema, pushTokenSchema, searchSchema, settingsSchema, updateProfileSchema } from '../validators/users.js';

export const idParam = (req: Request, name = 'id') => parse(uuid, req.params[name]);

export const usersController = (ctx: AppContext) => ({
  me: async (req: Request, res: Response) => res.json(await users.getMe(ctx, me(req))),
  updateMe: async (req: Request, res: Response) => res.json(await users.updateProfile(ctx, me(req), parse(updateProfileSchema, req.body))),
  privacy: async (req: Request, res: Response) => res.json(await users.getPrivacy(ctx, me(req))),
  settings: async (req: Request, res: Response) => res.json(await users.updateSettings(ctx, me(req), parse(settingsSchema, req.body))),
  pushToken: async (req: Request, res: Response) => {
    const b = parse(pushTokenSchema, req.body);
    await users.setPushToken(ctx, me(req), req.auth!.deviceId, b.token);
    res.status(204).end();
  },
  search: async (req: Request, res: Response) => {
    const q = parse(searchSchema, req.query);
    res.json({ users: await users.searchUsers(ctx, me(req), q.q, q.limit) });
  },
  syncContacts: async (req: Request, res: Response) =>
    res.json({ matches: await users.syncContacts(ctx, me(req), parse(contactSyncSchema, req.body).hashes) }),
  lookup: async (req: Request, res: Response) => res.json({ matches: await users.lookupMobiles(ctx, me(req), parse(lookupSchema, req.body).mobiles) }),
  lookupNumber: async (req: Request, res: Response) => res.json(await users.lookupNumber(ctx, me(req), parse(lookupNumberSchema, req.body).mobile)),
  profile: async (req: Request, res: Response) => res.json(await users.getProfile(ctx, me(req), idParam(req))),
  blocked: async (req: Request, res: Response) => res.json({ users: await users.listBlocked(ctx, me(req)) }),
  block: async (req: Request, res: Response) => {
    await users.block(ctx, me(req), idParam(req));
    res.status(204).end();
  },
  unblock: async (req: Request, res: Response) => {
    await users.unblock(ctx, me(req), idParam(req));
    res.status(204).end();
  },
  aboutHistory: async (req: Request, res: Response) => res.json({ items: await users.listAboutHistory(ctx, me(req)) }),
  deleteAbout: async (req: Request, res: Response) => {
    await users.deleteAboutHistory(ctx, me(req), idParam(req));
    res.status(204).end();
  },
  clearAbout: async (req: Request, res: Response) => {
    await users.clearAboutHistory(ctx, me(req));
    res.status(204).end();
  },
});
