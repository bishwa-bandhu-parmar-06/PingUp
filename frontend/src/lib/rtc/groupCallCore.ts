/** Group call rules without React or WebRTC (pure — unit tested). */
import { t } from '@/i18n/core';

/** mesh calls: every phone connects to every other, so a room holds at most this many people */
export const MAX_ROOM_PEOPLE = 4;

type Ack = { ok: true } | { ok: false; error: { code: string } };

/** waits before each resend of a refused call signal (offer, answer, ICE candidate) */
export const SIGNAL_RETRY_MS = [200, 500, 1000] as const;
/** worth sending again: the server was busy or the reply got lost */
export const retryableSignal = (code: string | undefined) => code === 'rate_limited' || code === 'offline' || code === 'timeout';

/** Sends, and sends again after short waits while the server refuses for a passing reason; `still` stops a stale resend. */
export async function sendWithRetry<A extends Ack>(
  send: () => Promise<A | undefined>,
  opts: { still: () => boolean; wait?: (ms: number) => Promise<void>; delays?: readonly number[] },
): Promise<A | undefined> {
  const wait = opts.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let r = await send();
  for (const ms of opts.delays ?? SIGNAL_RETRY_MS) {
    if (!r || r.ok || !retryableSignal(r.error.code)) return r;
    await wait(ms);
    if (!opts.still()) return r;
    r = await send();
  }
  return r;
}

/** everyone who takes a place in the room: in it, rung, or asking to be let in (as the server counts) */
export const roomPeople = (room: { joined: readonly string[]; ringing: readonly string[]; knocking?: readonly string[] }) =>
  [...new Set([...room.joined, ...room.ringing, ...(room.knocking ?? [])])];
/** places still free in a room of `max` people */
export const roomLeft = (room: Parameters<typeof roomPeople>[0], max: number) => Math.max(0, max - roomPeople(room).length);

/** Why people couldn't be added to a call, in the app's language. */
export function addErrorText(code: string | undefined, max: number): string {
  switch (code) {
    case 'busy': return t('callExtras.addBusy');
    case 'too_many_participants': return t('calls.callsMax', { max });
    case 'user_unavailable': return t('callExtras.addUnavailable');
    case 'in_group_call': return t('callExtras.leaveHeldGroup');
    case 'no_participants': return t('callExtras.addNobody');
    case 'on_hold': return t('callExtras.resumeFirst');
    default: return t('callExtras.addFailed');
  }
}

/** Added, but some weren't rung (on another call): what to tell, or null when everyone rings. */
export function notRungText(picked: readonly string[], rung: readonly string[] | undefined, nameOf: (id: string) => string): string | null {
  if (!rung) return null; // an older server doesn't say
  const missed = picked.filter((id) => !rung.includes(id));
  if (!missed.length) return null;
  return missed.length === 1 ? t('callExtras.addNotRung', { name: nameOf(missed[0]) }) : t('callExtras.addSomeNotRung');
}

/** The 1-to-1 call is gone from the server: the room it became (I missed "call:to-group"), or null when it ended. */
export function lostCallRoom(callId: string, group: { roomId?: string; state?: string; callId?: string } | null | undefined): { roomId: string; state: 'joined' | 'moving' } | null {
  if (!group?.roomId || (group.roomId !== callId && group.callId !== callId)) return null;
  return group.state === 'joined' || group.state === 'moving' ? { roomId: group.roomId, state: group.state } : null;
}

/* ---------------- mesh media: negotiation, repair and bandwidth (pure) ---------------- */
export type LinkQuality = 'good' | 'fair' | 'poor';

/** When both offer at once, the higher id gives way (rolls back and answers). */
export const politeTo = (me: string, other: string) => me > other;

/** an offer still unanswered after this is taken as lost */
export const STALE_OFFER_MS = 6_000;
/** times an unanswered offer is sent again before the repair timers take over */
export const MAX_OFFER_RESENDS = 2;

/** Before making an offer: go ahead, wait for the answer already coming (a restart runs after it), or roll a
 *  stuck exchange back first. A young offer is never rolled back: its answer would land on the new one. */
export function offerStep(signaling: string | undefined, restart: boolean, pendingMs: number): 'offer' | 'skip' | 'after-answer' | 'rollback' {
  if (signaling === 'stable') return 'offer';
  if (signaling === 'have-local-offer') return pendingMs >= STALE_OFFER_MS ? 'rollback' : restart ? 'after-answer' : 'skip';
  if (signaling === 'have-remote-offer') return 'rollback';
  return 'skip'; // closed
}

/** An offer came in: answer it, answer again (a resent copy), keep mine (they give way), or give way to theirs. */
export function incomingOfferStep(signaling: string | undefined, polite: boolean, duplicate: boolean): 'answer' | 'resend-answer' | 'keep-mine' | 'rollback-answer' {
  if (duplicate && signaling === 'stable') return 'resend-answer';
  if (signaling === 'have-local-offer') return polite ? 'rollback-answer' : 'keep-mine';
  return 'answer';
}

/** An answer only fits an offer of mine still waiting for one; a late or repeated one is dropped. After an ICE
 *  restart offer, an answer still carrying their old ICE name belongs to an earlier offer. */
export function answerFits(signaling: string | undefined, o: { restart?: boolean; ufrag?: string; theirs?: string } = {}): boolean {
  if (signaling !== 'have-local-offer') return false;
  return !(o.restart && o.ufrag && o.theirs && o.ufrag === o.theirs);
}

/** Wait before an ICE restart: the side that wins glare starts it; the other steps in later in case it can't. */
export function restartDelay(conn: 'disconnected' | 'failed', me: string, other: string): number {
  const first = !politeTo(me, other);
  if (conn === 'failed') return first ? 0 : 10_000;
  return first ? 4_000 : 9_000;
}

export interface MeshEncoding { active: boolean; maxBitrate: number; maxFramerate: number; scaleResolutionDownBy: number }
const CAMERA: Record<LinkQuality, [number, number, number][]> = {
  // [bitrate, fps, scale] for 1, 2 and 3 copies (capture: see cameraCapture); a weak link loses
  // sharpness before smoothness, so motion never drops to a slideshow
  good: [[650_000, 20, 1], [400_000, 15, 1], [260_000, 15, 1]],
  fair: [[350_000, 15, 1.5], [230_000, 15, 1.25], [170_000, 12, 1.25]],
  poor: [[130_000, 12, 2], [110_000, 10, 1.5], [100_000, 10, 1.5]],
};
/** Camera capture for how many people I send to: with 2 or more, capture only what is sent (less CPU, heat). */
export function cameraCapture(peers: number): { width: number; height: number; frameRate: number } {
  return peers >= 2 ? { width: 320, height: 240, frameRate: 15 } : { width: 480, height: 360, frameRate: 20 };
}
const SCREEN: Record<LinkQuality, [number, number, number][]> = {
  good: [[900_000, 12, 1], [650_000, 10, 1], [500_000, 8, 1]],
  fair: [[550_000, 10, 1.25], [400_000, 8, 1.25], [300_000, 6, 1.25]],
  poor: [[250_000, 5, 1.5], [220_000, 5, 1.5], [180_000, 4, 1.5]],
};
/** My video to one person: the uplink carries up to 3 copies, and a weak link gets less, so voice keeps room. */
export function meshVideo(peers: number, q: LinkQuality, screen: boolean): MeshEncoding {
  const row = (screen ? SCREEN : CAMERA)[q];
  const [maxBitrate, maxFramerate, scaleResolutionDownBy] = row[Math.min(Math.max(peers, 1), row.length) - 1];
  return { active: true, maxBitrate, maxFramerate, scaleResolutionDownBy };
}
/** camera video drops frames or sharpness as needed; a shared screen keeps its text sharp */
export const meshDegradation = (screen: boolean) => (screen ? 'maintain-resolution' : 'balanced');

/* ---------------- active speaker (pure) ---------------- */
/** audioLevel (0..1) above this is someone talking; half of it keeps the current speaker (no flicker) */
export const SPEAK_LEVEL = 0.04;

/** The loudest person talking now, or the one still talking a little, else nobody. */
export function pickSpeaker(levels: Record<string, number>, prev: string | null): string | null {
  let best: string | null = null;
  let top = SPEAK_LEVEL;
  for (const [id, l] of Object.entries(levels)) if (l > top) { best = id; top = l; }
  if (best) return best;
  return prev && (levels[prev] ?? 0) > SPEAK_LEVEL / 2 ? prev : null;
}

/** From one connection's stats: what I hear from them, and my own microphone's level. */
export function audioLevels(entries: Iterable<{ type: string; kind?: string; mediaType?: string; audioLevel?: number }>): { heard: number; mine: number | null } {
  let heard = 0;
  let mine: number | null = null;
  for (const e of entries) {
    if ((e.kind ?? e.mediaType) !== 'audio' || typeof e.audioLevel !== 'number') continue;
    if (e.type === 'inbound-rtp') heard = Math.max(heard, e.audioLevel);
    else if (e.type === 'media-source') mine = Math.max(mine ?? 0, e.audioLevel);
  }
  return { heard, mine };
}
