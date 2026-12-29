import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { callParticipants, calls, users } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { getOrCreateDirect } from './chat.service.js';
import { MAX_CALL_PARTICIPANTS } from './groupcall.service.js';
import { blockedBetween, publicProfiles } from './user.service.js';
import { BurstLimit } from '../utils/burstLimit.js';

type Media = 'voice' | 'video';
interface LiveCall {
  id: string;
  callerId: string;
  calleeId: string;
  media: Media;
  /** media at the start (a later switch to video is only the switcher's camera) */
  startedAs: Media;
  state: 'ringing' | 'ongoing';
  /** the callee's phone stops ringing at this time */
  ringUntil: number;
  timer?: NodeJS.Timeout;
  answeredAt?: Date;
  /** the callee's app said it is ringing, so its connection was alive */
  reached?: boolean;
  /** the callee's phone was rung by push: only a push can stop that ring */
  pushed?: boolean;
  /** answered, but the caller's phone hasn't started its media yet (it may have missed the news) */
  tellCaller?: boolean;
  /** the caller connected again since dialling (maybe a reopened app that no longer shows this call) */
  callerReturned?: boolean;
  /** who is sharing their screen right now */
  sharing?: string;
  /** consented recording: who records, how it started, and who has said no during this call */
  recording?: { by: string; mode: RecordingMode; startedAt: Date };
  declinedRecording?: Set<string>;
  /** call waiting: it rang while the callee was already on a call */
  waiting?: boolean;
  /** who has put this call on hold (both sides can) */
  heldBy?: Set<string>;
  /** each person's camera / low-data state (Add participant carries it into the room) */
  mediaOf?: Map<string, { video: boolean; lowData: boolean }>;
}
export interface CallView {
  callId: string; state: 'ringing' | 'ongoing'; role: 'caller' | 'callee'; held?: 'me' | 'peer'; waiting?: boolean;
  /** a reconnecting phone restores these: hold by each side, recording, the other side's camera */
  heldByMe?: boolean; heldByPeer?: boolean; media?: Media; recording?: { by: 'me' | 'peer'; mode: RecordingMode }; peerVideo?: boolean; sharing?: 'me' | 'peer' | null;
}
/** A dead connection is noticed within about 30 s. */
const UNNOTICED_DROP_MS = 45_000;
/** after a call became a group call: a hang-up the other phone sent before it knew still counts */
export const MOVED_GRACE_MS = 45_000;
/** a connected callee's app must say "ringing" within this, or the phone is rung by push as well */
export const callTimings = { unreachedMs: 6_000 };
const MAX_UNSEEN = 10;
export type RecordingMode = 'manual' | 'auto';
/** The group call side of "Add participant" (GroupCallManager): a live 1-to-1 call becomes a room. */
export interface GroupAdopter {
  adoptOneToOne(c: { callId: string; hostId: string; peerId: string; media: Media; answeredAt: Date; video: Record<string, boolean> }, invitees: string[]): Promise<{ room: Record<string, unknown>; rung: string[] }>;
}

/** The group call side of a merge (GroupCallManager): someone on a 1-to-1 call with me joins my room. */
export interface GroupMerger {
  canAdmit(hostId: string, userId: string): Promise<unknown>;
  admitFromCall(hostId: string, userId: string, video: boolean): Promise<Record<string, unknown> & { roomId: string; peers: string[]; people: unknown[] }>;
}

/** 1-to-1 call signalling (WebRTC offer/answer/ICE are relayed, never inspected) + the call log. Live call state is
 *  in memory (single instance); the DB keeps the history. */
/** "Decline" works with the phone locked: the push carries a token that can only decline this one call for this one
 *  person. */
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
  /** 5 reactions per 3 s per person */
  private reactLimit = new BurstLimit(5, 3_000);
  /** a user's calls: at most one active and one held (or one ringing as call waiting) */
  private byUser = new Map<string, Set<string>>();
  private callsOf(userId: string): LiveCall[] {
    return [...(this.byUser.get(userId) ?? [])].map((id) => this.live.get(id)).filter((c): c is LiveCall => !!c);
  }
  private link(userId: string, callId: string) {
    const set = this.byUser.get(userId) ?? new Set<string>();
    set.add(callId);
    this.byUser.set(userId, set);
  }
  private unlink(userId: string, callId: string) {
    const set = this.byUser.get(userId);
    set?.delete(callId);
    if (set && !set.size) this.byUser.delete(userId);
  }
  /** a call ringing for me as call waiting doesn't make me busy by itself */
  private waitingFor = (c: LiveCall, userId: string) => !!c.waiting && c.state === 'ringing' && c.calleeId === userId;
  /** live-call participants whose connection dropped: hung up when this runs out (cancelled if they're back) */
  private graces = new Map<string, NodeJS.Timeout>();
  /** missed calls sent into a connection that may be dead, by callee: pushed if it drops soon */
  private unseen = new Map<string, { call: LiveCall; timer: NodeJS.Timeout }[]>();
  /** forget all of them, or just one call; returns the calls forgotten */
  private clearUnseen(userId: string, callId?: string) {
    const all = this.unseen.get(userId) ?? [];
    const gone = all.filter((u) => !callId || u.call.id === callId);
    for (const u of gone) clearTimeout(u.timer);
    const left = all.filter((u) => !gone.includes(u));
    if (left.length) this.unseen.set(userId, left);
    else this.unseen.delete(userId);
    return gone.map((u) => u.call);
  }
  private clearGrace(userId: string) {
    const t = this.graces.get(userId);
    if (t) clearTimeout(t);
    this.graces.delete(userId);
  }
  constructor(private ctx: AppContext) {}

  /** set by the group call manager: someone in a group call is busy for 1-to-1 calls too */
  alsoBusy: (userId: string) => boolean = () => false;
  /** set by the group call manager: my group call room, live or on hold (to take a 1-to-1 call) */
  groupOf: (userId: string) => 'active' | 'held' | null = () => null;
  /** set by the group call manager: hold my room (resuming a 1-to-1 call), or resume it when my 1-to-1 calls are over */
  holdGroup: (userId: string) => void = () => {};
  resumeGroup: (userId: string) => void = () => {};
  /** leaves the group call with this id; false when this person isn't in it */
  leaveGroup: (userId: string, callId: string) => Promise<boolean> = async () => false;
  /** calls becoming group calls: whose "end" still means hanging up (their phone may not know yet) */
  private readonly moving = new Map<string, Set<string>>();
  /** people moved into a group call by "Add participant": `call:to-group` again after a reconnect (it may be lost) */
  private readonly moved = new Map<string, { callId: string; roomId?: string; payload: Record<string, unknown>; timer: NodeJS.Timeout }>();
  /** what `call:to-group` told this person, while their move is recent and they're still in that room */
  movedTo(userId: string) {
    const m = this.moved.get(userId);
    if (!m || !this.groupOf(userId)) return null;
    // sent again: the room now, and they offer everyone (the host's first offer never reached their room)
    const now = this.groupRoomFor(userId, m.roomId ?? m.callId);
    // they left that room since (and may be in another): the old move is never sent again
    if (!now) return null;
    return { callId: m.callId, ...m.payload, room: { ...(m.payload.room as object), ...now } };
  }
  /** set by the group call manager: that room as it is now, with `peers` = everyone else in it */
  groupRoomFor: (userId: string, roomId: string) => Record<string, unknown> | null = () => null;
  /** set by the group call manager: a group call rings for me / stop that ringing (I answered a 1-to-1 call) */
  groupRinging: (userId: string) => boolean = () => false;
  declineGroupRinging: (userId: string) => Promise<void> = async () => {};
  busy(userId: string) { return this.callsOf(userId).some((c) => !this.waitingFor(c, userId)) || this.alsoBusy(userId); }
  /** Can a new 1-to-1 call ring this person? While on one live call (or in a group call) it rings as call waiting;
   *  busy only when both places are used, or their one call is still ringing. */
  reach(userId: string): 'free' | 'waiting' | 'busy' {
    const mine = this.callsOf(userId);
    const inGroup = this.alsoBusy(userId);
    // a ringing group call counts like a ringing 1-to-1 call: one ring at a time
    if (!mine.length) return inGroup ? 'waiting' : this.groupRinging(userId) ? 'busy' : 'free';
    if (mine.length >= 2 || inGroup) return 'busy';
    return mine[0].state === 'ongoing' ? 'waiting' : 'busy';
  }
  activeCount() { return this.live.size; }
  private view(c: LiveCall, me: string): CallView {
    const peer = c.callerId === me ? c.calleeId : c.callerId;
    const peerVideo = c.mediaOf?.get(peer)?.video;
    return {
      callId: c.id, state: c.state, role: c.callerId === me ? 'caller' : 'callee',
      ...(c.heldBy?.size ? { held: c.heldBy.has(me) ? ('me' as const) : ('peer' as const) } : {}),
      ...(c.waiting ? { waiting: true } : {}),
      heldByMe: !!c.heldBy?.has(me), heldByPeer: !!c.heldBy?.has(peer), media: c.media,
      ...(c.recording ? { recording: { by: c.recording.by === me ? ('me' as const) : ('peer' as const), mode: c.recording.mode } } : {}),
      ...(peerVideo !== undefined ? { peerVideo } : {}),
      sharing: c.sharing ? (c.sharing === me ? ('me' as const) : ('peer' as const)) : null,
    };
  }
  /** a person's camera: what they last said, else as the call started (a switch to video is only the switcher's) */
  private videoOf(c: LiveCall, userId: string) { return c.mediaOf?.get(userId)?.video ?? c.startedAs === 'video'; }
  /** the call I'm in, or that rings for me (the phone asks after a reconnect); with two, the one not on hold */
  current(me: string): CallView | null {
    const mine = this.callsOf(me);
    const c = mine.find((x) => x.state === 'ongoing' && !x.heldBy?.has(me)) ?? mine.find((x) => !this.waitingFor(x, me) && !x.heldBy?.has(me)) ?? mine[0];
    return c ? this.view(c, me) : null;
  }
  /** all my calls (an active one, one on hold, one ringing as call waiting) */
  all(me: string): CallView[] { return this.callsOf(me).map((c) => this.view(c, me)); }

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
    this.live.delete(call.id);
    for (const u of [call.callerId, call.calleeId]) {
      this.unlink(u, call.id);
      const left = this.callsOf(u);
      // their other call (on hold) still runs: an offline grace stays for it
      if (!left.length) this.clearGrace(u);
      // a group call I held for this one comes back
      if (!left.length) this.resumeGroup(u);
      // the call they were on is over: one still ringing is an ordinary incoming call now
      if (left.length === 1 && left[0].waiting && !this.alsoBusy(u)) left[0].waiting = false;
    }
  }

  async invite(me: string, toUserId: string, media: Media) {
    if (me === toUserId) throw badRequest('invalid_peer', 'You can’t call yourself');
    const [callee] = await this.ctx.db.select({ id: users.id }).from(users).where(eq(users.id, toUserId)).limit(1);
    if (!callee) throw notFound('User');
    // a block either way: the caller just can't reach them (don't reveal who blocked whom)
    if ((await blockedBetween(this.ctx.db, me, [toUserId])).has(toUserId)) throw forbidden('user_unavailable', 'This person can’t be called right now');
    // both called each other at the same moment: my phone is already ringing with their call
    const theirs = this.callsOf(me).find((c) => c.state === 'ringing' && c.callerId === toUserId && c.calleeId === me);
    if (theirs) {
      throw conflict('incoming_call', 'They’re calling you right now — answer their call');
    }
    await this.dropForgotten(me);
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');

    const chatId = await getOrCreateDirect(this.ctx, me, toUserId);
    const now = new Date();
    const calleeBusy = this.reach(toUserId) === 'busy';
    const [row] = await this.ctx.db.insert(calls).values({ callerId: me, chatId, media, state: calleeBusy ? 'busy' : 'ringing', startedAt: now, endedAt: calleeBusy ? now : null }).returning();
    await this.ctx.db.insert(callParticipants).values([
      { callId: row.id, userId: me, joinedAt: now },
      { callId: row.id, userId: toUserId },
    ]);
    // another call may have started for either of us during those writes
    const iAmBusy = this.busy(me);
    const reach = calleeBusy ? 'busy' : this.reach(toUserId);
    const nowBusy = reach === 'busy';
    if (!calleeBusy && (iAmBusy || nowBusy)) {
      await this.ctx.db.update(calls).set({ state: iAmBusy ? 'cancelled' : 'busy', endedAt: now }).where(eq(calls.id, row.id));
    }
    if (iAmBusy) throw conflict('already_in_call', 'You’re already on a call');
    if (nowBusy) {
      this.ctx.realtime.toUser(toUserId, 'call:missed', { callId: row.id, from: me, media, reason: 'busy' });
      throw conflict('busy', 'On another call', { callId: row.id });
    }

    const call: LiveCall = { id: row.id, callerId: me, calleeId: toUserId, media, startedAs: media, state: 'ringing', ringUntil: Date.now() + this.ctx.config.callRingTimeoutMs, waiting: reach === 'waiting' };
    call.timer = setTimeout(() => void this.timeout(call.id), this.ctx.config.callRingTimeoutMs);
    call.timer.unref?.();
    this.live.set(call.id, call);
    this.link(me, call.id);
    this.link(toUserId, call.id);

    const from = (await publicProfiles(this.ctx, toUserId, [me])).get(me);
    // `dt`: the backgrounded app's call notification can Decline with it (same token as the push)
    this.ctx.realtime.toUser(toUserId, 'call:incoming', {
      callId: call.id, chatId, media, from, dt: declineToken(this.ctx.config.jwt.accessSecret, call.id, toUserId), ringUntil: call.ringUntil, sentAt: Date.now(), ...(call.waiting ? { waiting: true } : {}),
    });
    // an app in the background may be paused: it rings by push (the same notification as its own)
    if (!this.ctx.presence.isForeground(toUserId)) this.pushRing(call, chatId, from?.name);
    else {
      // connected, but the app never said it rings (frozen in the background): ring by push too
      const t = setTimeout(() => {
        if (this.live.get(call.id) === call && call.state === 'ringing' && !call.reached && !call.pushed) this.pushRing(call, chatId, from?.name);
      }, callTimings.unreachedMs);
      t.unref?.();
    }
    // they're on another call: the caller's screen says so under "Ringing" (call waiting, like WhatsApp)
    return { callId: call.id, chatId, ...(call.waiting ? { waiting: true } : {}) };
  }

  /** I start another call, but one from before my app was reopened still rings, or was answered and never got my
   *  media: that one ends. On the same connection, or once I sent media signals, I'm really on it. */
  async dropForgotten(me: string) {
    for (const old of this.callsOf(me)) {
      if (old.callerId === me && old.callerReturned && (old.state === 'ringing' || old.tellCaller)) await this.end(me, old.id);
    }
  }

  /** Ring a phone that isn't connected, for as long as the call still rings. */
  private pushRing(call: LiveCall, chatId: string, callerName?: string) {
    const ttlSeconds = Math.ceil((call.ringUntil - Date.now()) / 1000);
    if (ttlSeconds <= 0) return;
    call.pushed = true;
    void this.ctx.push.sendToUser(call.calleeId, {
      title: callerName ?? 'Vaanio',
      // the phone writes this text in its own language (Notifier.kt); English is only a fallback
      body: `Incoming ${call.media} call`,
      // ru: when the ring ends (epoch ms); sa: server time now, so a phone with a wrong clock still rings
      data: { type: 'call', callId: call.id, chatId, media: call.media, callerId: call.callerId, dt: declineToken(this.ctx.config.jwt.accessSecret, call.id, call.calleeId), ru: String(call.ringUntil), sa: String(Date.now()) },
      ttlSeconds,
    }, {
      still: () => this.live.get(call.id) === call && call.state === 'ringing',
      // it never rang there: a later drop may push again
      onFailed: () => { call.pushed = false; },
    });
  }

  /** The callee's connection dropped while ringing (it may have been dead for a while): ring by push instead. */
  private async pushRingLater(call: LiveCall) {
    const chatId = await getOrCreateDirect(this.ctx, call.callerId, call.calleeId);
    const from = (await publicProfiles(this.ctx, call.calleeId, [call.callerId])).get(call.callerId);
    // already rung by push (and not failed): no second ring
    if (this.live.get(call.id)?.state !== 'ringing' || this.ctx.presence.isOnline(call.calleeId) || call.pushed) return;
    this.pushRing(call, chatId, from?.name);
  }

  ringing(me: string, callId: string) {
    this.clearUnseen(me, callId); // their app did hear it
    const call = this.get(callId);
    if (me !== call.calleeId) throw forbidden('not_in_call', 'You’re not part of this call');
    call.reached = true;
    this.ctx.realtime.toUser(call.callerId, 'call:ringing', { callId });
  }

  async accept(me: string, callId: string) {
    const call = this.get(callId);
    if (me !== call.calleeId || call.state !== 'ringing') throw conflict('cannot_accept', 'This call can’t be answered');
    // call waiting: the phone ends the call I'm on, or puts it on hold, before answering
    if (this.callsOf(me).some((c) => c.id !== callId && c.state === 'ongoing' && !c.heldBy?.has(me))) throw conflict('hold_first', 'Hold or end your current call first');
    if (this.groupOf(me) === 'active') throw conflict('already_in_call', 'Hold or leave the group call first');
    // a group call ringing for me at the same moment stops ringing
    if (!this.groupOf(me) && this.groupRinging(me)) await this.declineGroupRinging(me);
    if (this.live.get(callId) !== call || call.state !== 'ringing') throw conflict('cannot_accept', 'This call can’t be answered');
    clearTimeout(call.timer);
    call.waiting = false;
    call.state = 'ongoing';
    call.answeredAt = new Date();
    call.tellCaller = true;
    await this.ctx.db.update(calls).set({ state: 'ongoing', answeredAt: call.answeredAt }).where(eq(calls.id, callId));
    await this.ctx.db.update(callParticipants).set({ joinedAt: call.answeredAt }).where(and(eq(callParticipants.callId, callId), eq(callParticipants.userId, me)));
    this.ctx.realtime.toUser(call.callerId, 'call:accepted', { callId });
    this.ctx.realtime.toUser(me, 'call:accepted', { callId, elsewhere: true }); // stop ringing on my other devices
  }

  /** Answering a group call: 1-to-1 calls ringing for me are declined (one call at a time). */
  async declineRinging(me: string) {
    for (const c of this.callsOf(me)) {
      if (c.calleeId === me && c.state === 'ringing') await this.decline(me, c.id).catch(() => {});
    }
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
    // hung up while "Add participant" was turning the call into a group call: leave that one
    if (this.moving.get(callId)?.delete(me) && (await this.leaveGroup(me, callId))) return;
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
      await this.pushMissed(call);
    }
  }

  /** Not connected: their phone may be ringing from a push, so stop it and leave a missed-call notification. */
  private async pushMissed(call: LiveCall) {
    const to = call.calleeId;
    // rung by push, and its app is in the background or never answered: only a push stops that ring
    const byPush = call.pushed && (!call.reached || !this.ctx.presence.isForeground(to));
    if (this.ctx.presence.isOnline(to) && !byPush) {
      if (call.reached) return;
      // looks connected but its app never answered: maybe a dead connection the server hasn't noticed
      const timer = setTimeout(() => this.clearUnseen(to, call.id), UNNOTICED_DROP_MS);
      timer.unref?.();
      const waiting = [...(this.unseen.get(to) ?? []), { call, timer }];
      if (waiting.length > MAX_UNSEEN) clearTimeout(waiting.shift()!.timer);
      this.unseen.set(to, waiting);
      return;
    }
    await this.sendMissed(call);
  }

  private async sendMissed(call: LiveCall) {
    const to = call.calleeId;
    const [caller] = await this.ctx.db.select({ name: users.name }).from(users).where(eq(users.id, call.callerId));
    void this.ctx.push.sendToUser(to, { title: caller?.name ?? 'Vaanio', body: `Missed ${call.media} call`, data: { type: 'missed_call', callId: call.id, media: call.media, callerId: call.callerId } });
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

  /** The phone shows the call from its push (Vaanio closed or locked): the caller sees "Ringing". Same token as
   *  Decline; repeats and calls that are over are harmless. */
  ringingFromPush(callId: string, token: string) {
    const userId = verifyDeclineToken(this.ctx.config.jwt.accessSecret, callId, token);
    if (!userId) throw forbidden('invalid_token', 'This link can’t reach the call');
    const call = this.live.get(callId);
    if (!call || call.calleeId !== userId || call.state !== 'ringing') return { ringing: false };
    this.ctx.realtime.toUser(call.callerId, 'call:ringing', { callId });
    return { ringing: true };
  }

  /** The callee's app (re)connected while their phone was ringing from a push: give it the call again so the
   *  incoming-call screen can open and Answer works. */
  redeliver(userId: string) {
    const call = this.callsOf(userId).find((c) => c.calleeId === userId && c.state === 'ringing');
    if (!call) return;
    void publicProfiles(this.ctx, userId, [call.callerId]).then((p) => {
      if (this.live.get(call.id)?.state !== 'ringing') return;
      void getOrCreateDirect(this.ctx, call.callerId, userId).then((chatId) => {
        this.ctx.realtime.toUser(userId, 'call:incoming', {
          callId: call.id, chatId, media: call.media, from: p.get(call.callerId), dt: declineToken(this.ctx.config.jwt.accessSecret, call.id, userId), ringUntil: call.ringUntil, sentAt: Date.now(), ...(call.waiting ? { waiting: true } : {}),
        });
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
      await this.pushMissed(call);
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

  /** Hold: the phone pauses this call's audio and video both ways; the other side is told so it shows "On hold".
   *  Resuming puts my other live call on hold, so only one call is ever active. */
  hold(me: string, callId: string, held: boolean) {
    const { call, peer } = this.ongoing(me, callId);
    const others = this.callsOf(me).filter((c) => c.id !== callId);
    if (held) {
      if (call.heldBy?.has(me)) return { held: true, swapped: null };
      if (others.some((c) => c.heldBy?.has(me))) throw conflict('one_on_hold', 'You already have a call on hold');
      (call.heldBy ??= new Set()).add(me);
      this.ctx.realtime.toUser(peer, 'call:hold', { callId, from: me, held: true });
      return { held: true, swapped: null };
    }
    let swapped: string | null = null;
    // swap back from a group call: the room goes on hold instead
    if (this.groupOf(me) === 'active') this.holdGroup(me);
    for (const c of others) {
      if (c.state !== 'ongoing' || c.heldBy?.has(me)) continue;
      (c.heldBy ??= new Set()).add(me);
      this.ctx.realtime.toUser(this.peerOf(c, me), 'call:hold', { callId: c.id, from: me, held: true });
      swapped = c.id;
    }
    if (call.heldBy?.delete(me)) this.ctx.realtime.toUser(peer, 'call:hold', { callId, from: me, held: false });
    return { held: false, swapped };
  }

  /** Back to my group call: my live 1-to-1 call goes on hold. Returns its id (null: none was live). */
  holdForGroup(me: string): string | null {
    const others = this.callsOf(me);
    const live = others.find((c) => c.state === 'ongoing' && !c.heldBy?.has(me));
    if (!live) return null;
    if (others.some((c) => c !== live && c.heldBy?.has(me))) throw conflict('one_on_hold', 'You already have a call on hold');
    (live.heldBy ??= new Set()).add(me);
    this.ctx.realtime.toUser(this.peerOf(live, me), 'call:hold', { callId: live.id, from: me, held: true });
    return live.id;
  }

  /** Screen share (video calls): the media switch is a WebRTC track swap on the phone; the server only tells the
   *  other side "X is sharing their screen" / "stopped". One sharer at a time. */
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

  /** Call recording — consent first, never hidden (Play policy / DPDP Act 2023): the other participant is told the
   *  moment it starts and can decline, which stops it on the recorder's phone. */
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

  /** In-call reaction: floats up on my side of the other person's screen. */
  react(me: string, callId: string, emoji: string) {
    const { peer } = this.ongoing(me, callId);
    if (!this.reactLimit.take(me)) throw new AppError(429, 'rate_limited', 'Slow down a little');
    this.ctx.realtime.toUser(peer, 'call:react', { callId, from: me, emoji });
    return { ok: true };
  }

  /** Low-data mode / camera off: lets the other side show "video paused". */
  async mediaState(me: string, callId: string, state: { video: boolean; lowData: boolean }) {
    const { call, peer } = this.ongoing(me, callId);
    (call.mediaOf ??= new Map()).set(me, { video: state.video, lowData: state.lowData });
    if (state.video && call.media === 'voice') {
      call.media = 'video';
      await this.ctx.db.update(calls).set({ media: 'video' }).where(eq(calls.id, callId)).catch((err: Error) => {
        logger.warn('call media upgrade not saved', { callId, err: err.message });
      });
    }
    this.ctx.realtime.toUser(peer, 'call:media-state', { callId, from: me, ...state, media: call.media });
    return { ok: true, media: call.media };
  }

  /** "Add participant": the live 1-to-1 call becomes a group call (mesh room, same call id, so the call log shows
   *  one call with everyone). Both people move into the room without ringing again; the people added are rung. */
  async addPeople(me: string, callId: string, userIds: string[], group: GroupAdopter) {
    const { call, peer } = this.ongoing(me, callId);
    if (call.heldBy?.size) throw conflict('on_hold', 'Resume the call first');
    // either of us has a group call on hold: one group call per person
    if (this.groupOf(me) || this.groupOf(peer)) throw conflict('in_group_call', 'Leave the group call on hold first');
    const wanted = [...new Set(userIds)].filter((id) => id !== me && id !== peer);
    if (!wanted.length) throw badRequest('no_participants', 'Pick someone who isn’t in this call yet');
    if (wanted.length + 2 > MAX_CALL_PARTICIPANTS) throw badRequest('too_many_participants', `Calls can have up to ${MAX_CALL_PARTICIPANTS} people`);
    const known = new Set((await this.ctx.db.select({ id: users.id }).from(users).where(inArray(users.id, wanted))).map((u) => u.id));
    const found = wanted.filter((id) => known.has(id)); // in the order they were picked
    const [byMe, byPeer] = await Promise.all([blockedBetween(this.ctx.db, me, found), blockedBetween(this.ctx.db, peer, found)]);
    const ok = found.filter((id) => !byMe.has(id) && !byPeer.has(id));
    if (!ok.length) throw forbidden('user_unavailable', wanted.length === 1 ? 'This person can’t be added to the call' : 'These people can’t be added to the call');
    // on a call, or already ringing for another one (1-to-1 or group): the room would ring nobody
    if (ok.every((id) => this.busy(id) || this.groupRinging(id))) throw conflict('busy', ok.length === 1 ? 'They’re on another call' : 'They’re all on other calls');
    if (!this.live.has(callId)) throw new AppError(404, 'call_not_found', 'This call has already ended');

    // calls ringing for us as call waiting stay call waiting once we're in the room (finish() can't know yet)
    const waitingBefore = [me, peer].flatMap((u) => this.callsOf(u).filter((c) => c.id !== callId && c.waiting && c.state === 'ringing'));
    // no waiting between this check and the room: a hang-up in between would be lost
    // only this call moves: a call either of us has on hold stays held, like after Hold & accept from a group call
    this.finish(call);
    const moving = new Set([me, peer]);
    this.moving.set(callId, moving);
    // each person's own camera goes into the room, never the call's media type
    const video = { [me]: this.videoOf(call, me), [peer]: this.videoOf(call, peer) };
    let adopted: Awaited<ReturnType<GroupAdopter['adoptOneToOne']>>;
    try {
      adopted = await group.adoptOneToOne({ callId, hostId: me, peerId: peer, media: call.media, answeredAt: call.answeredAt ?? new Date(), video }, ok);
    } catch (err) {
      this.moving.delete(callId);
      // nobody could be rung and neither of us hung up meanwhile: the 1-to-1 call simply goes on
      if (err instanceof AppError && err.code === 'busy' && moving.size === 2 && !this.live.has(callId)) {
        this.live.set(callId, call);
        this.link(me, callId);
        this.link(peer, callId);
        for (const c of waitingBefore) if (this.live.get(c.id) === c && c.state === 'ringing') c.waiting = true;
        throw err;
      }
      // the room couldn't open: the call is over for both, not left hanging
      const now = new Date();
      const durationSec = call.answeredAt ? Math.round((now.getTime() - call.answeredAt.getTime()) / 1000) : 0;
      await this.ctx.db.update(calls).set({ state: 'ended', endedAt: now }).where(eq(calls.id, callId)).catch(() => {});
      await this.ctx.db.update(callParticipants).set({ leftAt: now }).where(eq(callParticipants.callId, callId)).catch(() => {});
      this.ctx.realtime.toUser(peer, 'call:ended', { callId, reason: 'hangup', durationSec });
      this.ctx.realtime.toUser(me, 'call:ended', { callId, reason: 'hangup', durationSec });
      throw err;
    }
    for (const c of waitingBefore) if (this.live.get(c.id) === c && c.state === 'ringing') c.waiting = true;
    await this.ctx.db.update(calls).set({ isGroup: true, chatId: null }).where(eq(calls.id, callId))
      .catch((err: Error) => logger.warn('call log group mark failed', { callId, err: err.message }));
    const { room, rung } = adopted;
    const [forPeer, forMe] = await Promise.all([publicProfiles(this.ctx, peer, [me, ...ok]), publicProfiles(this.ctx, me, [peer, ...ok])]);
    // I hung up during that wait: the other person isn't moved into a room I already left
    if (!this.groupOf(me)) {
      this.moving.delete(callId);
      if (this.groupOf(peer)) await this.leaveGroup(peer, callId).catch(() => false);
      const durationSec = call.answeredAt ? Math.round((Date.now() - call.answeredAt.getTime()) / 1000) : 0;
      this.ctx.realtime.toUser(peer, 'call:ended', { callId, reason: 'hangup', durationSec });
      throw new AppError(404, 'call_not_found', 'This call has already ended');
    }
    // the other person's phone moves into the room and waits for my offer (no ring)
    // they may have hung up meanwhile
    if (this.groupOf(peer)) {
      const payload = { from: me, room: { ...room, peers: [] }, people: [...forPeer.values()] };
      this.ctx.realtime.toUser(peer, 'call:to-group', { callId, ...payload });
      // sent once: a reconnect (or /calls/current) gets it again while the move is recent
      const prev = this.moved.get(peer);
      if (prev) clearTimeout(prev.timer);
      const timer = setTimeout(() => { if (this.moved.get(peer)?.timer === timer) this.moved.delete(peer); }, MOVED_GRACE_MS);
      timer.unref?.();
      this.moved.set(peer, { callId, payload, timer });
    }
    // my app hears of the room with this answer; theirs may just have sent a hang-up
    moving.delete(me);
    setTimeout(() => this.moving.delete(callId), MOVED_GRACE_MS).unref?.();
    return { room: { ...room, peers: [peer] }, rung, people: [...forMe.values()] };
  }

  /** Merge: a call ringing for me as call waiting, or the one I took while my group call waits on hold, joins my
   *  group call. The other person moves into the room without ringing again; my 1-to-1 call ends here. */
  async mergeIntoGroup(me: string, callId: string, group: GroupMerger) {
    const call = this.get(callId);
    const peer = this.peerOf(call, me);
    const ringingHere = call.state === 'ringing' && call.calleeId === me;
    if (!ringingHere && call.state !== 'ongoing') throw conflict('call_not_connected', 'Wait until the call is connected');
    if (!this.groupOf(me)) throw conflict('no_group_call', 'You’re not in a group call');
    if (call.heldBy?.has(peer)) throw conflict('on_hold', 'They put this call on hold');
    await group.canAdmit(me, peer);
    if (this.live.get(callId) !== call) throw new AppError(404, 'call_not_found', 'This call has already ended');
    const video = this.videoOf(call, peer);
    // a group call I held for this one comes back
    this.finish(call);
    const now = new Date();
    const durationSec = call.answeredAt ? Math.round((now.getTime() - call.answeredAt.getTime()) / 1000) : 0;
    await this.ctx.db.update(calls).set({ state: 'ended', answeredAt: call.answeredAt ?? now, endedAt: now }).where(eq(calls.id, callId));
    await this.ctx.db.update(callParticipants).set({ leftAt: now }).where(eq(callParticipants.callId, callId));
    let joined: Awaited<ReturnType<GroupMerger['admitFromCall']>>;
    try {
      joined = await group.admitFromCall(me, peer, video);
    } catch (err) {
      // the room ended meanwhile: the call is over for both, not left hanging
      for (const u of [peer, me]) this.ctx.realtime.toUser(u, 'call:ended', { callId, reason: 'hangup', durationSec });
      throw err;
    }
    // their phone moves into the room and offers everyone in it (as when joining)
    const payload = { from: me, room: joined, people: joined.people };
    this.ctx.realtime.toUser(peer, 'call:to-group', { callId, ...payload });
    const prev = this.moved.get(peer);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => { if (this.moved.get(peer)?.timer === timer) this.moved.delete(peer); }, MOVED_GRACE_MS);
    timer.unref?.();
    this.moved.set(peer, { callId, roomId: joined.roomId, payload, timer });
    this.ctx.realtime.toUser(me, 'call:ended', { callId, reason: 'merged', durationSec });
    return { roomId: joined.roomId };
  }

  /** WebRTC offer / answer / ICE: relayed to the other participant only. */
  relay(me: string, callId: string, event: 'call:offer' | 'call:answer' | 'call:ice-candidate', data: Record<string, unknown>) {
    const call = this.get(callId);
    const peer = this.peerOf(call, me);
    if (me === call.callerId) call.tellCaller = false;
    this.ctx.realtime.toUser(peer, event, { callId, from: me, ...data });
  }

  /** Last socket of a user went away: ring the callee by push, or give anyone else a moment to come back (a short
   *  network change) before the call ends. */
  async onUserOffline(userId: string) {
    await Promise.all(this.clearUnseen(userId).map((c) => this.sendMissed(c).catch((err: Error) => logger.warn('missed call push failed', { err: err.message }))));
    const live: LiveCall[] = [];
    for (const call of this.callsOf(userId)) {
      if (call.state === 'ringing' && userId === call.calleeId) {
        await this.pushRingLater(call).catch((err: Error) => logger.warn('call push after disconnect failed', { callId: call.id, err: err.message }));
      } else live.push(call);
    }
    if (!live.length) return;
    const grace = this.ctx.config.callReconnectGraceMs;
    if (grace > 0) {
      this.clearGrace(userId);
      const t = setTimeout(() => {
        this.graces.delete(userId);
        if (this.ctx.presence.isOnline(userId)) return;
        for (const c of this.callsOf(userId)) {
          if (!(c.state === 'ringing' && c.calleeId === userId)) void this.end(userId, c.id, 'connection_lost').catch(() => {});
        }
      }, grace);
      t.unref?.();
      this.graces.set(userId, t);
      for (const call of live) if (call.state === 'ongoing') this.ctx.realtime.toUser(this.peerOf(call, userId), 'call:peer-reconnecting', { callId: call.id, from: userId });
      return;
    }
    for (const call of live) await this.end(userId, call.id, 'connection_lost').catch(() => {});
  }

  /** A socket of a user (re)connected: a dropped connection during a live call is back in time. */
  onUserOnline(userId: string) {
    // back already: their app loads the call log itself
    this.clearUnseen(userId);
    // moved into a group call while away: the one-time call:to-group again
    const mv = this.movedTo(userId);
    if (mv) this.ctx.realtime.toUser(userId, 'call:to-group', { ...mv, again: true });
    const mine = this.callsOf(userId);
    for (const call of mine) {
      if (call.callerId === userId) call.callerReturned = true;
      // answered while my connection was down: an app that only waits for this event would stay on "Calling…"
      if (call.state === 'ongoing' && call.callerId === userId && call.tellCaller) this.ctx.realtime.toUser(userId, 'call:accepted', { callId: call.id });
      if (call.state === 'ongoing') this.resendState(call, userId);
    }
    if (!this.graces.has(userId)) return;
    this.clearGrace(userId);
    for (const call of mine) if (call.state === 'ongoing') this.ctx.realtime.toUser(this.peerOf(call, userId), 'call:peer-reconnected', { callId: call.id, from: userId });
  }

  /** Back after a drop: the other side's hold, recording and camera now (a Resume may have been missed). */
  private resendState(call: LiveCall, userId: string) {
    const peer = this.peerOf(call, userId);
    const callId = call.id;
    this.ctx.realtime.toUser(userId, 'call:hold', { callId, from: peer, held: !!call.heldBy?.has(peer) });
    if (call.recording?.by === peer) this.ctx.realtime.toUser(userId, 'call:recording-started', { callId, by: peer, mode: call.recording.mode });
    const m = call.mediaOf?.get(peer);
    if (m) this.ctx.realtime.toUser(userId, 'call:media-state', { callId, from: peer, ...m, media: call.media });
  }

  /** Shutting down: these calls end now, in the call log too. */
  async close() {
    const ids = [...this.live.keys()];
    for (const c of this.live.values()) clearTimeout(c.timer);
    for (const t of this.graces.values()) clearTimeout(t);
    this.graces.clear();
    for (const to of [...this.unseen.keys()]) this.clearUnseen(to);
    this.live.clear();
    this.byUser.clear();
    await endCallRows(this.ctx, ids);
  }
}

/** Mark calls this server was running as over in the call log (it is stopping). */
export async function endCallRows(ctx: AppContext, ids: string[]) {
  if (!ids.length) return;
  const now = new Date();
  try {
    await ctx.db.update(calls).set({ state: endState, endedAt: now }).where(and(inArray(calls.id, ids), inArray(calls.state, ['ringing', 'ongoing'])));
    await ctx.db.update(callParticipants).set({ leftAt: now }).where(and(inArray(callParticipants.callId, ids), isNull(callParticipants.leftAt)));
  } catch (err) {
    logger.warn('closing calls failed', { err: (err as Error).message });
  }
}
const endState = sql`(case when ${calls.answeredAt} is null then 'missed' else 'ended' end)::call_state`;

/** Calls left "ongoing" by a server that crashed. Only day-old ones: another server on this database may be running
 *  newer ones. When they ended is unknown, so they get no duration. */
export async function closeStaleCalls(ctx: AppContext, now = new Date()) {
  await ctx.db
    .update(calls)
    .set({ state: endState, endedAt: sql`coalesce(${calls.answeredAt}, ${calls.startedAt})` })
    .where(and(inArray(calls.state, ['ringing', 'ongoing']), lt(calls.startedAt, new Date(now.getTime() - 86_400_000))));
}

/** Call log for the Calls tab (incoming / outgoing / missed, with duration). */
export async function callHistory(ctx: AppContext, me: string, limit = 100) {
  const mine = await ctx.db
    .select({ call: calls, joinedAt: callParticipants.joinedAt, leftAt: callParticipants.leftAt })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(and(eq(callParticipants.userId, me), isNull(callParticipants.hiddenAt)))
    .orderBy(desc(calls.startedAt))
    .limit(limit);
  if (!mine.length) return [];
  const ids = mine.map((m) => m.call.id);
  const others = await ctx.db.select({ callId: callParticipants.callId, userId: callParticipants.userId }).from(callParticipants).where(and(inArray(callParticipants.callId, ids), ne(callParticipants.userId, me)));
  const profiles = await publicProfiles(ctx, me, others.map((o) => o.userId));
  const live = ctx.groupCalls?.current(me);
  const ringingFor = live?.state === 'ringing' ? live.roomId : undefined;
  return mine.map(({ call, joinedAt, leftAt }) => {
    const outgoing = call.callerId === me;
    // in a group call others may have answered while I didn't: my own part counts
    const notJoined = call.isGroup && !outgoing && !joinedAt;
    const stillRinging = notJoined && ringingFor === call.id;
    // declining is the only way to leave before the end without having joined
    const declinedByMe = notJoined && !!leftAt && (!call.endedAt || leftAt < call.endedAt);
    const missedByMe = notJoined && !stillRinging && !declinedByMe && call.state !== 'ringing';
    const from = call.isGroup && joinedAt && call.answeredAt && joinedAt > call.answeredAt ? joinedAt : call.answeredAt;
    const until = call.isGroup && call.endedAt && leftAt && leftAt < call.endedAt ? leftAt : call.endedAt;
    const peers = others.filter((o) => o.callId === call.id).map((o) => profiles.get(o.userId)!).filter(Boolean);
    return {
      id: call.id,
      chatId: call.chatId,
      media: call.media,
      isGroup: call.isGroup,
      direction: outgoing ? ('outgoing' as const) : ('incoming' as const),
      state: missedByMe ? ('missed' as const) : declinedByMe ? ('declined' as const) : call.state,
      missed: missedByMe || (!outgoing && !declinedByMe && ['missed', 'cancelled', 'busy'].includes(call.state)),
      peer: call.isGroup ? null : (peers[0] ?? null),
      participants: call.isGroup ? peers : undefined,
      startedAt: call.startedAt.toISOString(),
      durationSec: from && until && !notJoined ? Math.max(0, Math.round((until.getTime() - from.getTime()) / 1000)) : 0,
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
