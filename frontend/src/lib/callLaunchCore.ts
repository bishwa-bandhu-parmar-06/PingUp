/** Answer pressed on the call notification or the lock-screen call screen: where PingUp opens (pure, unit-tested). */

export interface AnswerAction { action: string; callId: string; callerId: string; media: string; group?: boolean }

const ID = /^[0-9a-f-]{36}$/i;

/** The answering screen waits this long for the call to reach the app before giving up. */
export const ANSWER_WAIT_MS = 20_000;

/** A 1-to-1 Answer opens the call screen straight away, "Connecting…" until the call arrives and is answered.
 *  null: not an answer (group calls answer from their own screen once the call arrives). */
export function answerRoute(a: AnswerAction | null | undefined) {
  if (!a || a.action !== 'answer' || a.group || !ID.test(a.callId) || !ID.test(a.callerId)) return null;
  return {
    pathname: '/call/incoming' as const,
    params: { id: a.callerId, media: a.media === 'video' ? 'video' : 'voice', callId: a.callId, answer: '1' },
  };
}

/** The incoming screen closes when the call stopped ringing, except while an Answer is still waiting for it. */
export function incomingShouldClose(o: { callId: string | null; ringing: boolean; handled: boolean; answering: boolean; rang: boolean }) {
  if (!o.callId || o.handled || o.ringing) return false;
  return !(o.answering && !o.rang);
}
