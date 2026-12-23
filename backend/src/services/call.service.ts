import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { callParticipants, calls, users } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { getOrCreateDirect } from './chat.service.js';
import { MAX_CALL_PARTICIPANTS } from './groupcall.service.js';
import { blockedBetween, publicProfiles } from './user.service.js';

type Media = 'voice' | 'video';
interface LiveCall {
  id: string;
  callerId: string;
  calleeId: string;
  media: Media;
  state: 'ringing' | 'ongoing';
  /** the callee's phone stops ringing at this time */
  ringUntil: number;
  timer?: NodeJS.Timeout;
  answeredAt?: Date;
  /** who is sharing their screen right now */
  sharing?: string;
  /** consented recording: who records, how it started, and who has said no during this call */
  recording?: { by: string; mode: RecordingMode; startedAt: Date };
  declinedRecording?: Set<string>;
}
export type RecordingMode = 'manual' | 'auto';
/** The group call side of "Add participant" (GroupCallManager): a live 1-to-1 call becomes a room. */
export interface GroupAdopter {
  adoptOneToOne(c: { callId: string; hostId: string; peerId: string; media: Media; answeredAt: Date }, invitees: string[]): Promise<{ room: Record<string, unknown>; rung: string[] }>;
}

/**
 * 1-to-1 call signalling (WebRTC offer/answer/ICE are relayed, never inspected) + the call log.
 * Live call state is in memory (single instance); the DB keeps the history. For multiple instances,
 * move `live`/`byUser` to Redis and keep using `ctx.realtime` (which the Redis adapter fans out).
 */
/**
 * "Decline" on the call notification works with the phone locked and PingUp closed: the push carries a
 * token that can only decline that one call, for that one person (no sign-in needed, nothing else).
 */
export function declineToken(secret: string, callId: string, userId: string) {
  const mac = createHmac('sha256', `${secret}:call-decline`).update(`${callId}:${userId}`).digest('base64url');
  return `${Buffer.from(userId).toString('base64url')}.${mac}`;
}
export function verifyDeclineToken(secret: string, callId: string, token: string): string | null {
  const [u, mac] = String(token).split('.');
  if (!u || !mac) return null;
  const userId = Buffer.from(u, 'base64url').toString('utf8');
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
  const want = Buffer.from(declineToken(secret, callId, userId).split('.')[1]);
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got) ? userId : null;
}

export class CallManager {
  private live = new Map<string, LiveCall>();
  private byUser = new Map<string, string>();
  /** live-call participants whose connection dropped: hung up when this runs out (cancelled if they're back) */
  private graces = new Map<string, NodeJS.Timeout>();
  private clearGrace(userId: string) {
    const t = this.graces.get(userId);
    if (t) clearTimeout(t);
    this.graces.delete(userId);
  }
  constructor(private ctx: AppContext) {}

  /** set by the group call manager: someone in a group call is busy for 1-to-1 calls too */
  alsoBusy: (userId: string) => boolean = () => false;
  busy(userId: string) { return this.byUser.has(userId) || this.alsoBusy(userId); }
  activeCount() { return this.live.size; }

  private peerOf(call: LiveCall, me: string) {
    if (me === call.callerId) return call.calleeId;
    if (me === call.calleeId) return call.callerId;
    throw forbidden('not_in_call', 'You’re not part of this call');
  }
  private get(callId: string) {
    const c = this.live.get(callId);
    if (!c) throw new AppError(404, 'call_not_found', 'This call has already ended');
    return c;
  }
  private finish(call: LiveCall) {
    clearTimeout(call.timer);
    this.clearGrace(call.callerId);
    this.clearGrace(call.calleeId);
    this.live.delete(call.id);
    if (this.byUser.get(call.callerId) === call.id) this.byUser.delete(call.callerId);
    if (this.byUser.get(call.calleeId) === call.id) this.byUser.delete(call.calleeId);
  }

  async invite(me: string, toUserId: string, media: Media) {
    if (me === toUserId) throw badRequest('invalid_peer', 'You can’t call yourself');
    const [callee] = await this.ctx.db.select({ id: users.id }).from(users).where(eq(users.id, toUserId)).limit(1);
    if (!callee) throw notFound('User');
    // a block either way: the caller just can't reach them (don't reveal who blocked whom)
    if ((await blockedBetween(this.ctx.db, me, [toUserId])).has(toUserId)) throw forbidden('user_unavailable', 'This person can’t be called right now');
    // both called each other at the same moment: my phone is already ringing with their call
    const theirs = this.live.get(this.byUser.get(me) ?? '');
    if (theirs && theirs.state === 'ringing' && theirs.callerId === toUserId && theirs.calleeId === me) {
      throw conflict('incoming_call', 'They’re calling you right now — answer their call');
    }
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');

    const chatId = await getOrCreateDirect(this.ctx, me, toUserId);
    const now = new Date();
    const calleeBusy = this.busy(toUserId);
    const [row] = await this.ctx.db.insert(calls).values({ callerId: me, chatId, media, state: calleeBusy ? 'busy' : 'ringing', startedAt: now, endedAt: calleeBusy ? now : null }).returning();
    await this.ctx.db.insert(callParticipants).values([
      { callId: row.id, userId: me, joinedAt: now },
      { callId: row.id, userId: toUserId },
    ]);
    // another call may have started for either of us during those writes
    const iAmBusy = this.busy(me);
    const nowBusy = calleeBusy || this.busy(toUserId);
    if (!calleeBusy && (iAmBusy || nowBusy)) {
      await this.ctx.db.update(calls).set({ state: iAmBusy ? 'cancelled' : 'busy', endedAt: now }).where(eq(calls.id, row.id));
    }
    if (iAmBusy) throw conflict('already_in_call', 'You’re already on a call');
    if (nowBusy) {
      this.ctx.realtime.toUser(toUserId, 'call:missed', { callId: row.id, from: me, media, reason: 'busy' });
      throw conflict('busy', 'On another call', { callId: row.id });
    }

    const call: LiveCall = { id: row.id, callerId: me, calleeId: toUserId, media, state: 'ringing', ringUntil: Date.now() + this.ctx.config.callRingTimeoutMs };
    call.timer = setTimeout(() => void this.timeout(call.id), this.ctx.config.callRingTimeoutMs);
    call.timer.unref?.();
    this.live.set(call.id, call);
    this.byUser.set(me, call.id);
    this.byUser.set(toUserId, call.id);

    const from = (await publicProfiles(this.ctx, toUserId, [me])).get(me);
    // `dt`: the backgrounded app's call notification can Decline with it (same token as the push)
    this.ctx.realtime.toUser(toUserId, 'call:incoming', { callId: call.id, chatId, media, from, dt: declineToken(this.ctx.config.jwt.accessSecret, call.id, toUserId) });
    if (!this.ctx.presence.isOnline(toUserId)) this.pushRing(call, chatId, from?.name);
    return { callId: call.id, chatId };
  }

  /** Ring a phone that isn't connected, for as long as the call still rings. */
  private pushRing(call: LiveCall, chatId: string, callerName?: string) {
    const ttlSeconds = Math.ceil((call.ringUntil - Date.now()) / 1000);
    if (ttlSeconds <= 0) return;
    void this.ctx.push.sendToUser(call.calleeId, {
      title: callerName ?? 'PingUp',
      body: `Incoming ${call.media} call`,
      data: { type: 'call', callId: call.id, chatId, media: call.media, callerId: call.callerId, dt: declineToken(this.ctx.config.jwt.accessSecret, call.id, call.calleeId) },
      ttlSeconds,
      collapseKey: `call:${call.id}`,
    });
  }

  /** The callee's connection dropped while ringing (it may have been dead for a while): ring by push instead. */
  private async pushRingLater(call: LiveCall) {
    const chatId = await getOrCreateDirect(this.ctx, call.callerId, call.calleeId);
    const from = (await publicProfiles(this.ctx, call.calleeId, [call.callerId])).get(call.callerId);
    if (this.live.get(call.id)?.state !== 'ringing' || this.ctx.presence.isOnline(call.calleeId)) return;
    this.pushRing(call, chatId, from?.name);
  }

  ringing(me: string, callId: string) {
    const call = this.get(callId);
    if (me !== call.calleeId) throw forbidden('not_in_call', 'You’re not part of this call');
    this.ctx.realtime.toUser(call.callerId, 'call:ringing', { callId });
  }

  async accept(me: string, callId: string) {
    const call = this.get(callId);
    if (me !== call.calleeId || call.state !== 'ringing') throw conflict('cannot_accept', 'This call can’t be answered');
    clearTimeout(call.timer);
    call.state = 'ongoing';
    call.answeredAt = new Date();
    await this.ctx.db.update(calls).set({ state: 'ongoing', answeredAt: call.answeredAt }).where(eq(calls.id, callId));
    await this.ctx.db.update(callParticipants).set({ joinedAt: call.answeredAt }).where(and(eq(callParticipants.callId, callId), eq(callParticipants.userId, me)));
    this.ctx.realtime.toUser(call.callerId, 'call:accepted', { callId });
    this.ctx.realtime.toUser(me, 'call:accepted', { callId, elsewhere: true }); // stop ringing on my other devices
  }

  async decline(me: string, callId: string) {
    const call = this.get(callId);
    if (me !== call.calleeId || call.state !== 'ringing') throw conflict('cannot_decline', 'This call can’t be declined');
    this.finish(call);
    await this.ctx.db.update(calls).set({ state: 'declined', endedAt: new Date() }).where(eq(calls.id, callId));
    this.ctx.realtime.toUser(call.callerId, 'call:declined', { callId });
    this.ctx.realtime.toUser(me, 'call:ended', { callId, reason: 'declined', durationSec: 0 });
  }

  async end(me: string, callId: string, reason = 'hangup') {
    const call = this.get(callId);
    const peer = this.peerOf(call, me);
    this.finish(call);
    const now = new Date();
    const ringing = call.state === 'ringing';
    const durationSec = call.answeredAt ? Math.round((now.getTime() - call.answeredAt.getTime()) / 1000) : 0;
    await this.ctx.db.update(calls).set({ state: ringing ? 'cancelled' : 'ended', endedAt: now }).where(eq(calls.id, callId));
    await this.ctx.db.update(callParticipants).set({ leftAt: now }).where(eq(callParticipants.callId, callId));
    const payload = { callId, reason: ringing ? 'cancelled' : reason, durationSec };
    this.ctx.realtime.toUser(peer, 'call:ended', payload);
    this.ctx.realtime.toUser(me, 'call:ended', payload);
    if (ringing && me === call.callerId) {
      this.ctx.realtime.toUser(peer, 'call:missed', { callId, from: me, media: call.media });
      // their phone may be ringing from a push: stop it and leave a missed-call notification
      if (!this.ctx.presence.isOnline(peer)) {
        const [caller] = await this.ctx.db.select({ name: users.name }).from(users).where(eq(users.id, me));
        void this.ctx.push.sendToUser(peer, { title: caller?.name ?? 'PingUp', body: `Missed ${call.media} call`, data: { type: 'missed_call', callId, media: call.media, callerId: me }, collapseKey: `call:${callId}` });
      }
    }
  }

  /** "Decline" pressed on the notification (verified token). */
  async declineFromPush(callId: string, token: string) {
    const userId = verifyDeclineToken(this.ctx.config.jwt.accessSecret, callId, token);
    if (!userId) throw forbidden('invalid_token', 'This link can’t decline the call');
    const call = this.live.get(callId);
    if (!call || call.calleeId !== userId || call.state !== 'ringing') return { declined: false };
    await this.decline(userId, callId);
    return { declined: true };
  }

  /**
   * The callee's app (re)connected while their phone was ringing from a push: give it the call again so
   * the incoming-call screen can open and Answer works.
   */
  redeliver(userId: string) {
    const call = [...this.live.values()].find((c) => c.calleeId === userId && c.state === 'ringing');
    if (!call) return;
    void publicProfiles(this.ctx, userId, [call.callerId]).then((p) => {
      if (this.live.get(call.id)?.state !== 'ringing') return;
      void getOrCreateDirect(this.ctx, call.callerId, userId).then((chatId) => {
        this.ctx.realtime.toUser(userId, 'call:incoming', { callId: call.id, chatId, media: call.media, from: p.get(call.callerId), dt: declineToken(this.ctx.config.jwt.accessSecret, call.id, userId) });
      });
    }).catch(() => {});
  }

  private async timeout(callId: string) {
    const call = this.live.get(callId);
    if (!call || call.state !== 'ringing') return;
    this.finish(call);
    try {
      await this.ctx.db.update(calls).set({ state: 'missed', endedAt: new Date() }).where(eq(calls.id, callId));
      this.ctx.realtime.toUser(call.callerId, 'call:ended', { callId, reason: 'no_answer', durationSec: 0 });
      this.ctx.realtime.toUser(call.calleeId, 'call:missed', { callId, from: call.callerId, media: call.media });
      if (!this.ctx.presence.isOnline(call.calleeId)) {
        const [caller] = await this.ctx.db.select({ name: users.name }).from(users).where(eq(users.id, call.callerId));
        void this.ctx.push.sendToUser(call.calleeId, { title: caller?.name ?? 'PingUp', body: `Missed ${call.media} call`, data: { type: 'missed_call', callId, media: call.media, callerId: call.callerId }, collapseKey: `call:${callId}` });
      }
    } catch (err) {
      logger.warn('call timeout handling failed', { callId, err: (err as Error).message });
    }
  }

  private ongoing(me: string, callId: string) {
    const call = this.get(callId);
    const peer = this.peerOf(call, me);
    if (call.state !== 'ongoing') throw conflict('call_not_connected', 'Wait until the call is connected');
    return { call, peer };
  }

  /**
   * Screen share (video calls): the media switch is a WebRTC track swap on the phone; the server only
   * tells the other side "X is sharing their screen" / "stopped". One sharer at a time.
   */
  screenShare(me: string, callId: string, active: boolean) {
    const { call, peer } = this.ongoing(me, callId);
    if (active) {
      if (call.media !== 'video') throw badRequest('video_only', 'Screen sharing works in video calls');
      if (call.sharing && call.sharing !== me) throw conflict('already_sharing', 'The other person is sharing their screen');
      call.sharing = me;
      this.ctx.realtime.toUser(peer, 'call:screen-share-start', { callId, from: me });
    } else if (call.sharing === me) {
      call.sharing = undefined;
      this.ctx.realtime.toUser(peer, 'call:screen-share-stop', { callId, from: me });
    }
    return { sharing: call.sharing ?? null };
  }

  /**
   * Call recording — consent first, never hidden (Play policy / DPDP Act 2023): the other participant
   * is told the moment it starts and can decline, which stops it on the recorder's phone. Auto-record
   * is not retried in a call where the other person already said no. The audio itself never touches
   * the server — it's saved in the recorder's private PingUp/Recordings folder.
   */
  recordingStart(me: string, callId: string, mode: RecordingMode) {
    const { call, peer } = this.ongoing(me, callId);
    if (call.recording) {
      if (call.recording.by === me) return { recording: true, mode: call.recording.mode };
      throw conflict('already_recording', 'The other person is already recording this call');
    }
    if (call.declinedRecording?.has(peer) && mode === 'auto') throw forbidden('recording_declined', 'They declined recording in this call');
    call.recording = { by: me, mode, startedAt: new Date() };
    this.ctx.realtime.toUser(peer, 'call:recording-started', { callId, by: me, mode });
    return { recording: true, mode };
  }

  /** The recorder stops (reason "stopped") or the other side declines (reason "declined"). */
  recordingStop(me: string, callId: string) {
    const call = this.get(callId);
    const peer = this.peerOf(call, me);
    if (!call.recording || call.recording.by !== me) return { recording: false };
    call.recording = undefined;
    this.ctx.realtime.toUser(peer, 'call:recording-stopped', { callId, by: me, reason: 'stopped' });
    return { recording: false };
  }

  recordingDecline(me: string, callId: string) {
    const call = this.get(callId);
    const peer = this.peerOf(call, me);
    (call.declinedRecording ??= new Set()).add(me);
    if (call.recording?.by === peer) {
      call.recording = undefined;
      // the recorder's phone stops and discards the partial file
      this.ctx.realtime.toUser(peer, 'call:recording-stopped', { callId, by: me, reason: 'declined' });
    }
    return { recording: false };
  }

  /**
   * Low-data mode / camera off: lets the other side show "video paused". Video turned on in a voice
   * call is the voice → video switch (the phones renegotiate the media themselves): from then on it's
   * a video call (screen share allowed, the call log says video).
   */
  async mediaState(me: string, callId: string, state: { video: boolean; lowData: boolean }) {
    const { call, peer } = this.ongoing(me, callId);
    if (state.video && call.media === 'voice') {
      call.media = 'video';
      await this.ctx.db.update(calls).set({ media: 'video' }).where(eq(calls.id, callId)).catch((err: Error) => {
        logger.warn('call media upgrade not saved', { callId, err: err.message });
      });
    }
    this.ctx.realtime.toUser(peer, 'call:media-state', { callId, from: me, ...state, media: call.media });
    return { ok: true, media: call.media };
  }

  /**
   * "Add participant": the live 1-to-1 call becomes a group call (mesh room, same call id, so the call
   * log shows one call with everyone). Both people move into the room without ringing again; the people
   * added are rung. Nobody blocked by — or blocking — either person can be added.
   */
  async addPeople(me: string, callId: string, userIds: string[], group: GroupAdopter) {
    const { call, peer } = this.ongoing(me, callId);
    const wanted = [...new Set(userIds)].filter((id) => id !== me && id !== peer);
    if (!wanted.length) throw badRequest('no_participants', 'Pick someone who isn’t in this call yet');
    if (wanted.length + 2 > MAX_CALL_PARTICIPANTS) throw badRequest('too_many_participants', `Calls can have up to ${MAX_CALL_PARTICIPANTS} people`);
    const found = (await this.ctx.db.select({ id: users.id }).from(users).where(inArray(users.id, wanted))).map((u) => u.id);
    const [byMe, byPeer] = await Promise.all([blockedBetween(this.ctx.db, me, found), blockedBetween(this.ctx.db, peer, found)]);
    const ok = found.filter((id) => !byMe.has(id) && !byPeer.has(id));
    if (!ok.length) throw forbidden('user_unavailable', wanted.length === 1 ? 'This person can’t be added to the call' : 'These people can’t be added to the call');
    if (ok.every((id) => this.busy(id))) throw conflict('busy', ok.length === 1 ? 'They’re on another call' : 'They’re all on other calls');
    if (!this.live.has(callId)) throw new AppError(404, 'call_not_found', 'This call has already ended');

    await this.ctx.db.update(calls).set({ isGroup: true, chatId: null }).where(eq(calls.id, callId));
    this.finish(call);
    const { room, rung } = await group.adoptOneToOne({ callId, hostId: me, peerId: peer, media: call.media, answeredAt: call.answeredAt ?? new Date() }, ok);
    const [forPeer, forMe] = await Promise.all([publicProfiles(this.ctx, peer, [me, ...ok]), publicProfiles(this.ctx, me, [peer, ...ok])]);
    // the other person's phone moves into the room and waits for my offer (no ring)
    this.ctx.realtime.toUser(peer, 'call:to-group', { callId, from: me, room: { ...room, peers: [] }, people: [...forPeer.values()] });
    return { room: { ...room, peers: [peer] }, rung, people: [...forMe.values()] };
  }

  /** WebRTC offer / answer / ICE: relayed to the other participant only. */
  relay(me: string, callId: string, event: 'call:offer' | 'call:answer' | 'call:ice-candidate', data: Record<string, unknown>) {
    const call = this.get(callId);
    const peer = this.peerOf(call, me);
    this.ctx.realtime.toUser(peer, event, { callId, from: me, ...data });
  }

  /**
   * Last socket of a user went away. Ringing: the caller hanging up ends it (callee going offline keeps
   * ringing → push). Answered: a network switch (Wi-Fi ↔ mobile data) drops the socket for a moment, so
   * the call gets CALL_RECONNECT_GRACE_SECONDS to come back (media may still flow; the phones restart
   * ICE over the new network) before it's ended as "connection lost".
   */
  async onUserOffline(userId: string) {
    const callId = this.byUser.get(userId);
    const call = callId ? this.live.get(callId) : undefined;
    if (!call) return;
    if (call.state === 'ringing' && userId === call.calleeId) {
      await this.pushRingLater(call).catch((err: Error) => logger.warn('call push after disconnect failed', { callId: call.id, err: err.message }));
      return;
    }
    const grace = this.ctx.config.callReconnectGraceMs;
    if (call.state === 'ongoing' && grace > 0) {
      this.clearGrace(userId);
      const t = setTimeout(() => {
        this.graces.delete(userId);
        if (this.ctx.presence.isOnline(userId)) return;
        void this.end(userId, call.id, 'connection_lost').catch(() => {});
      }, grace);
      t.unref?.();
      this.graces.set(userId, t);
      this.ctx.realtime.toUser(this.peerOf(call, userId), 'call:peer-reconnecting', { callId: call.id, from: userId });
      return;
    }
    await this.end(userId, call.id, 'connection_lost').catch(() => {});
  }

  /** A socket of a user (re)connected: a dropped connection during a live call is back in time. */
  onUserOnline(userId: string) {
    if (!this.graces.has(userId)) return;
    this.clearGrace(userId);
    const call = this.live.get(this.byUser.get(userId) ?? '');
    if (call) this.ctx.realtime.toUser(this.peerOf(call, userId), 'call:peer-reconnected', { callId: call.id, from: userId });
  }

  close() {
    for (const c of this.live.values()) clearTimeout(c.timer);
    for (const t of this.graces.values()) clearTimeout(t);
    this.graces.clear();
    this.live.clear();
    this.byUser.clear();
  }
}

/** Call log for the Calls tab (incoming / outgoing / missed, with duration). */
export async function callHistory(ctx: AppContext, me: string, limit = 100) {
  const mine = await ctx.db
    .select({ call: calls })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(and(eq(callParticipants.userId, me), isNull(callParticipants.hiddenAt)))
    .orderBy(desc(calls.startedAt))
    .limit(limit);
  if (!mine.length) return [];
  const ids = mine.map((m) => m.call.id);
  const others = await ctx.db.select({ callId: callParticipants.callId, userId: callParticipants.userId }).from(callParticipants).where(and(inArray(callParticipants.callId, ids), ne(callParticipants.userId, me)));
  const profiles = await publicProfiles(ctx, me, others.map((o) => o.userId));
  return mine.map(({ call }) => {
    const outgoing = call.callerId === me;
    const peers = others.filter((o) => o.callId === call.id).map((o) => profiles.get(o.userId)!).filter(Boolean);
    return {
      id: call.id,
      chatId: call.chatId,
      media: call.media,
      isGroup: call.isGroup,
      direction: outgoing ? ('outgoing' as const) : ('incoming' as const),
      state: call.state,
      missed: !outgoing && ['missed', 'cancelled', 'busy'].includes(call.state),
      peer: call.isGroup ? null : (peers[0] ?? null),
      participants: call.isGroup ? peers : undefined,
      startedAt: call.startedAt.toISOString(),
      durationSec: call.answeredAt && call.endedAt ? Math.round((call.endedAt.getTime() - call.answeredAt.getTime()) / 1000) : 0,
    };
  });
}

/** Removes the given calls from my log only (the other person keeps theirs). */
export async function deleteCallHistory(ctx: AppContext, me: string, callIds: string[]) {
  const gone = await ctx.db.update(callParticipants).set({ hiddenAt: new Date() }).where(and(eq(callParticipants.userId, me), inArray(callParticipants.callId, callIds), isNull(callParticipants.hiddenAt))).returning({ callId: callParticipants.callId });
  return { deleted: gone.length };
}

export async function clearCallHistory(ctx: AppContext, me: string) {
  await ctx.db.update(callParticipants).set({ hiddenAt: new Date() }).where(and(eq(callParticipants.userId, me), isNull(callParticipants.hiddenAt)));
}
