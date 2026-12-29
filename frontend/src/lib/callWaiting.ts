import type { ActiveCall, IncomingCall } from '@/data/types';
import { t } from '@/i18n';

/** What the call-waiting sheet offers for a call ringing while I'm on another. Pure. */
export interface WaitingChoice {
  /** it rings during a call: the waiting sheet, not the full ringing screen */
  waiting: boolean;
  /** "Hold & accept": the current 1-to-1 call, or the group call room, goes on hold (nothing already held) */
  canHold: boolean;
  /** what "End & accept" ends */
  ends: 'call' | 'group' | null;
}

export function waitingChoice(inc: IncomingCall | null, active: ActiveCall | null, held: ActiveCall | null, inGroupRoom: boolean, groupHeld = false): WaitingChoice {
  if (!inc) return { waiting: false, canHold: false, ends: null };
  const onCall = !!active?.callId && active.callId !== inc.callId;
  const waiting = onCall || inGroupRoom || !!held?.callId;
  const ends = onCall ? 'call' : inGroupRoom ? 'group' : null;
  const canHold = onCall
    ? !inGroupRoom && !held?.callId && active!.phase === 'connected' && active!.media !== 'group'
    // a group call room holds my place (one held at a time: not while it's held already)
    : inGroupRoom && !groupHeld && !held?.callId;
  return { waiting, canHold, ends };
}

/** the label for the held-call strip on the call screen */
export function heldLabel(name: string, heldByPeer?: boolean): string {
  return heldByPeer ? t('callExtras.nameOnHoldByThem', { name }) : t('callExtras.nameOnHold', { name });
}

/** "Add to group call": a call ringing (or taken, group call on hold) while I'm in a group call room with space.
 *  Not while another 1-to-1 call is also in play: one merge source at a time. */
export function canMergeIntoGroup(
  callId: string | undefined, active: ActiveCall | null, held: ActiveCall | null, roomPeople: number, maxPeople: number,
): boolean {
  if (!callId || roomPeople < 1 || roomPeople >= maxPeople) return false;
  // the merged call is the ringing one (nothing else live) or my live 1-to-1 call (the group call is on hold)
  const otherLive = [active, held].some((c) => c?.callId && c.callId !== callId);
  return !otherLive;
}
