import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { callLinks, callParticipants, calls, chatMembers, chats, users } from '../db/schema.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { callTimings, declineToken, endCallRows, verifyDeclineToken, type CallManager } from './call.service.js';
import { blockedBetween, publicProfiles } from './user.service.js';
import { BurstLimit } from '../utils/burstLimit.js';
import type { CALL_REACTIONS } from '../validators/calls.js';

/** Mesh calls: every phone connects to every other, so keep it small (WhatsApp-like UI, no media server). */
export const MAX_CALL_PARTICIPANTS = 4;
/** A dead connection is noticed within about 30 s. */
const UNNOTICED_DROP_MS = 45_000;
/** moved into a room while offline: extra time to come back and rejoin (they learn of the room only then) */
export const MOVED_REJOIN_EXTRA_MS = 10_000;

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
  /** their app confirmed that it got the call */
  reached: Set<string>;
  /** rung again after declining or not answering */
  askedAgain: Set<string>;
  /** raised hands, in the order they went up */
  hands: Map<string, number>;
  /** people who put this call on hold to take a 1-to-1 call: still in it, no media */
  held: Set<string>;
  /** each member's last gcall:media, so newcomers and rejoiners see mute / camera / screen right away */
  /** lowData: they asked for light video and sound to them (Low data) */
  mediaOf: Map<string, { muted: boolean; video: boolean; screen: boolean; lowData?: boolean }>;
  answeredAt?: Date;
}

/** "Decline" on a group call's notification, with Vaanio closed: a token that can only decline that one room, for
 *  that one person. Same scheme as 1-to-1 calls, on a "gcall:" id so neither works for the other. */
export const groupDeclineToken = (secret: string, roomId: string, userId: string) => declineToken(secret, `gcall:${roomId}`, userId);
export const verifyGroupDeclineToken = (secret: string, roomId: string, token: string) => verifyDeclineToken(secret, `gcall:${roomId}`, token);

/** Group calls (up to 4 people) and call links. The server only keeps who's in which room and relays WebRTC offers
 *  / answers / ICE between two named participants — it never sees the media. */
export class GroupCallManager {
  private rooms = new Map<string, Room>();
  private byUser = new Map<string, string>();
  private byLink = new Map<string, string>();
  /** people in a call whose connection dropped: they leave when this runs out, unless their phone rejoins */
  private graces = new Map<string, NodeJS.Timeout>();
  /** links whose call is being started right now */
  private opening = new Map<string, Promise<Room>>();
  /** 5 reactions / hand toggles per 3 s per person */
  private reactLimit = new BurstLimit(5, 3_000);
  /** missed group calls sent into a connection that looked fine: pushed only if it drops soon (it may be dead) */
  private unseen = new Map<string, { send: () => void; timer: NodeJS.Timeout }[]>();
  private takeUnseen(userId: string) {
    const all = this.unseen.get(userId) ?? [];
    for (const u of all) clearTimeout(u.timer);
    this.unseen.delete(userId);
    return all;
  }
  /** tests only: throws at the end of ring() to act out a room that fails to open; never set in production */
  faultForTest?: (roomId: string) => void;
  constructor(private ctx: AppContext, private oneToOne: CallManager) {
    oneToOne.alsoBusy = (userId) => this.byUser.has(userId);
    oneToOne.groupOf = (userId) => {
      const r = this.rooms.get(this.byUser.get(userId) ?? '');
      return !r ? null : r.held.has(userId) ? 'held' : 'active';
    };
    oneToOne.holdGroup = (userId) => { const r = this.rooms.get(this.byUser.get(userId) ?? ''); if (r) this.setHeld(r, userId, true); };
    oneToOne.resumeGroup = (userId) => { const r = this.rooms.get(this.byUser.get(userId) ?? ''); if (r?.held.has(userId)) this.setHeld(r, userId, false); };
    oneToOne.leaveGroup = async (userId, roomId) => {
      if (!this.rooms.get(roomId)?.joined.has(userId)) return false;
      await this.leave(userId, roomId);
      return true;
    };
    oneToOne.groupRinging = (userId) => !!this.ringingRoom(userId);
    oneToOne.groupRoomFor = (userId, roomId) => this.roomFor(userId, roomId);
    oneToOne.declineGroupRinging = async (userId) => {
      for (const r of [...this.rooms.values()]) {
        if (!r.ringing.has(userId)) continue;
        await this.decline(userId, r.id).catch(() => {});
        this.ctx.realtime.toUser(userId, 'gcall:ended', { roomId: r.id, reason: 'declined' });
      }
    };
  }

  /** a room ringing for this person (other than `except`) */
  private ringingRoom(userId: string, except?: Room) {
    for (const r of this.rooms.values()) if (r !== except && r.ringing.has(userId)) return r;
    return null;
  }

  /** People with a block either way with anyone in the room (or earlier in the list) are left out, silently. */
  private async withoutBlocks(r: Room, ids: string[]) {
    const ok: string[] = [];
    for (const id of ids) {
      const others = [...this.everyone(r), ...ok].filter((u) => u !== id);
      if (!others.length || !(await blockedBetween(this.ctx.db, id, others)).size) ok.push(id);
    }
    return ok;
  }

  private clearGrace(userId: string) {
    clearTimeout(this.graces.get(userId));
    this.graces.delete(userId);
  }
  busy(userId: string) { return this.byUser.has(userId) || this.oneToOne.busy(userId); }
  /** the call I'm in, that rings for me, or that I'm waiting to be let into */
  current(me: string) {
    const joined = this.byUser.get(me);
    if (joined) return { roomId: joined, state: 'joined' as const };
    for (const r of this.rooms.values()) {
      if (r.ringing.has(me)) return { roomId: r.id, state: 'ringing' as const };
      if (r.knocking.has(me)) return { roomId: r.id, state: 'waiting' as const };
    }
    return null;
  }
  private room(roomId: string) {
    const r = this.rooms.get(roomId);
    if (!r) throw new AppError(404, 'call_not_found', 'This call has already ended');
    return r;
  }
  private isOpen(r: Room) { return this.rooms.get(r.id) === r; }
  private members(r: Room) { return [...r.joined]; }
  private everyone(r: Room) { return [...new Set([...r.joined, ...r.ringing.keys(), ...r.knocking])]; }
  private state(r: Room) {
    return {
      roomId: r.id, media: r.media, hostId: r.hostId, chatId: r.chatId, linkCode: r.linkCode, joined: this.members(r), ringing: [...r.ringing.keys()], knocking: [...r.knocking], hands: [...r.hands.keys()], onHold: [...r.held],
      // away: connection lost, place kept until they rejoin or the grace runs out
      away: this.members(r).filter((u) => this.graces.has(u)), peerMedia: Object.fromEntries(r.mediaOf),
    };
  }
  /** Room fields for a brand-new room. */
  private fresh() {
    return { ringing: new Map(), rangAt: new Map(), knocking: new Set<string>(), pushed: new Set<string>(), reached: new Set<string>(), askedAgain: new Set<string>(), hands: new Map(), held: new Set<string>(), mediaOf: new Map() };
  }
  /** Keep their place for `ms` (dropped connection, or a new one that hasn't rejoined yet); then they leave. */
  private startGrace(r: Room, userId: string, ms: number) {
    this.clearGrace(userId);
    const t = setTimeout(() => {
      if (this.graces.get(userId) !== t) return;
      this.graces.delete(userId);
      void this.leave(userId, r.id).catch(() => {});
    }, ms);
    t.unref?.();
    this.graces.set(userId, t);
    this.broadcast(r, 'gcall:state', this.state(r), userId);
  }
  /** Their phone is talking to us in this room: not away any more. */
  private present(r: Room, me: string) {
    if (!this.graces.has(me)) return;
    this.clearGrace(me);
    this.broadcast(r, 'gcall:state', this.state(r), me);
  }
  private broadcast(r: Room, event: string, data: Record<string, unknown>, except?: string) {
    this.ctx.realtime.toUsers(this.everyone(r).filter((u) => u !== except), event, { roomId: r.id, ...data });
    if (event === 'gcall:state') this.chatLive(r);
  }

  /** who's in a group chat's call, for its members' "Join" bar; sent only when that changes */
  private chatSent = new Map<string, string>();
  private chatLive(r: Room) {
    if (!r.chatId) return;
    const open = this.isOpen(r) && r.joined.size > 0;
    const key = open ? `${r.media}|${[...r.joined].sort().join(',')}` : '';
    if ((this.chatSent.get(r.id) ?? '') === key) return;
    if (key) this.chatSent.set(r.id, key); else this.chatSent.delete(r.id);
    const chatId = r.chatId;
    const data = open ? { chatId, roomId: r.id, media: r.media, joined: this.members(r), max: MAX_CALL_PARTICIPANTS } : { chatId, roomId: null, endedRoomId: r.id };
    void this.ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), isNull(chatMembers.leftAt)))
      .then((rows) => this.ctx.realtime.toUsers(rows.map((x) => x.id), 'gcall:chat-live', data))
      .catch((err) => logger.warn('group call chat notice failed', { err: (err as Error).message }));
  }

  private async isChatMember(chatId: string, me: string) {
    const [m] = await this.ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, me), isNull(chatMembers.leftAt))).limit(1);
    return !!m;
  }

  /** The group chat's running call, if any (the chat screen asks when it opens). */
  async chatCall(me: string, chatId: string) {
    if (!(await this.isChatMember(chatId, me))) throw forbidden('not_a_participant', 'You’re not in this group');
    const r = [...this.rooms.values()].find((x) => x.chatId === chatId && x.joined.size > 0);
    return r ? { chatId, roomId: r.id, media: r.media, joined: this.members(r), max: MAX_CALL_PARTICIPANTS } : { chatId, roomId: null };
  }

  /** Join the group chat's running call from the chat (WhatsApp's "Join"): members only, while there's room. */
  async joinChat(me: string, roomId: string) {
    const r = this.room(roomId);
    if (!r.chatId || !(await this.isChatMember(r.chatId, me))) throw forbidden('not_a_participant', 'You’re not in this group');
    if (r.joined.has(me)) throw conflict('already_in_call', 'You’re already on this call');
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');
    const others = () => this.everyone(r).filter((u) => u !== me);
    if (others().length >= MAX_CALL_PARTICIPANTS) throw conflict('call_full', `This call is full (${MAX_CALL_PARTICIPANTS} people)`);
    if ((await blockedBetween(this.ctx.db, me, others())).size) throw forbidden('user_unavailable', 'You can’t join this call');
    // checked again: someone may have come in, or it ended, while the database answered
    if (!r.ringing.has(me) && others().length >= MAX_CALL_PARTICIPANTS) throw conflict('call_full', `This call is full (${MAX_CALL_PARTICIPANTS} people)`);
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');
    return this.enter(r, me);
  }

  /** who may be rung: exists, not me, no block either way */
  private async callable(me: string, ids: string[]) {
    const unique = [...new Set(ids)].filter((id) => id !== me);
    const found = unique.length ? await this.ctx.db.select({ id: users.id }).from(users).where(inArray(users.id, unique)) : [];
    const known = new Set(found.map((f) => f.id));
    const blocked = await blockedBetween(this.ctx.db, me, [...known]);
    return unique.filter((id) => known.has(id) && !blocked.has(id)); // in the order they were picked
  }

  private async open(me: string, media: Media, opts: { chatId?: string | null; linkCode?: string | null; approval?: boolean }) {
    await this.oneToOne.dropForgotten(me);
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');
    const now = new Date();
    const [row] = await this.ctx.db.insert(calls).values({ callerId: me, chatId: opts.chatId ?? null, media, isGroup: true, state: 'ringing', startedAt: now }).returning();
    await this.ctx.db.insert(callParticipants).values({ callId: row.id, userId: me, joinedAt: now });
    if (this.busy(me)) {
      // another call started for me during that write
      await this.ctx.db.update(calls).set({ state: 'cancelled', endedAt: new Date() }).where(eq(calls.id, row.id));
      throw conflict('already_in_call', 'You’re already on a call');
    }
    const r: Room = { id: row.id, hostId: me, media, chatId: opts.chatId ?? null, linkCode: opts.linkCode ?? null, approval: !!opts.approval, joined: new Set([me]), ...this.fresh() };
    this.rooms.set(r.id, r);
    this.byUser.set(me, r.id);
    if (r.linkCode) this.byLink.set(r.linkCode, r.id);
    return r;
  }

  private async ring(r: Room, from: string, ids: string[]) {
    // people already in, ringing or knocking don't count twice (a double tap re-adds them: nothing to do)
    const newIds = ids.filter((id) => !r.joined.has(id) && !r.ringing.has(id) && !r.knocking.has(id));
    if (newIds.length > MAX_CALL_PARTICIPANTS - this.everyone(r).length) throw badRequest('too_many_participants', `Calls can have up to ${MAX_CALL_PARTICIPANTS} people`);
    // blocks between any two people in the call, not only with whoever rings them
    const fresh = await this.withoutBlocks(r, newIds);
    if (!fresh.length) return [];
    const profiles = await publicProfiles(this.ctx, from, [from, ...this.members(r)]);
    const fromP = profiles.get(from);
    const groupName = await this.groupName(r);
    this.room(r.id); // throws: it ended meanwhile
    await this.ctx.db.insert(callParticipants).values(fresh.map((userId) => ({ callId: r.id, userId })))
      // asked again after declining: not declined any more
      .onConflictDoUpdate({ target: [callParticipants.callId, callParticipants.userId], set: { leftAt: null }, setWhere: isNull(callParticipants.joinedAt) });
    if (!this.isOpen(r)) {
      // ended during that write: nobody rings, and people never rung get no "missed call" in their log
      const notRung = and(eq(callParticipants.callId, r.id), isNull(callParticipants.joinedAt));
      const never = fresh.filter((id) => !r.rangAt.has(id));
      if (never.length) await this.ctx.db.delete(callParticipants).where(and(notRung, inArray(callParticipants.userId, never)));
      await this.ctx.db.update(callParticipants).set({ leftAt: new Date() }).where(and(notRung, inArray(callParticipants.userId, fresh)));
      this.room(r.id);
    }
    const rung: string[] = [];
    const full: string[] = [];
    for (const id of fresh) {
      if (r.joined.has(id) || r.ringing.has(id)) continue; // joined or rung meanwhile
      // others took the last places meanwhile
      if (!r.knocking.has(id) && this.everyone(r).length >= MAX_CALL_PARTICIPANTS) { full.push(id); continue; }
      // busy, or already ringing for another call (1-to-1 or group)
      if (this.busy(id) || this.ringingRoom(id, r)) {
        this.ctx.realtime.toUser(id, 'call:missed', { callId: r.id, from, media: r.media, reason: 'busy', group: true });
        continue;
      }
      const t = setTimeout(() => void this.noAnswer(r.id, id), this.ctx.config.callRingTimeoutMs);
      t.unref?.();
      r.ringing.set(id, t);
      // asked again after declining: the phone must not take it for the ring it just stopped
      if (r.rangAt.has(id)) r.askedAgain.add(id);
      r.reached.delete(id);
      r.rangAt.set(id, Date.now());
      rung.push(id);
      const dt = groupDeclineToken(this.ctx.config.jwt.accessSecret, r.id, id);
      this.ctx.realtime.toUser(id, 'gcall:incoming', { ...this.state(r), from: fromP, participants: this.members(r).map((u) => profiles.get(u)).filter(Boolean), dt, ringUntil: this.ringUntil(r, id), sentAt: Date.now(), ...(r.askedAgain.has(id) ? { again: true } : {}) });
      if (!this.ctx.presence.isForeground(id)) {
        this.pushRing(r, id, from, fromP?.name, groupName);
      } else {
        // connected, but its app never said it rings (dead connection, or an older app): ring by push too
        const late = setTimeout(() => {
          if (this.isOpen(r) && r.ringing.get(id) === t && !r.reached.has(id) && !r.pushed.has(id)) this.pushRing(r, id, from, fromP?.name, groupName, true);
        }, callTimings.unreachedMs);
        late.unref?.();
      }
    }
    if (full.length) {
      const never = full.filter((id) => !r.rangAt.has(id)); // never rung: no "missed call" in their log
      if (never.length) await this.ctx.db.delete(callParticipants).where(and(eq(callParticipants.callId, r.id), isNull(callParticipants.joinedAt), inArray(callParticipants.userId, never)));
      if (!rung.length) throw badRequest('too_many_participants', `Calls can have up to ${MAX_CALL_PARTICIPANTS} people`);
    }
    this.faultForTest?.(r.id);
    this.broadcast(r, 'gcall:state', this.state(r));
    return rung;
  }

  private async groupName(r: Room) {
    if (!r.chatId) return '';
    return (await this.ctx.db.select({ title: chats.title }).from(chats).where(eq(chats.id, r.chatId)).limit(1))[0]?.title ?? '';
  }

  /** Their app got the call and rings (or shows it as silenced). */
  ringing(me: string, roomId: string) {
    const r = this.room(roomId);
    if (r.ringing.has(me)) r.reached.add(me);
    return { ok: true };
  }

  /** Vaanio is closed: the phone rings full-screen (Answer / Decline) from this push alone.
   *  `late`: the app looked open but never answered, so the phone rings even with Vaanio in front. */
  /** when this person's ringing stops (epoch ms) */
  private ringUntil(r: Room, id: string) { return (r.rangAt.get(id) ?? Date.now()) + this.ctx.config.callRingTimeoutMs; }

  private pushRing(r: Room, id: string, from: string, fromName: string | undefined, groupName: string, late = false) {
    const ttlSeconds = Math.ceil((this.ringUntil(r, id) - Date.now()) / 1000);
    if (ttlSeconds <= 0) return;
    r.pushed.add(id);
    const ring = r.ringing.get(id);
    void this.ctx.push.sendToUser(id, {
      title: fromName ?? 'Vaanio',
      // the phone writes this text in its own language (Notifier.kt); English is only a fallback
      body: `Incoming group ${r.media} call`,
      data: { type: 'group_call', roomId: r.id, chatId: r.chatId ?? '', media: r.media, callerId: from, groupName, dt: groupDeclineToken(this.ctx.config.jwt.accessSecret, r.id, id), ru: String(this.ringUntil(r, id)), sa: String(Date.now()), ...(late ? { late: '1' } : {}), ...(r.askedAgain.has(id) ? { again: '1' } : {}) },
      ttlSeconds,
    }, {
      still: () => this.isOpen(r) && r.ringing.get(id) === ring,
      // it never rang there: a later drop may push again
      onFailed: () => { if (r.ringing.get(id) === ring) r.pushed.delete(id); },
    });
  }

  /** A ringing phone's connection dropped (it may have been dead for a while): ring by push instead. */
  private async pushRingLater(r: Room, id: string) {
    const [groupName, profiles] = await Promise.all([this.groupName(r), publicProfiles(this.ctx, id, [r.hostId])]);
    // already rung by push (and not failed): no second ring
    if (!this.rooms.get(r.id)?.ringing.has(id) || this.ctx.presence.isOnline(id) || r.pushed.has(id)) return;
    this.pushRing(r, id, r.hostId, profiles.get(r.hostId)?.name, groupName);
  }

  /** "Add participant" on a live 1-to-1 call (CallManager.addPeople): the call becomes a room with the same id,
   *  both people already in it (not rung again), and the people added are rung. */
  async adoptOneToOne(c: { callId: string; hostId: string; peerId: string; media: Media; answeredAt: Date; video?: Record<string, boolean> }, invitees: string[]) {
    const r: Room = { id: c.callId, hostId: c.hostId, media: c.media, chatId: null, linkCode: null, approval: false, joined: new Set([c.hostId, c.peerId]), ...this.fresh(), answeredAt: c.answeredAt };
    for (const id of [c.hostId, c.peerId]) r.mediaOf.set(id, { muted: false, video: !!c.video?.[id], screen: false });
    this.rooms.set(r.id, r);
    this.byUser.set(c.hostId, r.id);
    this.byUser.set(c.peerId, r.id);
    let rung: string[];
    try {
      rung = await this.ring(r, c.hostId, invitees);
      // nobody rings: no group call (Add participant keeps the 1-to-1 call)
      if (!rung.length) throw conflict('busy', invitees.length === 1 ? 'They’re on another call' : 'They’re all on other calls');
    } catch (err) {
      for (const t of r.ringing.values()) clearTimeout(t);
      // anyone already rung stops ringing: the room never opened
      const rungNow = [...r.ringing.keys()];
      r.ringing.clear();
      this.rooms.delete(r.id);
      for (const id of [c.hostId, c.peerId]) if (this.byUser.get(id) === r.id) this.byUser.delete(id);
      if (rungNow.length) this.ctx.realtime.toUsers(rungNow, 'gcall:ended', { roomId: r.id, reason: 'ended', durationSec: 0 });
      throw err;
    }
    // someone was reconnecting when the call became a group: the same moment to come back
    // (longer for them: they may not know of the room until their phone is back and rejoins)
    for (const id of [c.hostId, c.peerId]) if (!this.ctx.presence.isOnline(id)) void this.onUserOffline(id, this.ctx.config.callReconnectGraceMs + MOVED_REJOIN_EXTRA_MS);
    // each person's camera as it was in the 1-to-1 call (their phone keeps it)
    return { room: { ...this.state(r), ...(c.video ? { video: c.video } : {}) }, rung };
  }

  /** Merge: can this person (on a 1-to-1 call with `hostId`) join the host's room? Throws the reason if not. */
  async canAdmit(hostId: string, userId: string) {
    const r = this.room(this.byUser.get(hostId) ?? '');
    if (this.byUser.has(userId)) throw conflict('in_group_call', 'They’re in another group call');
    if (!r.ringing.has(userId) && this.everyone(r).length >= MAX_CALL_PARTICIPANTS) {
      throw badRequest('too_many_participants', `Calls can have up to ${MAX_CALL_PARTICIPANTS} people`);
    }
    if (!(await this.withoutBlocks(r, [userId])).length) throw forbidden('user_unavailable', 'This person can’t be added to the call');
    return r;
  }

  /** Merge: they join the host's room straight away (they're already calling, so no ring) and offer everyone. */
  async admitFromCall(hostId: string, userId: string, video: boolean) {
    const r = await this.canAdmit(hostId, userId);
    r.mediaOf.set(userId, { muted: false, video: r.media === 'video' && video, screen: false });
    return this.enter(r, userId);
  }

  /** Start a call with up to 3 people (or a group chat's members). */
  async start(me: string, input: { userIds?: string[]; chatId?: string; media: Media }) {
    let ids = input.userIds ?? [];
    if (input.chatId) {
      const [m] = await this.ctx.db.select().from(chatMembers).where(and(eq(chatMembers.chatId, input.chatId), eq(chatMembers.userId, me), isNull(chatMembers.leftAt)));
      if (!m) throw forbidden('not_a_participant', 'You’re not in this group');
      const rows = await this.ctx.db.select({ id: chatMembers.userId }).from(chatMembers).where(and(eq(chatMembers.chatId, input.chatId), isNull(chatMembers.leftAt)));
      // a bigger group: the caller picks who to ring, and only its members count
      const picked = input.userIds?.length ? new Set(input.userIds) : null;
      ids = rows.map((r) => r.id).filter((id) => id !== me && (!picked || picked.has(id)));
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
    // a 1-to-1 call that only rings here is declined: answering this one wins
    const direct = this.oneToOne.all(me);
    if (direct.length && direct.every((c) => c.state === 'ringing' && c.role === 'callee')) await this.oneToOne.declineRinging(me);
    if (this.busy(me)) throw conflict('already_in_call', 'You’re already on a call');
    if (r.ringing.get(me) !== t) throw conflict('cannot_accept', 'This call can’t be answered');
    clearTimeout(t);
    r.ringing.delete(me);
    r.pushed.delete(me);
    return this.enter(r, me);
  }

  private async enter(r: Room, me: string) {
    // it may have ended while the caller was checking: joining it would leave me "busy" for good
    this.room(r.id);
    // joined by link while it rang here: that ring (and any knock) ends, or its timeout would "miss" me mid-call
    const ring = r.ringing.get(me);
    if (ring) { clearTimeout(ring); r.ringing.delete(me); }
    r.pushed.delete(me);
    r.knocking.delete(me);
    const now = new Date();
    r.joined.add(me);
    this.byUser.set(me, r.id);
    await this.ctx.db.insert(callParticipants).values({ callId: r.id, userId: me, joinedAt: now }).onConflictDoUpdate({ target: [callParticipants.callId, callParticipants.userId], set: { joinedAt: now, leftAt: null } });
    if (!this.isOpen(r)) {
      await this.ctx.db.update(callParticipants).set({ leftAt: new Date() }).where(and(eq(callParticipants.callId, r.id), eq(callParticipants.userId, me)));
      this.room(r.id); // throws: it ended meanwhile
    }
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
    // left without joining = declined (the call log reads it)
    await this.ctx.db.update(callParticipants).set({ leftAt: new Date(Date.now() - 1) }).where(and(eq(callParticipants.callId, r.id), eq(callParticipants.userId, me), isNull(callParticipants.joinedAt)));
    await this.maybeClose(r);
    return { ok: true };
  }

  /** "Decline" on the group call notification (verified token): stops ringing this person like Decline in the app,
   *  and tells their own app (if it runs in the background) that the ringing is over. */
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
    const pushed = r.pushed.delete(userId);
    // an app in front that rang stops over its connection; one that never answered may be unreachable
    if (r.reached.has(userId) && (!pushed || this.ctx.presence.isForeground(userId))) return;
    const send = () => void this.ctx.db.select({ name: users.name }).from(users).where(eq(users.id, r.hostId))
      .then(([host]) => this.ctx.push.sendToUser(userId, {
        title: host?.name ?? 'Vaanio',
        body: `Missed group ${r.media} call`,
        data: { type: 'missed_call', callId: r.id, media: r.media, callerId: r.hostId, group: '1' },
      }))
      .catch((err) => logger.warn('group call missed push failed', { err: (err as Error).message }));
    // never rung by push and its app is in front: it got call:missed over the connection, unless that was dead
    if (!pushed && this.ctx.presence.isForeground(userId)) {
      const timer = setTimeout(() => {
        const left = (this.unseen.get(userId) ?? []).filter((u) => u.timer !== timer);
        if (left.length) this.unseen.set(userId, left);
        else this.unseen.delete(userId);
      }, UNNOTICED_DROP_MS);
      timer.unref?.();
      this.unseen.set(userId, [...(this.unseen.get(userId) ?? []), { send, timer }].slice(-10));
      return;
    }
    send();
  }

  /** The gcall:incoming payload again (plus the group's name), while a group call rings for this person. */
  async incomingFor(userId: string): Promise<Record<string, unknown> | null> {
    const r = [...this.rooms.values()].find((x) => x.ringing.has(userId));
    if (!r) return null;
    const [profiles, groupName] = await Promise.all([publicProfiles(this.ctx, userId, [r.hostId, ...this.members(r)]), this.groupName(r)]);
    if (!this.rooms.get(r.id)?.ringing.has(userId)) return null;
    return {
      ...this.state(r), from: profiles.get(r.hostId), participants: this.members(r).map((u) => profiles.get(u)).filter(Boolean), groupName,
      dt: groupDeclineToken(this.ctx.config.jwt.accessSecret, r.id, userId), ringUntil: this.ringUntil(r, userId), sentAt: Date.now(), ...(r.askedAgain.has(userId) ? { again: true } : {}),
    };
  }

  /** The app (re)connected while a group call rings for this person (e.g. opened from the call notification): ring
   *  again so the incoming-call screen can open and Answer works. */
  redeliver(userId: string) {
    // back: their app loads the call log itself
    this.takeUnseen(userId);
    const r = [...this.rooms.values()].find((x) => x.ringing.has(userId));
    if (!r) return;
    void publicProfiles(this.ctx, userId, [r.hostId, ...this.members(r)]).then((profiles) => {
      if (!this.rooms.get(r.id)?.ringing.has(userId)) return;
      this.ctx.realtime.toUser(userId, 'gcall:incoming', { ...this.state(r), from: profiles.get(r.hostId), participants: this.members(r).map((u) => profiles.get(u)).filter(Boolean), dt: groupDeclineToken(this.ctx.config.jwt.accessSecret, r.id, userId), ringUntil: this.ringUntil(r, userId), sentAt: Date.now(), ...(r.askedAgain.has(userId) ? { again: true } : {}) });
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
    if (!this.rooms.has(roomId) && this.byUser.get(me) === roomId) this.byUser.delete(me);
    const r = this.room(roomId);
    if (r.knocking.delete(me)) {
      this.broadcast(r, 'gcall:state', this.state(r));
      return { ok: true };
    }
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    r.joined.delete(me);
    r.hands.delete(me);
    r.held.delete(me);
    r.mediaOf.delete(me);
    this.clearGrace(me);
    if (this.byUser.get(me) === r.id) this.byUser.delete(me);
    // the host left: the longest-present person admits newcomers now (before the others are told)
    // someone connected and not on hold, so knocks get answered
    if (r.hostId === me && r.joined.size) r.hostId = [...r.joined].find((u) => !this.graces.has(u) && !r.held.has(u)) ?? [...r.joined][0];
    await this.ctx.db.update(callParticipants).set({ leftAt: new Date() }).where(and(eq(callParticipants.callId, r.id), eq(callParticipants.userId, me)));
    this.broadcast(r, 'gcall:left', { userId: me });
    this.broadcast(r, 'gcall:state', this.state(r));
    await this.maybeClose(r);
    return { ok: true };
  }

  /** A call ends when nobody is left to talk to (a link call stays open while anyone waits in it). */
  private async maybeClose(r: Room) {
    // closed already (two people left at once): no second "ended" or missed-call push
    if (!this.isOpen(r)) return;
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
    this.chatLive(r);
  }

  /** Add people while in the call (anyone in it). */
  async add(me: string, roomId: string, userIds: string[]) {
    const r = this.room(roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    // ring() also leaves out anyone with a block with someone else in the call
    const ok = await this.callable(me, userIds);
    if (!ok.length) throw forbidden('user_unavailable', userIds.length === 1 ? 'This person can’t be added to the call' : 'These people can’t be added to the call');
    const rung = await this.ring(r, me, ok);
    // already in the call or ringing (a double tap), or left out over a block: fine; refused because busy: say so
    if (!rung.length && ok.some((id) => !r.joined.has(id) && !r.ringing.has(id) && (this.busy(id) || !!this.ringingRoom(id, r)))) {
      throw conflict('busy', ok.length === 1 ? 'They’re on another call' : 'They’re all on other calls');
    }
    return { rung };
  }

  /** WebRTC offer / answer / ICE between two people in the same room. */
  signal(me: string, d: { roomId: string; to: string; kind: 'offer' | 'answer' | 'ice'; sdp?: unknown; candidate?: unknown }) {
    const r = this.room(d.roomId);
    if (!r.joined.has(me) || !r.joined.has(d.to)) throw forbidden('not_in_call', 'You’re not part of this call');
    this.present(r, me);
    this.ctx.realtime.toUser(d.to, 'gcall:signal', { roomId: r.id, from: me, kind: d.kind, sdp: d.sdp, candidate: d.candidate });
    return { ok: true };
  }

  /** muted / camera off — shown on everyone's tile */
  media(me: string, d: { roomId: string; muted: boolean; video: boolean; screen?: boolean; lowData?: boolean }) {
    const r = this.room(d.roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    this.present(r, me);
    r.mediaOf.set(me, { muted: d.muted, video: d.video, screen: !!d.screen, lowData: !!d.lowData });
    this.broadcast(r, 'gcall:media', { userId: me, muted: d.muted, video: d.video, screen: !!d.screen, lowData: !!d.lowData }, me);
    return { ok: true };
  }

  /** A reaction floats up on my tile for everyone else in the call. */
  react(me: string, d: { roomId: string; emoji: (typeof CALL_REACTIONS)[number] }) {
    const r = this.room(d.roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    if (!this.reactLimit.take(me)) throw new AppError(429, 'rate_limited', 'Slow down a little');
    this.ctx.realtime.toUsers(this.members(r).filter((u) => u !== me), 'gcall:react', { roomId: r.id, userId: me, emoji: d.emoji });
    return { ok: true };
  }

  /** Ask someone in the call to mute (WhatsApp-style): their app mutes its own mic and they can unmute. */
  mutePeer(me: string, d: { roomId: string; userId: string }) {
    const r = this.room(d.roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    if (d.userId === me || !r.joined.has(d.userId)) throw badRequest('not_in_call', 'They’re not in this call');
    if (!this.reactLimit.take(me)) throw new AppError(429, 'rate_limited', 'Slow down a little');
    this.ctx.realtime.toUser(d.userId, 'gcall:muted-by', { roomId: r.id, by: me });
    return { ok: true };
  }

  /** Raise / lower my hand; everyone gets the hands in the order they went up. */
  hand(me: string, d: { roomId: string; raised: boolean }) {
    const r = this.room(d.roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    if (d.raised === r.hands.has(me)) return { hands: [...r.hands.keys()] };
    if (!this.reactLimit.take(me)) throw new AppError(429, 'rate_limited', 'Slow down a little');
    if (d.raised) r.hands.set(me, Date.now());
    else r.hands.delete(me);
    const hands = [...r.hands.keys()];
    this.broadcast(r, 'gcall:hand', { userId: me, raised: d.raised, hands }, me);
    return { hands };
  }

  /** Hold my place in the call to take a 1-to-1 call, or come back. Coming back puts my live 1-to-1 call on hold. */
  hold(me: string, roomId: string, held: boolean, external = false) {
    const r = this.room(roomId);
    if (!r.joined.has(me)) throw forbidden('not_in_call', 'You’re not part of this call');
    if (held === r.held.has(me)) return { held, swapped: null };
    // a 1-to-1 call that rings for me or is live, or a call in another app (the phone brings the room back)
    if (held && !external && !this.oneToOne.all(me).length) throw conflict('no_call', 'There’s no call to switch to');
    const swapped = held || external ? null : this.oneToOne.holdForGroup(me);
    this.setHeld(r, me, held);
    return { held, swapped };
  }

  /** Everyone in the room (me included, for my other phones) sees "On hold" on my tile. */
  private setHeld(r: Room, me: string, held: boolean) {
    if (held) r.held.add(me);
    else r.held.delete(me);
    this.ctx.realtime.toUsers(this.members(r), 'gcall:hold', { roomId: r.id, userId: me, held, onHold: [...r.held] });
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
  async joinLink(me: string, code: string): Promise<ReturnType<GroupCallManager['state']> & { peers: string[]; waiting: boolean }> {
    const l = await this.link(code);
    if ((await blockedBetween(this.ctx.db, me, [l.creatorId])).has(l.creatorId)) throw forbidden('user_unavailable', 'You can’t join this call');
    const roomId = this.byLink.get(code);
    let r = roomId ? this.rooms.get(roomId) : undefined;
    if (r?.joined.has(me)) {
      // back after the app closed: keep my place, and the others drop the dead connection before my new offers
      if (this.graces.has(me)) {
        this.clearGrace(me);
        this.broadcast(r, 'gcall:left', { userId: me }, me);
        this.broadcast(r, 'gcall:state', this.state(r), me);
      }
      return { ...this.state(r), peers: this.members(r).filter((u) => u !== me), waiting: false };
    }
    if (!r) {
      // someone else is starting this link's call right now: join theirs
      const starting = this.opening.get(code);
      if (starting) {
        await starting.catch(() => {});
        return this.joinLink(me, code);
      }
      // the first person in starts the call; with approval on, only the link's creator can open it
      if (l.requireApproval && l.creatorId !== me) {
        throw conflict('host_not_here', 'The call hasn’t started yet — the host must join first');
      }
      const opened = this.open(me, l.media, { linkCode: code, approval: l.requireApproval });
      this.opening.set(code, opened);
      try {
        r = await opened;
      } finally {
        this.opening.delete(code);
      }
      return { ...this.state(r), peers: [], waiting: false };
    }
    // still knocking (the app reconnected): keep my place in the queue, it isn't counted twice
    if (r.knocking.has(me)) {
      const who = (await publicProfiles(this.ctx, r.hostId, [me])).get(me);
      this.ctx.realtime.toUser(r.hostId, 'gcall:knock', { roomId: r.id, user: who });
      return { ...this.state(r), peers: [], waiting: true };
    }
    const room = r;
    const others = () => this.everyone(room).filter((u) => u !== me);
    const checkSpace = () => { if (others().length >= MAX_CALL_PARTICIPANTS) throw conflict('call_full', `This call is full (${MAX_CALL_PARTICIPANTS} people)`); };
    checkSpace();
    // a block either way with anyone in the call: the same answer as for the creator
    if ((await blockedBetween(this.ctx.db, me, others())).size) throw forbidden('user_unavailable', 'You can’t join this call');
    // the last person left meanwhile: start again (the link opens a new call)
    if (!this.isOpen(r)) return this.joinLink(me, code);
    checkSpace();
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
    // someone they have a block with came in while they waited
    const blocked = allow && (await blockedBetween(this.ctx.db, userId, this.everyone(r))).size > 0;
    if (!this.isOpen(r)) {
      this.ctx.realtime.toUser(userId, 'gcall:ended', { roomId: r.id, reason: 'ended' });
      this.room(r.id); // throws: the call ended meanwhile
    }
    // they took another call while waiting
    const busy = this.busy(userId);
    if (!allow || busy || blocked || this.everyone(r).length >= MAX_CALL_PARTICIPANTS) {
      this.ctx.realtime.toUser(userId, 'gcall:ended', { roomId: r.id, reason: 'not_admitted' });
      this.broadcast(r, 'gcall:state', this.state(r));
      if (allow && busy) throw conflict('busy', 'They’re on another call');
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
    this.present(r, me);
    return { ...this.state(r), peers: this.members(r).filter((u) => u !== me) };
  }

  /** A new connection while in a room: its phone must rejoin (or signal) within the grace. A restarted app never
   *  does, and would otherwise stay in the room for good when the old connection's drop went unnoticed. */
  onUserOnline(userId: string) {
    const r = this.rooms.get(this.byUser.get(userId) ?? '');
    if (r?.joined.has(userId)) this.startGrace(r, userId, this.ctx.config.callReconnectGraceMs || MOVED_REJOIN_EXTRA_MS);
  }

  /** "Add participant" moved this person here: the room as it is now; they offer everyone (earlier offers were lost). */
  roomFor(userId: string, roomId: string) {
    const r = this.rooms.get(roomId);
    return r?.joined.has(userId) ? { ...this.state(r), peers: this.members(r).filter((u) => u !== userId) } : null;
  }

  /** Last socket gone: keep their place for a moment (a network change), ring by push, or stop knocking. */
  async onUserOffline(userId: string, grace = this.ctx.config.callReconnectGraceMs) {
    for (const u of this.takeUnseen(userId)) u.send();
    const roomId = this.byUser.get(userId);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (room?.joined.has(userId) && grace > 0) this.startGrace(room, userId, grace);
    else if (roomId) await this.leave(userId, roomId).catch(() => {});
    for (const r of this.rooms.values()) {
      if (r.ringing.has(userId)) await this.pushRingLater(r, userId).catch((err: Error) => logger.warn('group call push after disconnect failed', { err: err.message }));
    }
    for (const r of this.rooms.values()) if (r.knocking.has(userId)) await this.leave(userId, r.id).catch(() => {});
  }

  /** Shutting down: these calls end now, in the call log too. */
  async close() {
    const ids = [...this.rooms.keys()];
    for (const r of this.rooms.values()) for (const t of r.ringing.values()) clearTimeout(t);
    for (const t of this.graces.values()) clearTimeout(t);
    this.graces.clear();
    this.rooms.clear();
    this.byUser.clear();
    this.byLink.clear();
    await endCallRows(this.ctx, ids);
  }
}
