let directCallId: string | null = null;
/** The 1-to-1 call going on: the crash screen has no app state left to ask. */
export const noteDirectCall = (callId: string | null) => { directCallId = callId; };

interface Deps {
  /** the group call room, if any */
  roomId: string | null;
  emit: (event: string, data: Record<string, unknown>) => Promise<unknown>;
  stopMedia: () => void;
  releasePhone: () => void;
}

/** The app's screens crashed: the call ends here, and the other people are told so they don't wait. */
export function endCallsAfterCrash({ roomId, emit, stopMedia, releasePhone }: Deps) {
  const callId = directCallId;
  directCallId = null;
  if (callId) void emit('call:end', { callId }).catch(() => {});
  if (roomId) void emit('gcall:leave', { roomId }).catch(() => {});
  stopMedia();
  releasePhone();
}
