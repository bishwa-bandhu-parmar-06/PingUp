import type { Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import { acceptChat, broadcastReach } from '../services/chat.service.js';
import { animatedEmoji } from '../services/emoji.service.js';
import { fetchGifMedia, searchGifs } from '../services/gif.service.js';
import { cancelScheduledMessage, listScheduledMessages, scheduleMessage, sendScheduledNow } from '../services/scheduled.service.js';
import { parse } from '../validators/common.js';
import { broadcastReachSchema, gifSearchSchema, scheduledListSchema, scheduleSchema } from '../validators/extras.js';
import { idParam } from './users.controller.js';

/** Scheduled messages, GIF search proxy, message requests and broadcast reach. */
export const extrasController = (ctx: AppContext) => ({
  schedule: async (req: Request, res: Response) => res.status(201).json(await scheduleMessage(ctx, me(req), parse(scheduleSchema, req.body))),
  scheduled: async (req: Request, res: Response) => res.json({ scheduled: await listScheduledMessages(ctx, me(req), parse(scheduledListSchema, req.query).chatId) }),
  cancelScheduled: async (req: Request, res: Response) => res.json(await cancelScheduledMessage(ctx, me(req), idParam(req, 'id'))),
  sendNow: async (req: Request, res: Response) => res.json(await sendScheduledNow(ctx, me(req), idParam(req, 'id'))),

  gifConfig: (_req: Request, res: Response) => { res.json({ enabled: !!ctx.config.gifs, provider: ctx.config.gifs?.provider ?? null }); },
  gifSearch: async (req: Request, res: Response) => {
    const q = parse(gifSearchSchema, req.query);
    res.set('Cache-Control', 'private, max-age=600').json(await searchGifs(ctx, q));
  },
  gifMedia: async (req: Request, res: Response) => {
    const f = await fetchGifMedia(ctx, String(req.params.token ?? ''));
    res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' }).send(f.bytes);
  },

  animatedEmoji: async (req: Request, res: Response) => {
    const bytes = await animatedEmoji(String(req.params.code ?? ''));
    // never changes: each phone keeps it after the first view
    res.set({ 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=2592000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(bytes);
  },

  accept: async (req: Request, res: Response) => res.json(await acceptChat(ctx, me(req), idParam(req, 'id'))),
  broadcastReach: async (req: Request, res: Response) => res.json({ reachable: await broadcastReach(ctx, me(req), parse(broadcastReachSchema, req.body).userIds) }),
});
