import React, { useEffect, useRef } from 'react';
import { Pressable } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Phone, Users, Video } from 'lucide-react-native';
import { groupCall, useGroupCall } from '@/lib/groupCall';
import { reminderPlan, type CallEvent } from '@/lib/callLinks';
import { nowMs } from '@/lib/time';
import { fmtCallDuration, groupCallName } from '@/lib/callsUi';
import { api } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { CallTimer } from './Feedback';

/**
 * Mounted once in the root layout: connects the group call store to the socket, opens the call screen
 * when a group call rings or starts, and shows "Tap to return" while it's minimised.
 */
export function GroupCallHost() {
  const { state, callControls, toast, showBanner } = useApp();
  const bannerRef = useRef(showBanner);
  useEffect(() => { bannerRef.current = showBanner; }, [showBanner]);
  const { room, incoming, ended } = useGroupCall();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const toastRef = useRef(toast);
  useEffect(() => { toastRef.current = toast; }, [toast]);

  useEffect(() => {
    if (!state.live) {
      groupCall.attach(null, { myId: '', iceServers: async () => [], toast: (m) => toastRef.current(m) });
      return;
    }
    let cancelled = false;
    void api.currentUserId().then((id) => {
      if (cancelled) return;
      groupCall.attach(callControls.group, { myId: id ?? '', iceServers: () => callControls.iceServers(), toast: (m) => toastRef.current(m) });
    });
    return () => { cancelled = true; groupCall.attach(null, { myId: '', iceServers: async () => [], toast: (m) => toastRef.current(m) }); };
  }, [state.live]); // eslint-disable-line react-hooks/exhaustive-deps

  // scheduled calls: a reminder banner at the reminder time and when the call starts (while PingUp is open;
  // push notifications come later). Re-planned when an event changes and every 30 minutes.
  useEffect(() => {
    const port = callControls.group;
    if (!state.live || !port) return;
    let timers: ReturnType<typeof setTimeout>[] = [];
    let cancelled = false;
    const plan = async () => {
      const r = await port.request<{ events: CallEvent[] }>('/calls/events').catch(() => null);
      if (cancelled || !r) return;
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
    return () => { cancelled = true; off(); clearInterval(every); for (const t of timers) clearTimeout(t); };
  }, [state.live]); // eslint-disable-line react-hooks/exhaustive-deps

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
