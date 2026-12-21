import type { ActiveCall } from '@/data/types';
import type { CallPrefs } from '@/store/reducer';

/**
 * Consented call recording — what this phone does when the call state changes (pure, unit tested).
 *
 * The server only relays consent signals; the recording itself happens on the recorder's phone, and it
 * starts only after the other person has been told (call:recording-started reaches them first). If they
 * decline, the partial file is discarded, never saved.
 */
export interface RecordingStep {
  /** start the local recorder / stop and keep the file / stop and delete the file */
  recorder: 'start' | 'save' | 'discard' | null;
  /** a recording just started on either side → audible chime + haptic on this phone */
  chime: boolean;
}

type CallLike = Pick<ActiveCall, 'callId' | 'recording' | 'recordingEnded'> | null | undefined;

export function recordingTransition(prev: CallLike, next: CallLike): RecordingStep {
  const sameCall = !!prev && !!next && prev.callId === next.callId;
  const before = sameCall ? prev?.recording : undefined;
  const after = next?.recording;
  const wasMine = prev?.recording?.by === 'me';
  let recorder: RecordingStep['recorder'] = null;
  if (after?.by === 'me' && !(sameCall && wasMine)) recorder = 'start';
  else if (wasMine && (!sameCall || after?.by !== 'me')) recorder = sameCall && next?.recordingEnded === 'declined' ? 'discard' : 'save';
  return { recorder, chime: !!after && !before };
}

/** Auto-record (Settings → Calls) kicks in once per call, when it connects — never after a decline. */
export function shouldAutoRecord(call: ActiveCall | null | undefined, prefs: CallPrefs, asked: ReadonlySet<string>): boolean {
  return (
    prefs.recordingMode === 'auto' &&
    !!call?.callId &&
    call.phase === 'connected' &&
    call.media !== 'group' &&
    !call.recording &&
    call.recordingEnded !== 'declined' &&
    !asked.has(call.callId)
  );
}

/** Text for the red pill both people see. */
export function recordingLabel(rec: ActiveCall['recording'], peerFirstName: string): string | null {
  if (!rec) return null;
  return rec.by === 'me' ? 'Recording · you started it' : `Recording · ${peerFirstName} started it`;
}
