import type { Server, Socket } from 'socket.io';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { deleteCallHistory, type CallManager } from '../services/call.service.js';
import type { GroupCallManager } from '../services/groupcall.service.js';
import * as msgs from '../services/message.service.js';
import { markMediaDownloaded } from '../services/mediaLifecycle.service.js';
import { replayDeliveries } from '../services/delivery.service.js';
import { ackPending, markRelayMediaDownloaded, pushWaiting, relaySend } from '../services/relay.service.js';
import { isAccessLive, verifyAccess } from '../services/token.service.js';
import { broadcastPresence } from '../services/user.service.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { addPeopleSchema, callIdSchema, holdSchema, callLogDeleteSchema, iceSchema, inviteSchema, mediaStateSchema, recordingStartSchema, screenShareSchema, sdpSchema, gcallStartSchema, roomSchema, gcallAddSchema, gcallSignalSchema, gcallMediaSchema, linkJoinSchema, admitSchema, gcallReactSchema, gcallHandSchema, gcallMutePeerSchema, gcallChatSchema, gcallHoldSchema, callReactSchema } from '../validators/calls.js';
import { deliveredSchema, mediaDownloadedSchema, readSchema, relayAckSchema, relayMediaSchema, relaySendSchema, sendMessageSchema, syncSchema, typingSchema } from '../validators/chats.js';
import { parse } from '../validators/common.js';

interface SocketData { userId: string; deviceId: string; caps?: string[] }
/** What this app version understands beyond the first release. */
const capsSchema = z.array(z.string().regex(/^[a-z0-9_]{1,32}$/)).max(16);
type Ack = (res: { ok: true; data?: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } }) => void;

const appStateSchema = z.object({ background: z.boolean() });
const PUSH_AFTER_DROP_MS = 2_000;

/** Token bucket per socket: `rate` events/second with bursts up to `burst`. */
class Bucket {
  private tokens: number;
  private last = Date.now();
  constructor(private rate: number, private burst: number) { this.tokens = burst; }
  take() {
    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** Socket.io server: JWT handshake, user and session rooms, presence, and zod-validated events answered with an
 *  ack. */
export function registerSockets(io: Server, ctx: AppContext, calls: CallManager, groupCalls?: GroupCallManager) {
  const m = ctx.config.rateLimitMultiplier;

  io.use(async (socket, next) => {
    try {
      const raw = (socket.handshake.auth as { token?: unknown })?.token;
      const token = typeof raw === 'string' ? raw.replace(/^Bearer\s+/i, '') : undefined;
      if (!token) return next(Object.assign(new Error('unauthorized'), { data: { code: 'unauthorized' } }));
      const claims = verifyAccess(ctx, token);
      if (!(await isAccessLive(ctx, claims))) return next(Object.assign(new Error('session_revoked'), { data: { code: 'session_revoked' } }));
      const caps = capsSchema.safeParse((socket.handshake.auth as { caps?: unknown }).caps);
      (socket.data as SocketData) = { userId: claims.sub, deviceId: claims.did, caps: caps.success ? caps.data : [] };
      next();
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'unauthorized';
      next(Object.assign(new Error(code), { data: { code } }));
    }
  });

  io.on('connection', (socket: Socket) => {
    const { userId, deviceId, caps } = socket.data as SocketData;
    void socket.join([`user:${userId}`, `session:${deviceId}`]);
    // the app's state at connect (newer apps send it in the handshake); unknown = background until app:state
    const bg = (socket.handshake.auth as { background?: unknown })?.background;
    if (ctx.presence.add(userId, socket.id, { background: typeof bg === 'boolean' ? bg : undefined, deviceId }) === 1) void broadcastPresence(ctx, userId, true).catch(() => {});
    // back after a network switch during a live call: it isn't hung up
    calls.onUserOnline(userId);
    // opened from a call notification (or just reconnected) while still ringing: ring again
    calls.redeliver(userId);
    groupCalls?.redeliver(userId);
    // in a group call: this phone must rejoin it soon (a restarted app has no call and never will)
    groupCalls?.onUserOnline(userId);
    // ✓✓ for messages whose push reached the other phone while I was away
    void replayDeliveries(ctx, userId).catch((err: Error) => logger.warn('delivery replay failed', { err: err.message }));

    const bucket = new Bucket(20 * m, 60 * m); // 20 events/s, bursts of 60
    const typingBucket = new Bucket(3 * m, 10 * m);
    // call SDP + trickled ICE: a group joiner sends offers and many candidates at once; a lost one = no call
    const signalBucket = new Bucket(100 * m, 300 * m);
    const sig = { bucket: signalBucket };

    /** Wrap a handler: rate-limit, validate, run, ack. Errors never crash the socket. */
    const on = <S extends z.ZodType>(event: string, schema: S | null, fn: (data: z.infer<S>) => Promise<unknown> | unknown, opts: { bucket?: Bucket } = {}) => {
      socket.on(event, async (payload: unknown, maybeAck?: unknown) => {
        const ack: Ack | undefined = typeof maybeAck === 'function' ? (maybeAck as Ack) : typeof payload === 'function' ? (payload as Ack) : undefined;
        if (!(opts.bucket ?? bucket).take()) {
          ack?.({ ok: false, error: { code: 'rate_limited', message: 'Slow down a little' } });
          return;
        }
        try {
          const data = schema ? parse(schema, payload) : (undefined as z.infer<S>);
          const result = await fn(data);
          ack?.({ ok: true, data: result });
        } catch (err) {
          if (err instanceof AppError) ack?.({ ok: false, error: err.toJSON() });
          else {
            logger.error('socket handler failed', { event, err: (err as Error).message });
            ack?.({ ok: false, error: { code: 'internal', message: 'Something went wrong' } });
          }
        }
      });
    };

    /* messaging */
    on('message:send', sendMessageSchema, (d) => msgs.sendMessage(ctx, userId, d));
    /* delivery acks arrive one per incoming message: coalesce them per socket (40 ms) into one batch */
    const pendingDelivered = new Set<string>();
    let deliveredTimer: NodeJS.Timeout | undefined;
    const flushDelivered = () => {
      deliveredTimer = undefined;
      const ids = [...pendingDelivered];
      pendingDelivered.clear();
      for (let i = 0; i < ids.length; i += 500) {
        void msgs.markDelivered(ctx, userId, ids.slice(i, i + 500)).catch((err) => logger.warn('markDelivered failed', { err: (err as Error).message }));
      }
    };
    on('message:delivered', deliveredSchema, (d) => {
      for (const id of d.messageIds) pendingDelivered.add(id);
      deliveredTimer ??= setTimeout(flushDelivered, 40);
      return { queued: d.messageIds.length };
    });
    on('message:read', readSchema, (d) => msgs.markRead(ctx, userId, d.chatId, d.upToMessageId));
    on('sync', syncSchema, (d) => msgs.sync(ctx, userId, d.since));
    on('typing', typingSchema, async (d) => {
      const audience = await msgs.typingAllowed(ctx, userId, d.chatId);
      ctx.realtime.toUsers(audience, 'typing', { chatId: d.chatId, userId, isTyping: d.isTyping });
    }, { bucket: typingBucket });
    on('heartbeat', null, () => ({ serverTime: new Date().toISOString() }));
    // in the background Android may pause the app: messages and calls then also go by push
    on('app:state', appStateSchema, (d) => {
      ctx.presence.setBackground(socket.id, d.background);
      return { background: d.background };
    });
    /* end-to-end encrypted relay: opaque envelopes in, ACK → deleted from the server */
    on('relay:send', relaySendSchema, (d) => relaySend(ctx, userId, d).catch((err: unknown) => {
      // apps that don't know slow_mode delete the message on it; on rate_limited they keep it for a retry
      if (err instanceof AppError && err.code === 'slow_mode' && !caps?.includes('slow_mode')) throw new AppError(err.status, 'rate_limited', err.message, err.details);
      throw err;
    }));
    on('message:ack', relayAckSchema, (d) => ackPending(ctx, userId, d.ids));
    on('relay:media-downloaded', relayMediaSchema, (d) => markRelayMediaDownloaded(ctx, userId, d.keys));

    /* calls */
    on('call:invite', inviteSchema, (d) => calls.invite(userId, d.toUserId, d.media));
    on('call:ringing', callIdSchema, (d) => calls.ringing(userId, d.callId));
    on('call:accept', callIdSchema, (d) => calls.accept(userId, d.callId));
    on('call:decline', callIdSchema, (d) => calls.decline(userId, d.callId));
    on('call:end', callIdSchema, (d) => calls.end(userId, d.callId));
    on('call:hold', holdSchema, (d) => calls.hold(userId, d.callId, d.held));
    on('call:offer', sdpSchema, (d) => calls.relay(userId, d.callId, 'call:offer', { sdp: d.sdp }), sig);
    on('call:answer', sdpSchema, (d) => calls.relay(userId, d.callId, 'call:answer', { sdp: d.sdp }), sig);
    on('call:ice-candidate', iceSchema, (d) => calls.relay(userId, d.callId, 'call:ice-candidate', { candidate: d.candidate }), sig);
    on('call:screen-share-start', screenShareSchema, (d) => calls.screenShare(userId, d.callId, true));
    on('call:screen-share-stop', screenShareSchema, (d) => calls.screenShare(userId, d.callId, false));
    on('call:recording-start', recordingStartSchema, (d) => calls.recordingStart(userId, d.callId, d.mode));
    on('call:recording-stop', screenShareSchema, (d) => calls.recordingStop(userId, d.callId));
    on('call:recording-decline', screenShareSchema, (d) => calls.recordingDecline(userId, d.callId));
    on('call:media-state', mediaStateSchema, (d) => calls.mediaState(userId, d.callId, d));
    on('call:react', callReactSchema, (d) => calls.react(userId, d.callId, d.emoji));
    on('call:log-delete', callLogDeleteSchema, (d) => deleteCallHistory(ctx, userId, d.callIds));
    on('call:merge', callIdSchema, (d) => {
      if (!groupCalls) throw new AppError(503, 'unavailable', 'Merging calls isn’t available right now');
      return calls.mergeIntoGroup(userId, d.callId, groupCalls);
    });
    on('call:add-people', addPeopleSchema, (d) => {
      if (!groupCalls) throw new AppError(503, 'unavailable', 'Adding people isn’t available right now');
      return calls.addPeople(userId, d.callId, d.userIds, groupCalls);
    });
    /* group calls (mesh, up to 4) + call links */
    if (groupCalls) {
      const g = groupCalls;
      on('gcall:start', gcallStartSchema, (d) => g.start(userId, d));
      on('gcall:ringing', roomSchema, (d) => g.ringing(userId, d.roomId));
      on('gcall:accept', roomSchema, (d) => g.accept(userId, d.roomId));
      on('gcall:decline', roomSchema, (d) => g.decline(userId, d.roomId));
      on('gcall:leave', roomSchema, (d) => g.leave(userId, d.roomId));
      on('gcall:rejoin', roomSchema, (d) => g.rejoin(userId, d.roomId));
      on('gcall:add', gcallAddSchema, (d) => g.add(userId, d.roomId, d.userIds));
      on('gcall:signal', gcallSignalSchema, (d) => g.signal(userId, d), sig);
      on('gcall:media', gcallMediaSchema, (d) => g.media(userId, d));
      on('gcall:react', gcallReactSchema, (d) => g.react(userId, d));
      on('gcall:hand', gcallHandSchema, (d) => g.hand(userId, d));
      on('gcall:mute-peer', gcallMutePeerSchema, (d) => g.mutePeer(userId, d));
      on('gcall:chat-call', gcallChatSchema, (d) => g.chatCall(userId, d.chatId));
      on('gcall:join-chat', roomSchema, (d) => g.joinChat(userId, d.roomId));
      on('gcall:hold', gcallHoldSchema, (d) => g.hold(userId, d.roomId, d.held, !!d.external));
      on('gcall:link-preview', linkJoinSchema, (d) => g.linkPreview(userId, d.code));
      on('gcall:link-join', linkJoinSchema, (d) => g.joinLink(userId, d.code));
      on('gcall:admit', admitSchema, (d) => g.admit(userId, d.roomId, d.userId, d.allow));
    }
    /* media: "saved on my phone" → cloud copy can go once everyone has it */
    on('media:downloaded', mediaDownloadedSchema, (d) => markMediaDownloaded(ctx, userId, d.messageIds));

    socket.on('disconnect', () => {
      if (deliveredTimer) {
        clearTimeout(deliveredTimer);
        flushDelivered();
      }
      if (ctx.presence.remove(userId, socket.id) === 0) {
        void broadcastPresence(ctx, userId, false).catch(() => {});
        void calls.onUserOffline(userId);
        void groupCalls?.onUserOffline(userId);
        // messages sent into a connection that was already dead (after a moment: a quick reconnect needs no alert)
        setTimeout(() => void pushWaiting(ctx, [userId]), PUSH_AFTER_DROP_MS).unref();
      }
    });
  });
}
