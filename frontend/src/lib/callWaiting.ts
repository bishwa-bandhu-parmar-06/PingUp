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
