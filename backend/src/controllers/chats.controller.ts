import type { Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { me } from '../middleware/auth.js';
import * as chats from '../services/chat.service.js';
import * as msgs from '../services/message.service.js';
import { markMediaDownloaded } from '../services/mediaLifecycle.service.js';
import {
  cancelSendsSchema, mediaDownloadedSchema, chatActionSchema, clearSchema, deleteChatQuerySchema, deleteSchema, deliveredSchema, directSchema, disappearingSchema, editSchema, forwardSchema, hideSchema, reactSchema,
  sendMessageSchema, starSchema, syncSchema, voteSchema,
} from '../validators/chats.js';
import { paging, parse, uuid } from '../validators/common.js';
import { idParam } from './users.controller.js';

export const chatsController = (ctx: AppContext) => ({
  list: async (req: Request, res: Response) => res.json({ chats: await chats.listChats(ctx, me(req)) }),
  get: async (req: Request, res: Response) => res.json(await chats.getChat(ctx, me(req), idParam(req))),
  /** "Message yourself" */
  openSelf: async (req: Request, res: Response) => {
    const chatId = await chats.getOrCreateSelf(ctx, me(req));
    res.json(await chats.getChat(ctx, me(req), chatId));
  },
  /** "I saved these files on my phone" → the cloud copies can be cleaned up once everyone has them */
  mediaDownloaded: async (req: Request, res: Response) => res.json(await markMediaDownloaded(ctx, me(req), parse(mediaDownloadedSchema, req.body).messageIds)),
  openDirect: async (req: Request, res: Response) => {
    const chatId = await chats.getOrCreateDirect(ctx, me(req), parse(directSchema, req.body).userId);
    res.json(await chats.getChat(ctx, me(req), chatId));
  },
  /** Multi-select: pin / mute / archive / read / unread / favorite … */
  actions: async (req: Request, res: Response) => {
    const b = parse(chatActionSchema, req.body);
    res.json({ chats: await chats.applyChatAction(ctx, me(req), b.chatIds, b.action, b.muteSeconds) });
  },
  messages: async (req: Request, res: Response) => {
    const q = parse(paging, req.query);
    res.json(await msgs.listMessages(ctx, me(req), idParam(req), q.before, q.limit));
  },
  /** REST fallback for sending (the app normally uses the socket `message:send`). */
  send: async (req: Request, res: Response) => {
    const b = parse(sendMessageSchema, { ...req.body, chatId: req.params.id });
    const r = await msgs.sendMessage(ctx, me(req), b);
    res.status(r.duplicate ? 200 : 201).json(r);
  },
  read: async (req: Request, res: Response) => {
    const upTo = req.body?.upToMessageId ? parse(uuid, req.body.upToMessageId) : undefined;
    res.json(await msgs.markRead(ctx, me(req), idParam(req), upTo));
  },
  clear: async (req: Request, res: Response) => {
    await chats.clearChat(ctx, me(req), idParam(req), parse(clearSchema, req.body ?? {}).keepStarred);
    res.status(204).end();
  },
  remove: async (req: Request, res: Response) => {
    await chats.deleteChat(ctx, me(req), idParam(req), parse(deleteChatQuerySchema, req.query).ago);
    res.status(204).end();
  },
  disappearing: async (req: Request, res: Response) => res.json(await chats.setDisappearing(ctx, me(req), idParam(req), parse(disappearingSchema, req.body).seconds)),

  /* messages */
  starred: async (req: Request, res: Response) => res.json({ messages: await msgs.listStarred(ctx, me(req)) }),
  delivered: async (req: Request, res: Response) => res.json(await msgs.markDelivered(ctx, me(req), parse(deliveredSchema, req.body).messageIds)),
  forward: async (req: Request, res: Response) => {
    const b = parse(forwardSchema, req.body);
    res.status(201).json({ messages: await msgs.forward(ctx, me(req), b.messageIds, b.chatIds) });
  },
  cancel: async (req: Request, res: Response) => res.json(await msgs.cancelSends(ctx, me(req), parse(cancelSendsSchema, req.body).clientMessageIds)),
  hide: async (req: Request, res: Response) => res.json(await msgs.deleteForMe(ctx, me(req), parse(hideSchema, req.body).messageIds)),
  edit: async (req: Request, res: Response) => res.json(await msgs.editMessage(ctx, me(req), idParam(req), parse(editSchema, req.body).text)),
  deleteMessage: async (req: Request, res: Response) => {
    const { forEveryone } = parse(deleteSchema, { forEveryone: req.query.forEveryone === 'true' || req.body?.forEveryone === true });
    if (forEveryone) await msgs.deleteForEveryone(ctx, me(req), idParam(req));
    else await msgs.deleteForMe(ctx, me(req), [idParam(req)]);
    res.status(204).end();
  },
  react: async (req: Request, res: Response) => res.json(await msgs.react(ctx, me(req), idParam(req), parse(reactSchema, req.body).emoji)),
  star: async (req: Request, res: Response) => res.json(await msgs.setStar(ctx, me(req), idParam(req), parse(starSchema, req.body).starred)),
  vote: async (req: Request, res: Response) => res.json(await msgs.vote(ctx, me(req), idParam(req), parse(voteSchema, req.body).optionIds)),
  sync: async (req: Request, res: Response) => res.json(await msgs.sync(ctx, me(req), parse(syncSchema, req.query).since)),
});
