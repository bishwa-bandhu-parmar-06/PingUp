import type { Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import * as keys from '../services/keys.service.js';
import * as relay from '../services/relay.service.js';
import { bundleSchema, bundlesSchema, identitiesSchema, relayAckSchema, relayMediaSchema, relayPendingSchema, relaySendSchema } from '../validators/chats.js';
import { parse } from '../validators/common.js';
import { idParam } from './users.controller.js';

/** Pre-key bundles (public keys only) and the encrypted store-and-forward relay. */
export const e2eeController = (ctx: AppContext) => ({
  uploadBundle: async (req: Request, res: Response) => res.json(await keys.uploadBundle(ctx, me(req), parse(bundleSchema, req.body))),
  /** pops one one-time pre-key */
  fetchBundle: async (req: Request, res: Response) => res.json(await keys.fetchBundle(ctx, me(req), idParam(req, 'userId'))),
  /** the same for up to 100 people at once */
  fetchBundles: async (req: Request, res: Response) => res.json(await keys.fetchBundles(ctx, me(req), parse(bundlesSchema, req.body).userIds)),
  count: async (req: Request, res: Response) => res.json(await keys.keyStatus(ctx, me(req))),
  identities: async (req: Request, res: Response) => res.json({ identities: await keys.identities(ctx, me(req), parse(identitiesSchema, req.body).userIds) }),

  /** REST fallback for `relay:send` */
  send: async (req: Request, res: Response) => res.json(await relay.relaySend(ctx, me(req), parse(relaySendSchema, req.body))),
  pending: async (req: Request, res: Response) => {
    const q = parse(relayPendingSchema, req.query);
    res.json(await relay.fetchPending(ctx, me(req), { afterSeq: q.after, limit: q.limit }));
  },
  ack: async (req: Request, res: Response) => res.json(await relay.ackPending(ctx, me(req), parse(relayAckSchema, req.body).ids)),
  mediaDownloaded: async (req: Request, res: Response) => res.json(await relay.markRelayMediaDownloaded(ctx, me(req), parse(relayMediaSchema, req.body).keys)),
});
