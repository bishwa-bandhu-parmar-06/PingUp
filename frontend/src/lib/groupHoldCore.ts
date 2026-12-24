/** Holding a group call to take a 1-to-1 call. Pure, so it's unit-tested. */

/** my microphone / camera track: off while held, else what I chose before (mute and camera survive the hold) */
export function trackOn(kind: 'audio' | 'video', room: { muted: boolean; video: boolean }, held: boolean): boolean {
  if (held) return false;
  return kind === 'audio' ? !room.muted : room.video;
}

/** I'm on hold in this room (the server's list) */
export const isHeld = (onHold: readonly string[] | undefined, me: string) => !!me && !!onHold?.includes(me);

/** The 1-to-1 side is over: bring the held group call back? Only when no 1-to-1 call is left, active or held,
 *  and none is being answered right now (Hold & accept still waiting for the server). */
export function shouldResumeGroup(groupHeld: boolean, active: { callId?: string } | null, held: { callId?: string } | null, answering = false): boolean {
  return groupHeld && !active?.callId && !held?.callId && !answering;
}
