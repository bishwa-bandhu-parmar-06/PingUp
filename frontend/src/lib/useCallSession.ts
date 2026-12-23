import { useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import type { ActiveCall } from '@/data/types';
import { isGroupId } from '@/lib/calls';
import { groupCall } from '@/lib/groupCall';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';

const leave = () => (router.canGoBack() ? router.back() : router.replace('/calls'));

/** The screen's call, as the app's active call (minimising shows the "Tap to return" banner and the timer keeps
 *  counting), and `end()`. */
export function useCallSession(personId: string, media: ActiveCall['media'], seedSeconds = 0) {
  const { state, setCall, toast, placeCall, endCall } = useApp();
  const existing = state.activeCall && state.activeCall.personId === personId ? state.activeCall : null;
  const [seedStart] = useState(() => existing?.startedAt ?? nowMs() - seedSeconds * 1000);
  const requested = useRef(false);
  const hadCall = useRef(false);

  useEffect(() => {
    if (!state.live) {
      if (!existing || existing.media !== media) setCall({ personId, media, startedAt: seedStart });
      return;
    }
    if (existing || requested.current) return;
    requested.current = true;
    const group = media === 'group' || isGroupId(personId);
    const m = media === 'group' ? 'video' : media;
    void placeCall(personId, m, group ? { chatId: personId } : undefined).then((ok) => { if (!ok) leave(); });
  }, [personId, media]); // eslint-disable-line react-hooks/exhaustive-deps

  // live: the call ended on the other side (declined / no answer / hung up / dropped) → close the screen;
  // it became a group call (Add participant, mine or theirs) → the group call screen takes over
  const live = state.live;
  const active = !!existing;
  const lastCallId = useRef<string | undefined>(undefined);
  const existingId = existing?.callId;
  useEffect(() => { if (existingId) lastCallId.current = existingId; }, [existingId]);
  useEffect(() => {
    if (!live) return;
    if (active) hadCall.current = true;
    else if (hadCall.current) {
      if (lastCallId.current && groupCall.getState().room?.roomId === lastCallId.current) router.replace('/call/group');
      else leave();
    }
  }, [live, active]);

  const end = () => {
    if (live) {
      endCall();
      leave();
      return;
    }
    const secs = Math.max(0, Math.floor((nowMs() - seedStart) / 1000));
    setCall(null);
    toast(`Call ended · ${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`);
    leave();
  };

  const phase = live ? (existing?.phase ?? 'calling') : 'connected';
  return {
    startedAt: existing?.startedAt ?? seedStart,
    end,
    /** calling → ringing → connected (demo: always connected) */
    phase,
    /** "Calling…" / "Ringing…" until answered */
    label: phase === 'calling' ? 'Calling…' : phase === 'ringing' ? 'Ringing…' : null,
    call: existing,
  };
}
