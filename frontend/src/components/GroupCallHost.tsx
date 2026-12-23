import React, { useEffect, useRef } from 'react';
import { AppState, Pressable } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Phone, Users, Video } from 'lucide-react-native';
import { groupCall, useGroupCall } from '@/lib/groupCall';
import { reminderPlan, type CallEvent } from '@/lib/callLinks';
import { cancelCallEventAlarms, scheduleCallEventAlarms } from '@/lib/callEventAlarms';
import { nativeNotify } from '@/lib/nativeNotify';
import { nowMs } from '@/lib/time';
import { fmtCallDuration, groupCallName } from '@/lib/callsUi';
import { api } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { CallTimer } from './Feedback';

/** a call notification opened PingUp: its call shows up within this time, or it's over */
const NO_CALL_AFTER_MS = 15_000;

/** Mounted once in the root layout: connects the group call store to the socket, opens the call screen when a group
 *  call rings or starts, and shows "Tap to return" while it's minimised. */
export function GroupCallHost() {
  const { state, callControls, toast, showBanner } = useApp();
  const bannerRef = useRef(showBanner);
  useEffect(() => { bannerRef.current = showBanner; }, [showBanner]);
  const { room, incoming, ended } = useGroupCall();
  const { ready, myId } = callControls;
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const toastRef = useRef(toast);
  useEffect(() => { toastRef.current = toast; }, [toast]);
  const silenceRef = useRef(state.settings.silenceUnknown);
  useEffect(() => { silenceRef.current = state.settings.silenceUnknown; }, [state.settings.silenceUnknown]);

  useEffect(() => {
    if (!ready) {
      groupCall.attach(null, { myId: '', iceServers: async () => [], toast: (m) => toastRef.current(m) });
      return;
    }
    let cancelled = false;
    // before the profile loads (offline start), the id saved on this phone
    void (myId ? Promise.resolve(myId) : api.currentUserId()).then((id) => {
      if (cancelled) return;
      groupCall.attach(callControls.group, { myId: id ?? '', iceServers: () => callControls.iceServers(), toast: (m) => toastRef.current(m), silenceUnknown: () => silenceRef.current });
    });
    return () => { cancelled = true; groupCall.attach(null, { myId: '', iceServers: async () => [], toast: (m) => toastRef.current(m) }); };
  }, [ready, myId]); // eslint-disable-line react-hooks/exhaustive-deps

  // signed out: the call can't go on, and its microphone must not either
  const wasMe = useRef('');
  useEffect(() => {
    if (wasMe.current && !myId) void groupCall.leave();
    wasMe.current = myId;
  }, [myId]);

  // back online during a group call: take my place again and restart the media on the new network
  const online = state.online;
  useEffect(() => { if (online) void groupCall.rejoin(); }, [online]);

  // a call answered from the lock screen shows over it, only while its screen is open
  const onCallScreen = pathname.startsWith('/call/') && !!(room || incoming || state.activeCall || state.incomingCall);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const callScreenRef = useRef(onCallScreen);
  useEffect(() => {
    const was = callScreenRef.current;
    callScreenRef.current = onCallScreen;
    if (was && !onCallScreen) nativeNotify.setShowWhenLocked(false);
  }, [onCallScreen]);
  // opened by a call notification, but the call was already over: give the lock screen back
  useEffect(() => {
    const check = () => {
      if (lockTimer.current) clearTimeout(lockTimer.current);
      lockTimer.current = setTimeout(() => { if (!callScreenRef.current) nativeNotify.setShowWhenLocked(false); }, NO_CALL_AFTER_MS);
    };
    check();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') check(); });
    const action = nativeNotify.onCallAction(check);
    return () => { sub.remove(); action.remove(); if (lockTimer.current) clearTimeout(lockTimer.current); };
  }, []);

  // Scheduled calls: an in-app banner while PingUp is open; the phone's own notifications cover the background.
  useEffect(() => {
    const port = callControls.group;
    if (!ready || !port) return;
    let timers: ReturnType<typeof setTimeout>[] = [];
    let cancelled = false;
    let latest: CallEvent[] | null = null;
    const plan = async () => {
      const r = await port.request<{ events: CallEvent[] }>('/calls/events').catch(() => null);
      if (cancelled || !r) return;
      latest = r.events;
      if (AppState.currentState !== 'active') void scheduleCallEventAlarms(r.events);
      for (const t of timers) clearTimeout(t);
      timers = reminderPlan(r.events, nowMs()).map((p) => setTimeout(() => bannerRef.current({
        personId: p.ev.host?.id ?? 'me', title: p.ev.title, body: p.body, href: `/event/${p.ev.id}`,
      }), p.inMs));
    };
    void plan();
    const off = port.on((ev, d) => {
      if (ev !== 'call-event:changed') return;
      void plan();
      if (d.kind === 'invited' || d.kind === 'cancelled') {
        bannerRef.current({ personId: 'me', title: d.kind === 'invited' ? 'You’re invited to a call' : 'A scheduled call was cancelled', body: 'Tap to see the details', href: d.kind === 'invited' ? `/event/${String(d.eventId)}` : '/events' });
      }
    });
    const every = setInterval(() => void plan(), 30 * 60_000);
    void cancelCallEventAlarms(); // the open app shows banners instead
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') void cancelCallEventAlarms();
      else if (s === 'background' && latest) void scheduleCallEventAlarms(latest);
    });
    return () => { cancelled = true; off(); app.remove(); clearInterval(every); for (const t of timers) clearTimeout(t); };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // a group call rings → the call screen (answer / decline there)
  const ringing = incoming?.roomId;
  useEffect(() => {
    if (!ringing || pathname.startsWith('/call/group')) return;
    router.push('/call/group');
  }, [ringing]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ended) return;
    toastRef.current(ended.reason === 'no_answer' ? 'No answer' : ended.durationSec ? `Call ended · ${fmtCallDuration(ended.durationSec)}` : 'Call ended');
    groupCall.clearEnded();
  }, [ended]);

  if (!room || pathname.startsWith('/call')) return null;
  const Icon = room.media === 'voice' ? Phone : Video;
  return (
    <Pressable
      onPress={() => router.push('/call/group')}
      accessibilityRole="button"
      accessibilityLabel="Return to call"
      style={{ position: 'absolute', top: insets.top + 4, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: '#14532D', borderWidth: 1, borderColor: '#22C55E66' }}
    >
      {room.joined.length > 2 ? <Users size={14} color="#fff" /> : <Icon size={14} color="#fff" />}
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5, maxWidth: 160 }} color="#fff" numberOfLines={1}>{groupCallName(room.joined, room.ringing)}</AppText>
      {room.startedAt ? <CallTimer since={room.startedAt} style={{ fontFamily: fonts.medium, fontSize: 12.5 }} color="#DCFCE7" /> : null}
      <AppText style={{ fontSize: 12 }} color={colors.white}>· Tap to return</AppText>
    </Pressable>
  );
}
