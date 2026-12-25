/** Audio focus during a PingUp call (no permissions): another app's call taking the sound holds the call, and
 *  its end resumes it, like WhatsApp. Pure; callFocus host runs it (src/components/CallTelecomHost.tsx). */

/** what Android said about our audio focus (CallFocus.kt) */
export type FocusKind = 'gain' | 'loss' | 'transient' | 'duck';
/** the phone's audio mode then (whoever owns it) */
export type AudioMode = 'normal' | 'ringtone' | 'in_call' | 'in_communication' | 'call_screening' | 'other';

/** a loss shorter than this (a notification chime, PingUp's own short sounds) never holds the call */
export const HOLD_AFTER_MS = 1_500;

export interface FocusMachine {
  lost: boolean;
  lostSince: number;
  mode: AudioMode;
  /** held by us because of another app (its focus, or Telecom asking) — only this is resumed by itself */
  autoHeld: boolean;
  /** the store showed the call held since: un-held after that means someone resumed it by hand */
  heldSeen: boolean;
  /** resumed by hand while the focus was still lost: no hold again until the focus came back once */
  waived: boolean;
}

export interface FocusCtx {
  /** the call is connected (1-to-1) or joined (group); never while ringing or connecting */
  connected: boolean;
  /** the call is on hold by me now (by hand, call waiting, or by us) */
  held: boolean;
  /** Telecom runs the call: it asks for hold itself (onSetCallInactive), so focus never holds it */
  telecom: boolean;
  /** PingUp's own ring / call-waiting beep is playing */
  ringing: boolean;
}

export type FocusInput =
  | { type: 'focus'; focus: FocusKind; mode: AudioMode }
  | { type: 'tick' }
  | { type: 'telecomHold' }
  | { type: 'telecomResume' }
  | { type: 'holdFailed' };

export interface FocusStep {
  next: FocusMachine;
  action: 'hold' | 'resume' | null;
  /** call again (tick) at this time: a loss may become a hold then */
  wakeAt: number | null;
}

export const initialFocus: FocusMachine = { lost: false, lostSince: 0, mode: 'normal', autoHeld: false, heldSeen: false, waived: false };

export function focusStep(m: FocusMachine, ctx: FocusCtx, input: FocusInput, now: number): FocusStep {
  const s: FocusMachine = { ...m };
  let action: FocusStep['action'] = null;

  // the call isn't up (any more): nothing of ours is on hold
  if (!ctx.connected) {
    if (input.type === 'focus') applyFocus(s, input, now);
    return { next: { ...s, autoHeld: false, heldSeen: false }, action: null, wakeAt: null };
  }
  if (s.autoHeld) {
    if (ctx.held) s.heldSeen = true;
    // resumed by hand meanwhile: the call is the person's again
    else if (s.heldSeen) { s.autoHeld = false; s.heldSeen = false; s.waived = s.lost; }
  }

  switch (input.type) {
    case 'focus':
      if (input.focus === 'gain' && s.autoHeld) {
        action = 'resume';
        s.autoHeld = false;
        s.heldSeen = false;
      }
      applyFocus(s, input, now);
      break;
    case 'telecomHold':
      // a call held by hand stays the person's: it isn't resumed when the other call ends
      if (!ctx.held && !s.autoHeld) { action = 'hold'; s.autoHeld = true; s.heldSeen = false; }
      break;
    case 'telecomResume':
      if (s.autoHeld || ctx.held) { action = 'resume'; s.autoHeld = false; s.heldSeen = false; }
      break;
    case 'holdFailed':
      s.autoHeld = false;
      s.heldSeen = false;
      // try again after another full wait
      if (s.lost) s.lostSince = now;
      break;
    case 'tick':
      break;
  }

  let wakeAt: number | null = null;
  if (!action && s.lost && !s.waived && !s.autoHeld && !ctx.held && !ctx.telecom && !ctx.ringing && s.mode !== 'ringtone') {
    const due = s.lostSince + HOLD_AFTER_MS;
    if (now >= due) { action = 'hold'; s.autoHeld = true; s.heldSeen = false; }
    else wakeAt = due;
  }
  return { next: s, action, wakeAt };
}

function applyFocus(s: FocusMachine, input: { focus: FocusKind; mode: AudioMode }, now: number) {
  s.mode = input.mode;
  if (input.focus === 'duck') return;
  if (input.focus === 'gain') { s.lost = false; s.waived = false; return; }
  if (!s.lost) { s.lost = true; s.lostSince = now; }
}

/** PingUp's own ring ended while the focus was lost: the wait starts again (its sound may have been the cause). */
export function ringEnded(m: FocusMachine, now: number): FocusMachine {
  return m.lost ? { ...m, lostSince: now } : m;
}
