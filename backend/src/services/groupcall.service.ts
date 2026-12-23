import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { callLinks, callParticipants, calls, chatMembers, chats, users } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { declineToken, verifyDeclineToken, type CallManager } from './call.service.js';
import { blockedBetween, publicProfiles } from './user.service.js';

/** Mesh calls: every phone connects to every other, so keep it small (WhatsApp-like UI, no media server). */
export const MAX_CALL_PARTICIPANTS = 4;

type Media = 'voice' | 'video';
interface Room {
  id: string; // = calls.id
  hostId: string;
  media: Media;
  chatId: string | null;
  linkCode: string | null;
  approval: boolean;
  joined: Set<string>;
  ringing: Map<string, NodeJS.Timeout>;
  /** when each phone started ringing */
  rangAt: Map<string, number>;
  /** link joiners waiting for the host to let them in */
  knocking: Set<string>;
  /** rung through a push (app closed): told by push when the ringing stops, so the notification goes */
  pushed: Set<string>;
  answeredAt?: Date;
}

/**
 * "Decline" on a group call's notification, with PingUp closed: a token that can only decline that one
 * room, for that one person. Same scheme as 1-to-1 calls, on a "gcall:" id so neither works for the other.
 */
export const groupDeclineToken = (secret: string, roomId: string, userId: string) => declineToken(secret, `gcall:${roomId}`, userId);
export const verifyGroupDeclineToken = (secret: string, roomId: string, token: string) => verifyDeclineToken(secret, `gcall:${roomId}`, token);

/**
 * Group calls (up to 4 people) and call links. The server only keeps who's in which room and relays
 * WebRTC offers / answers / ICE between two named participants — it never sees the media.
 * Rooms live in memory (one instance), the DB keeps the call log like 1-to-1 calls.
 */
export class GroupCallManager {
  private rooms = new Map<string, Room>();
  private byUser = new Map<string, string>();
  private byLink = new Map<string, string>();
  /** people in a call whose connection dropped: they leave when this runs out, unless their phone rejoins */
  private graces = new Map<string, NodeJS.Timeout>();
  constructor(private ctx: AppContext, private oneToOne: CallManager) {
    oneToOne.alsoBusy = (userId) => this.byUser.has(userId);
  }

  private clearGrace(userId: string) {
    clearTimeout(this.graces.get(userId));
    this.graces.delete(userId);
  }
  busy(userId: string) { return this.byUser.has(userId) || this.oneToOne.busy(userId); }
  private room(roomId: string) {
    const r = this.rooms.get(roomId);
    if (!r) throw new AppError(404, 'call_not_found', 'This call has already ended');
    return r;
  }
  private members(r: Room) { return [...r.joined]; }
  private everyone(r: Room) { return [...new Set([...r.joined, ...r.ringing.keys(), ...r.knocking])]; }
  private state(r: Room) {
    return { roomId: r.id, media: r.media, hostId: r.hostId, chatId: r.chatId, linkCode: r.linkCode, joined: this.members(r), ringing: [...r.ringing.keys()], knocking: [...r.knocking] };
  }
  private broadcast(r: Room, event: string, data: Record<string, unknown>, except?: string) {
    this.ctx.realtime.toUsers(this.everyone(r).filter((u) => u !== except), event, { roomId: r.id, ...data });
  }

  /** who may be rung: exists, not me, no block either way */
  private async callable(me: string, ids: string[]) {
    const unique = [...new Set(ids)].filter((id) => id !== me);
    const found = unique.length ? await this.ctx.db.select({ id: users.id }).from(users).where(inArray(users.id, unique)) : [];
    const blocked = await blockedBetween(this.ctx.db, me, found.map((f) => f.id));
    return found.map((f) => f.id).filter((id) => !blocked.has(id));
  }

  private async open(me: string, media: Media, opts: { chatId?: string | null; linkCode?: string | null; approval?: boolean }) {
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');
    const now = new Date();
    const [row] = await this.ctx.db.insert(calls).values({ callerId: me, chatId: opts.chatId ?? null, media, isGroup: true, state: 'ringing', startedAt: now }).returning();
    await this.ctx.db.insert(callParticipants).values({ callId: row.id, userId: me, joinedAt: now });
    if (this.busy(me)) {
      // another call started for me during that write
      await this.ctx.db.update(calls).set({ state: 'cancelled', endedAt: new Date() }).where(eq(calls.id, row.id));
      throw conflict('already_in_call', 'You’re already on a call');
    }
    const r: Room = { id: row.id, hostId: me, media, chatId: opts.chatId ?? null, linkCode: opts.linkCode ?? null, approval: !!opts.approval, joined: new Set([me]), ringing: new Map(), rangAt: new Map(), knocking: new Set(), pushed: new Set() };
    this.rooms.set(r.id, r);
    this.byUser.set(me, r.id);
    if (r.linkCode) this.byLink.set(r.linkCode, r.id);
    return r;
  }

  private async ring(r: Room, from: string, ids: string[]) {
    const room = MAX_CALL_PARTICIPANTS - this.everyone(r).length;
    if (ids.length > room) throw badRequest('too_many_participants', `Calls can have up to ${MAX_CALL_PARTICIPANTS} people`);
    const fresh = ids.filter((id) => !r.joined.has(id) && !r.ringing.has(id));
    if (!fresh.length) return [];
    await this.ctx.db.insert(callParticipants).values(fresh.map((userId) => ({ callId: r.id, userId }))).onConflictDoNothing();
    const profiles = await publicProfiles(this.ctx, from, [from, ...this.members(r)]);
    const fromP = profiles.get(from);
    const groupName = await this.groupName(r);
    const rung: string[] = [];
    for (const id of fresh) {
      if (this.busy(id)) {
        this.ctx.realtime.toUser(id, 'call:missed', { callId: r.id, from, media: r.media, reason: 'busy', group: true });
        continue;
      }
      const t = setTimeout(() => void this.noAnswer(r.id, id), this.ctx.config.callRingTimeoutMs);
      t.unref?.();
      r.ringing.set(id, t);
      r.rangAt.set(id, Date.now());
      rung.push(id);
      const dt = groupDeclineToken(this.ctx.config.jwt.accessSecret, r.id, id);
      this.ctx.realtime.toUser(id, 'gcall:incoming', { ...this.state(r), from: fromP, participants: this.members(r).map((u) => profiles.get(u)).filter(Boolean), dt });
      if (!this.ctx.presence.isOnline(id)) {
        this.pushRing(r, id, from, fromP?.name, groupName);
      }
    }
    this.broadcast(r, 'gcall:state', this.state(r));
    return rung;
  }

  private async groupName(r: Room) {
    if (!r.chatId) return '';
    return (await this.ctx.db.select({ title: chats.title }).from(chats).where(eq(chats.id, r.chatId)).limit(1))[0]?.title ?? '';
  }

  /** PingUp is closed: the phone rings full-screen (Answer / Decline) from this push alone. */
  private pushRing(r: Room, id: string, from: string, fromName: string | undefined, groupName: string) {
    const ttlSeconds = Math.ceil(((r.rangAt.get(id) ?? Date.now()) + this.ctx.config.callRingTimeoutMs - Date.now()) / 1000);
    if (ttlSeconds <= 0) return;
    r.pushed.add(id);
    void this.ctx.push.sendToUser(id, {
      title: fromName ?? 'PingUp',
      body: `Incoming group ${r.media} call`,
      data: { type: 'group_call', roomId: r.id, chatId: r.chatId ?? '', media: r.media, callerId: from, groupName, dt: groupDeclineToken(this.ctx.config.jwt.accessSecret, r.id, id) },
      ttlSeconds,
      collapseKey: `gcall:${r.id}`,
    });
  }

  /** A ringing phone's connection dropped (it may have been dead for a while): ring by push instead. */
  private async pushRingLater(r: Room, id: string) {
    const [groupName, profiles] = await Promise.all([this.groupName(r), publicProfiles(this.ctx, id, [r.hostId])]);
    if (!this.rooms.get(r.id)?.ringing.has(id) || this.ctx.presence.isOnline(id)) return;
    this.pushRing(r, id, r.hostId, profiles.get(r.hostId)?.name, groupName);
  }

  /**
   * "Add participant" on a live 1-to-1 call (CallManager.addPeople): the call becomes a room with the
   * same id, both people already in it (not rung again), and the people added are rung.
   */
  async adoptOneToOne(c: { callId: string; hostId: string; peerId: string; media: Media; answeredAt: Date }, invitees: string[]) {
    const r: Room = { id: c.callId, hostId: c.hostId, media: c.media, chatId: null, linkCode: null, approval: false, joined: new Set([c.hostId, c.peerId]), ringing: new Map(), rangAt: new Map(), knocking: new Set(), pushed: new Set(), answeredAt: c.answeredAt };
    this.rooms.set(r.id, r);
    this.byUser.set(c.hostId, r.id);
    this.byUser.set(c.peerId, r.id);
    const rung = await this.ring(r, c.hostId, invitees);
    return { room: this.state(r), rung };
  }

  /** Start a call with up to 3 people (or a group chat's members). */
  async start(me: string, input: { userIds?: string[]; chatId?: string; media: Media }) {
    let ids = input.userIds ?? [];
    if (input.chatId) {
      const [m] = await this.ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, input.chatId), eq(chatMembers.userId, me), isNull(chatMembers.leftAt)));
      if (!m) throw forbidden('not_a_participant', 'You’re not in this group');
      const rows = await this.ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, input.chatId), isNull(chatMembers.leftAt)));
      ids = rows.map((r) => r.id).filter((id) => id !== me);
      if (ids.length + 1 > MAX_CALL_PARTICIPANTS) throw badRequest('too_many_participants', `Group calls can have up to ${MAX_CALL_PARTICIPANTS} people — pick who to call`);
    }
    const ok = await this.callable(me, ids);
    if (!ok.length) throw badRequest('no_participants', 'Pick at least one person you can call');
    if (ok.length + 1 > MAX_CALL_PARTICIPANTS) throw badRequest('too_many_participants', `Calls can have up to ${MAX_CALL_PARTICIPANTS} people`);
    const r = await this.open(me, input.media, { chatId: input.chatId ?? null });
    let rung: string[];
    try {
      rung = await this.ring(r, me, ok);
    } catch (err) {
      await this.maybeClose(r).catch(() => {}); // never leave the caller stuck in an empty call
      throw err;
    }
    if (!rung.length) {
      await this.maybeClose(r);
      throw conflict('busy', ok.length === 1 ? 'They’re on another call' : 'They’re all on other calls');
    }
    return this.state(r);
  }

  /** Answer: join the room. The joiner sends offers to everyone already in it. */
  async accept(me: string, roomId: string) {
    const r = this.room(roomId);
    const t = r.ringing.get(me);
    if (!t) throw conflict('cannot_accept', 'This call can’t be answered');
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');
    clearTimeout(t);
    r.ringing.delete(me);
    r.pushed.delete(me);
    return this.enter(r, me);
  }

  private async enter(r: Room, me: string) {
    const now = new Date();
    r.joined.add(me);
    this.byUser.set(me, r.id);
    await this.ctx.db.insert(callParticipants).values({ callId: r.id, userId: me, joinedAt: now }).onConflictDoUpdate({ target: [callParticipants.callId, callParticipants.userId], set: { joinedAt: now, leftAt: null } });
    if (!r.answeredAt && r.joined.size > 1) {
      r.answeredAt = now;
      await this.ctx.db.update(calls).set({ state: 'ongoing', answeredAt: now }).where(eq(calls.id, r.id));
    }
    this.broadcast(r, 'gcall:joined', { userId: me }, me);
    this.broadcast(r, 'gcall:state', this.state(r));
    const profiles = await publicProfiles(this.ctx, me, this.everyone(r));
    return { ...this.state(r), peers: this.members(r).filter((u) => u !== me), people: [...profiles.values()] };
  }

  async decline(me: string, roomId: string) {
    const r = this.room(roomId);
    const t = r.ringing.get(me);
    if (!t) return { ok: true };
    clearTimeout(t);
    r.ringing.delete(me);
    r.pushed.delete(me);
    this.broadcast(r, 'gcall:declined', { userId: me });
    this.broadcast(r, 'gcall:state', this.state(r));
    await this.maybeClose(r);
    return { ok: true };
  }

  /**
   * "Decline" on the group call notification (verified token): stops ringing this person like Decline in
   * the app, and tells their own app (if it runs in the background) that the ringing is over.
   */
  async declineFromPush(roomId: string, token: string) {
    const userId = verifyGroupDeclineToken(this.ctx.config.jwt.accessSecret, roomId, token);
    if (!userId) throw forbidden('invalid_token', 'This link can’t decline the call');
    if (!this.rooms.get(roomId)?.ringing.has(userId)) return { declined: false };
    await this.decline(userId, roomId);
    this.ctx.realtime.toUser(userId, 'gcall:ended', { roomId, reason: 'declined' });
    return { declined: true };
  }

  /** Someone rung by push stopped ringing without answering: their phone drops the call notification. */
  private pushMissed(r: Room, userId: string) {
    if (!r.pushed.delete(userId) || this.ctx.presence.isOnline(userId)) return;
    void this.ctx.db.select({ name: users.name }).from(users).where(eq(users.id, r.hostId))
      .then(([host]) => this.ctx.push.sendToUser(userId, {
        title: host?.name ?? 'PingUp',
        body: `Missed group ${r.media} call`,
        data: { type: 'missed_call', callId: r.id, media: r.media, callerId: r.hostId, group: '1' },
        collapseKey: `gcall:${r.id}`,
      }))
      .catch((err) => logger.warn('group call missed push failed', { err: (err as Error).message }));
  }

  /**
   * The app (re)connected while a group call rings for this person (e.g. opened from the call
   * notification): ring again so the incoming-call screen can open and Answer works.
   */
  redeliver(userId: string) {
    const r = [...this.rooms.values()].find((x) => x.ringing.has(userId));
    if (!r) return;
    void publicProfiles(this.ctx, userId, [r.hostId, ...this.members(r)]).then((profiles) => {
      if (!this.rooms.get(r.id)?.ringing.has(userId)) return;
      this.ctx.realtime.toUser(userId, 'gcall:incoming', { ...this.state(r), from: profiles.get(r.hostId), participants: this.members(r).map((u) => profiles.get(u)).filter(Boolean), dt: groupDeclineToken(this.ctx.config.jwt.accessSecret, r.id, userId) });
    }).catch(() => {});
  }

  private async noAnswer(roomId: string, userId: string) {
    const r = this.rooms.get(roomId);
    if (!r || !r.ringing.has(userId)) return;
    r.ringing.delete(userId);
    this.pushMissed(r, userId);
    this.ctx.realtime.toUser(userId, 'call:missed', { callId: r.id, from: r.hostId, media: r.media, group: true });
    this.ctx.realtime.toUser(userId, 'gcall:ended', { roomId: r.id, reason: 'no_answer' });
    this.broadcast(r, 'gcall:state', this.state(r));
    await this.maybeClose(r).catch((err) => logger.warn('group call close failed', { err: (err as Error).message }));
  }

  async leave(me: string, roomId: string) {
    const r = this.room(roomId);
    if (r.knocking.delete(me)) {
      this.broadcast(r, 'gcall:state', this.state(r));
      return { ok: true };
    }
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    r.joined.delete(me);
    this.clearGrace(me);
    if (this.byUser.get(me) === r.id) this.byUser.delete(me);
    // the host left: the longest-present person admits newcomers now (before the others are told)
    if (r.hostId === me && r.joined.size) r.hostId = [...r.joined][0];
    await this.ctx.db.update(callParticipants).set({ leftAt: new Date() }).where(and(eq(callParticipants.callId, r.id), eq(callParticipants.userId, me)));
    this.broadcast(r, 'gcall:left', { userId: me });
    this.broadcast(r, 'gcall:state', this.state(r));
    await this.maybeClose(r);
    return { ok: true };
  }

  /** A call ends when nobody is left to talk to (a link call stays open while anyone waits in it). */
  private async maybeClose(r: Room) {
    const alone = r.joined.size <= 1 && r.ringing.size === 0 && r.knocking.size === 0;
    const keepLinkOpen = !!r.linkCode && r.joined.size === 1;
    if (r.joined.size > 0 && (!alone || keepLinkOpen)) return;
    for (const t of r.ringing.values()) clearTimeout(t);
    for (const u of r.ringing.keys()) this.pushMissed(r, u);
    const last =[...r.joined, ...r.ringing.keys(), ...r.knocking];
    this.rooms.delete(r.id);
    if (r.linkCode && this.byLink.get(r.linkCode) === r.id) this.byLink.delete(r.linkCode);
    for (const u of r.joined) {
      this.clearGrace(u);
      if (this.byUser.get(u) === r.id) this.byUser.delete(u);
    }
    const now = new Date();
    await this.ctx.db.update(calls).set({ state: r.answeredAt ? 'ended' : 'missed', endedAt: now }).where(eq(calls.id, r.id));
    await this.ctx.db.update(callParticipants).set({ leftAt: now }).where(and(eq(callParticipants.callId, r.id), isNull(callParticipants.leftAt)));
    this.ctx.realtime.toUsers(last, 'gcall:ended', { roomId: r.id, reason: 'ended', durationSec: r.answeredAt ? Math.round((now.getTime() - r.answeredAt.getTime()) / 1000) : 0 });
  }

  /** Add people while in the call (anyone in it). */
  async add(me: string, roomId: string, userIds: string[]) {
    const r = this.room(roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    const ok = await this.callable(me, userIds);
    const rung = await this.ring(r, me, ok);
    return { rung };
  }

  /** WebRTC offer / answer / ICE between two people in the same room. */
  signal(me: string, d: { roomId: string; to: string; kind: 'offer' | 'answer' | 'ice'; sdp?: unknown; candidate?: unknown }) {
    const r = this.room(d.roomId);
    if (!r.joined.has(me) || !r.joined.has(d.to)) throw forbidden('not_in_call', 'You’re not part of this call');
    this.ctx.realtime.toUser(d.to, 'gcall:signal', { roomId: r.id, from: me, kind: d.kind, sdp: d.sdp, candidate: d.candidate });
    return { ok: true };
  }

  /** muted / camera off — shown on everyone's tile */
  media(me: string, d: { roomId: string; muted: boolean; video: boolean }) {
    const r = this.room(d.roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    this.broadcast(r, 'gcall:media', { userId: me, muted: d.muted, video: d.video }, me);
    return { ok: true };
  }

  /* ---------------- call links ---------------- */
  private async link(code: string) {
    const [l] = await this.ctx.db.select().from(callLinks).where(eq(callLinks.code, code)).limit(1);
    if (!l || l.revokedAt) throw notFound('Call link');
    return l;
  }

  async linkPreview(me: string, code: string) {
    const l = await this.link(code);
    const roomId = this.byLink.get(code);
    const r = roomId ? this.rooms.get(roomId) : undefined;
    const ids = [l.creatorId, ...(r ? this.members(r) : [])];
    const profiles = await publicProfiles(this.ctx, me, [...new Set(ids)]);
    return {
      code, media: l.media, requireApproval: l.requireApproval, mine: l.creatorId === me,
      creator: profiles.get(l.creatorId) ?? null,
      active: !!r, inCall: r ? this.members(r).map((u) => profiles.get(u)).filter(Boolean) : [],
    };
  }

  /** Open a call link: join its call (starting it if nobody's there), or knock when approval is on. */
  async joinLink(me: string, code: string) {
    const l = await this.link(code);
    if ((await blockedBetween(this.ctx.db, me, [l.creatorId])).has(l.creatorId)) throw forbidden('user_unavailable', 'You can’t join this call');
    const roomId = this.byLink.get(code);
    let r = roomId ? this.rooms.get(roomId) : undefined;
    if (r?.joined.has(me)) return { ...this.state(r), peers: this.members(r).filter((u) => u !== me), waiting: false };
    if (!r) {
      // the first person in starts the call; with approval on, only the link's creator can open it
      if (l.requireApproval && l.creatorId !== me) {
        throw conflict('host_not_here', 'The call hasn’t started yet — the host must join first');
      }
      r = await this.open(me, l.media, { linkCode: code, approval: l.requireApproval });
      return { ...this.state(r), peers: [], waiting: false };
    }
    if (this.everyone(r).length >= MAX_CALL_PARTICIPANTS) throw conflict('call_full', `This call is full (${MAX_CALL_PARTICIPANTS} people)`);
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');
    if (r.approval && me !== l.creatorId) {
      r.knocking.add(me);
      const who = (await publicProfiles(this.ctx, r.hostId, [me])).get(me);
      this.ctx.realtime.toUser(r.hostId, 'gcall:knock', { roomId: r.id, user: who });
      this.broadcast(r, 'gcall:state', this.state(r));
      return { ...this.state(r), peers: [], waiting: true };
    }
    const entered = await this.enter(r, me);
    return { ...entered, waiting: false };
  }

  /** The host lets a link joiner in (or not). */
  async admit(me: string, roomId: string, userId: string, allow: boolean) {
    const r = this.room(roomId);
    if (r.hostId !== me) throw forbidden('host_only', 'Only the host can let people in');
    if (!r.knocking.delete(userId)) return { ok: true };
    if (!allow || this.everyone(r).length >= MAX_CALL_PARTICIPANTS + 1) {
      this.ctx.realtime.toUser(userId, 'gcall:ended', { roomId: r.id, reason: 'not_admitted' });
      this.broadcast(r, 'gcall:state', this.state(r));
      return { ok: true };
    }
    const entered = await this.enter(r, userId);
    this.ctx.realtime.toUser(userId, 'gcall:admitted', entered);
    return { ok: true };
  }

  /** The phone's connection is back during a call: still in it (the phone restarts its media), or it ended. Only
   *  this keeps the place, not the connection itself: a restarted app has no call any more. */
  rejoin(me: string, roomId: string) {
    const r = this.room(roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    this.clearGrace(me);
    return { ...this.state(r), peers: this.members(r).filter((u) => u !== me) };
  }

  /** Last socket gone: keep their place for a moment (a network change), ring by push, or stop knocking. */
  async onUserOffline(userId: string) {
    const roomId = this.byUser.get(userId);
    const grace = this.ctx.config.callReconnectGraceMs;
    if (roomId && grace > 0) {
      this.clearGrace(userId);
      const t = setTimeout(() => {
        this.graces.delete(userId);
        void this.leave(userId, roomId).catch(() => {});
      }, grace);
      t.unref?.();
      this.graces.set(userId, t);
    } else if (roomId) await this.leave(userId, roomId).catch(() => {});
    for (const r of this.rooms.values()) {
      if (r.ringing.has(userId)) await this.pushRingLater(r, userId).catch((err: Error) => logger.warn('group call push after disconnect failed', { err: err.message }));
    }
    for (const r of this.rooms.values()) if (r.knocking.has(userId)) await this.leave(userId, r.id).catch(() => {});
  }

  close() {
    for (const r of this.rooms.values()) for (const t of r.ringing.values()) clearTimeout(t);
    for (const t of this.graces.values()) clearTimeout(t);
    this.graces.clear();
    this.rooms.clear();
    this.byUser.clear();
    this.byLink.clear();
  }
}
