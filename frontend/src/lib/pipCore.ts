/** Which call may shrink into PiP: video calls only (voice calls keep the ongoing-call notification). Pure. */
/** Never while I share my screen: the window would cover what the others are watching. */
export function pipWanted(s: { sharing?: boolean; direct?: { media: string; connected: boolean; held?: boolean } | null; room?: { media: string; joined: boolean } | null }): boolean {
  if (s.sharing) return false;
  if (s.direct) return s.direct.media === 'video' && s.direct.connected && !s.direct.held;
  return !!s.room && s.room.media === 'video' && s.room.joined;
}
