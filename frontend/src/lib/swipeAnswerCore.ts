/** Swipe-up-to-answer rules for the incoming call screen (pure, so tests can run them). */

/** how far up the answer button must travel, in dp */
export const SWIPE_ANSWER_DISTANCE = 110;
/** a quick flick upwards also answers, even if shorter */
export const SWIPE_ANSWER_VELOCITY = 0.9;
/** below this the touch counts as a tap, not a swipe */
export const TAP_SLOP = 8;

/** the button follows the finger upwards only, a little past the goal */
export const clampDrag = (dy: number) => Math.max(-SWIPE_ANSWER_DISTANCE * 1.25, Math.min(0, dy));

export type SwipeEnd = 'answer' | 'tap' | 'back';

/** what a released finger means: answer, a tap (show the hint), or spring back */
export function swipeEnd(dy: number, vy: number): SwipeEnd {
  if (dy <= -SWIPE_ANSWER_DISTANCE || (dy < -TAP_SLOP * 3 && vy <= -SWIPE_ANSWER_VELOCITY)) return 'answer';
  if (Math.abs(dy) < TAP_SLOP) return 'tap';
  return 'back';
}

/** 0 at rest, 1 at the goal; fades the arrows and the label as the button rises */
export const swipeProgress = (dy: number) => Math.min(1, Math.max(0, -dy / SWIPE_ANSWER_DISTANCE));
