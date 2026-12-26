import type { OngoingAction } from './nativeCall';

export type OngoingStep = 'endDirect' | 'leaveRoom' | 'muteDirect' | 'unmuteDirect' | 'muteRoom' | 'unmuteRoom' | 'none';

/** What a notification button does: the 1-to-1 call is the one in front when both exist (a room held for it). */
export function ongoingStep(action: OngoingAction, has: { direct: boolean; room: boolean }): OngoingStep {
  const target = has.direct ? 'Direct' : has.room ? 'Room' : null;
  if (!target) return 'none';
  if (action === 'hangup') return target === 'Direct' ? 'endDirect' : 'leaveRoom';
  return `${action}${target}` as OngoingStep;
}
