import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import type { ActiveCall } from '@/data/types';
import { isGroupId } from '@/lib/calls';
import { groupCall } from '@/lib/groupCall';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';

const leave = () => (router.canGoBack() ? router.back() : router.replace('/calls'));
/** a call's own screen */
export const callScreen = (c: Pick<ActiveCall, 'personId' | 'media'>) =>
  ({ pathname: c.media === 'group' ? '/call/group' : c.media === 'video' ? '/call/video' : '/call/voice', params: { id: c.personId } }) as const;

/** The call turned into a voice or video call (cameras): its other screen takes over, once this one is in front.
 *  `wait`: something is open on this screen that must not close. */
export function useFollowCallKind(call: ActiveCall | null, shown: 'voice' | 'video', wait = false) {
  const { state } = useApp();
  const move = state.live && !wait && !!call?.callId && call.phase === 'connected' && call.media !== 'group' && call.media !== shown;
  const personId = call?.personId;
  useFocusEffect(useCallback(() => {
    if (move && personId) router.replace(callScreen({ personId, media: shown === 'video' ? 'voice' : 'video' }));
  }, [move, personId, shown]));
}

/** The screen's call, as the app's active call (minimising shows the "Tap to return" banner and the timer keeps
 *  counting), and `end()`. */
export function useCallSession(personId: string, media: ActiveCall['media'], seedSeconds = 0) {
  const { state, setCall, toast, placeCall, endCall } = useApp();
  const existing = state.activeCall && state.activeCall.personId === personId ? state.activeCall : null;
  const [seedStart] = useState(() => existing?.startedAt ?? nowMs() - seedSeconds * 1000);
  const requested = useRef(false);
  const hadCall = useRef(false);
  /** this screen is still open: a call that couldn't start closes it, never the screen under it */
  const open = useRef(true);
  // closes this screen once: end() and the call-ended effect both close it, and a second back() pops the chat
  const closed = useRef(false);
  const leaveOnce = () => { if (closed.current) return; closed.current = true; leave(); };
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  useEffect(() => {
    if (!state.live) {
      if (!existing || existing.media !== media) setCall({ personId, media, startedAt: seedStart });
      return;
    }
    if (existing || requested.current) return;
    requested.current = true;
    const group = media === 'group' || isGroupId(personId);
    const m = media === 'group' ? 'video' : media;
    void placeCall(personId, m, group ? { chatId: personId } : undefined).then((ok) => { if (!ok && open.current) leaveOnce(); });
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
      // a group call held for this one: back to it (ended, or Return)
      else if (groupCall.getState().room && !state.activeCall) router.replace('/call/group');
      // call waiting: the other call (swapped in, or the one on hold) takes over the screen
      else if (state.activeCall && state.activeCall.personId !== personId) router.replace(callScreen(state.activeCall));
      else leaveOnce();
    }
  }, [live, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const end = () => {
    if (live) {
      open.current = false;
      const held = state.heldCall;
      endCall();
      // the call on hold stays on hold: the effect above shows its screen (Resume there)
      if ((!held || held.personId === personId) && !groupCall.getState().room) leaveOnce();
      return;
    }
    const secs = Math.max(0, Math.floor((nowMs() - seedStart) / 1000));
    setCall(null);
    toast(t('callScreen.endedTime', { time: `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}` }));
    leaveOnce();
  };

  const phase = live ? (existing?.phase ?? 'calling') : 'connected';
  return {
    startedAt: existing?.startedAt ?? seedStart,
    end,
    /** calling → ringing → connected (demo: always connected) */
    phase,
    /** "Calling…" / "Ringing…" until answered */
    label: phase === 'connected' ? null : existing?.peerOnCall ? t('callScreen.peerOnCall') : phase === 'calling' ? t('callScreen.calling') : t('callScreen.ringing'),
    call: existing,
  };
}
