import React, { useEffect, useRef } from 'react';
import { AppState, Pressable } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Phone, Users, Video } from 'lucide-react-native';
import { groupCall, useGroupCall, groupIsVideo } from '@/lib/groupCall';
import type { CallEvent } from '@/lib/callLinks';
import { createCallReminders, onMyCallEventChange } from '@/lib/callEventReminders';
import { cancelCallEventAlarms, scheduleCallEventAlarms } from '@/lib/callEventAlarms';
import { nativeNotify } from '@/lib/nativeNotify';
import { log } from '@/lib/storage/expo';
import { nowMs } from '@/lib/time';
import { isHeld, shouldResumeGroup } from '@/lib/groupHoldCore';
import { fmtCallDuration, groupCallName } from '@/lib/callsUi';
import { api } from '@/services/api';
import { callScreen } from '@/lib/useCallSession';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { CallTimer } from './Feedback';

/** a call notification opened PingUp: its call shows up within this time, or it's over */
const NO_CALL_AFTER_MS = 15_000;
/** the call screen has finished sliding in over the chats */
const SCREEN_SHOWN_MS = 600;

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
      groupCall.attach(callControls.group, { myId: id ?? '', iceServers: () => callControls.iceServers(), toast: (m) => toastRef.current(m), silenceUnknown: () => silenceRef.current, log });
    });
    return () => { cancelled = true; groupCall.attach(null, { myId: '', iceServers: async () => [], toast: (m) => toastRef.current(m) }); };
  }, [ready, myId]); // eslint-disable-line react-hooks/exhaustive-deps

  // signed out: the call can't go on, and its microphone must not either; no reminders of that account's calls
  const wasMe = useRef('');
  useEffect(() => {
    if (wasMe.current && !myId) {
      void groupCall.leave();
      void cancelCallEventAlarms();
    }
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
    if (!onCallScreen) return;
    const t = setTimeout(nativeNotify.hideCallCover, SCREEN_SHOWN_MS);
    return () => clearTimeout(t);
  }, [onCallScreen]);
  // opened by a call notification, but the call was already over: give the lock screen back
  useEffect(() => {
    const check = () => {
      if (lockTimer.current) clearTimeout(lockTimer.current);
      const open = callScreenRef.current;
      lockTimer.current = setTimeout(() => {
        if (callScreenRef.current) nativeNotify.hideCallCover();
        else nativeNotify.setShowWhenLocked(false);
      }, open ? SCREEN_SHOWN_MS : NO_CALL_AFTER_MS);
    };
    check();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') check(); });
    const action = nativeNotify.onCallAction(check);
    return () => { sub.remove(); action.remove(); if (lockTimer.current) clearTimeout(lockTimer.current); };
  }, []);

  // back online: the server knows which calls are still going on (older servers don't have this)
  useEffect(() => {
    const port = callControls.group;
    if (!ready || !online || !port) return;
    let cancelled = false;
    const ringing = groupCall.getState().incoming?.roomId;
    void port.request<{ direct?: unknown; group?: unknown }>('/calls/current').then((r) => {
      if (cancelled) return;
      if (r?.group === null) groupCall.stopRinging(ringing);
      if (r?.group === null && r.direct === null && !callScreenRef.current) nativeNotify.setShowWhenLocked(false);
    }, () => {});
    return () => { cancelled = true; };
  }, [ready, online]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scheduled calls: an in-app banner while PingUp is open; the phone's own notifications cover the background.
  const reminders = useRef<ReturnType<typeof createCallReminders> | null>(null);
  useEffect(() => {
    const port = callControls.group;
    if (!ready || !port) return;
    const r = createCallReminders({
      load: async () => (await port.request<{ events: CallEvent[] }>('/calls/events')).events,
      schedule: scheduleCallEventAlarms,
      cancel: cancelCallEventAlarms,
      isActive: () => AppState.currentState === 'active',
      banner: (p) => bannerRef.current({ personId: p.ev.host?.id ?? 'me', title: p.ev.title, body: p.body, href: `/event/${p.ev.id}` }),
      now: nowMs,
    });
    reminders.current = r;
    void r.plan();
    const off = port.on((ev, d) => {
      if (ev !== 'call-event:changed') return;
      void r.changed(d.eventId as string | undefined, d.kind as string | undefined);
      if (!d.self && (d.kind === 'invited' || d.kind === 'cancelled')) {
        bannerRef.current({ personId: 'me', title: d.kind === 'invited' ? t('callScreen.invitedBanner') : t('callScreen.cancelledBanner'), body: t('callScreen.tapDetails'), href: d.kind === 'invited' ? `/event/${String(d.eventId)}` : '/events' });
      }
    });
    const offMine = onMyCallEventChange((id, kind) => void r.changed(id, kind));
    const every = setInterval(() => void r.plan(), 30 * 60_000);
    const app = AppState.addEventListener('change', (s) => { if (s !== 'inactive') r.appStateChanged(); });
    return () => { reminders.current = null; r.stop(); off(); offMine(); app.remove(); clearInterval(every); };
  }, [ready, myId]); // eslint-disable-line react-hooks/exhaustive-deps
  // an event may have changed while this phone was offline
  useEffect(() => { if (online) void reminders.current?.plan(); }, [online]);

  // a group call rings → the call screen (answer / decline there)
  const ringing = incoming?.roomId;
  // answered, declined or over: a call alert that arrives late doesn't ring
  useEffect(() => {
    if (!ringing) return;
    return () => nativeNotify.callOver(ringing);
  }, [ringing]);
  useEffect(() => {
    if (!ringing || pathname.startsWith('/call/group')) return;
    router.push('/call/group');
  }, [ringing]); // eslint-disable-line react-hooks/exhaustive-deps

  // the 1-to-1 call I held the room for is over: back to the room (the server does it too; this covers a lost event)
  const groupHeld = !!room && isHeld(room.onHold, myId);
  const resume = shouldResumeGroup(groupHeld, state.activeCall, state.heldCall);
  useEffect(() => {
    if (!resume) return;
    // not while a Hold & accept answer is still pending; returnToGroup also holds a 1-to-1 call the server swapped
    const timer = setTimeout(() => {
      // a hold for another app's call comes back when that call ends (CallTelecomHost)
      if (groupCall.held && !groupCall.externalHold && shouldResumeGroup(true, null, null, groupCall.answering)) void callControls.returnToGroup();
    }, 2_000);
    return () => clearTimeout(timer);
  }, [resume]); // eslint-disable-line react-hooks/exhaustive-deps

  // the group call ended while a 1-to-1 call waited on hold: that call comes back
  const roomId = room?.roomId;
  const prevRoom = useRef(roomId);
  useEffect(() => {
    const was = prevRoom.current;
    prevRoom.current = roomId;
    const h = state.heldCall;
    if (!was || roomId || !h || state.activeCall) return;
    void callControls.swap().then((ok) => {
      if (ok && pathname.startsWith('/call')) router.replace(callScreen(h));
      else if (ok) router.push(callScreen(h));
      else if (pathname.startsWith('/call/group')) router.back();
    });
  }, [roomId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ended) return;
    toastRef.current(ended.reason === 'no_answer' ? t('callScreen.noAnswer') : ended.durationSec ? t('callScreen.endedDur', { duration: fmtCallDuration(ended.durationSec) }) : t('callScreen.ended'));
    groupCall.clearEnded();
  }, [ended]);

  // held for a 1-to-1 call: that call's own "tap to return" shows instead
  if (!room || pathname.startsWith('/call') || (groupHeld && state.activeCall)) return null;
  const Icon = groupIsVideo(room) ? Video : Phone;
  return (
    <Pressable
      onPress={() => router.push('/call/group')}
      accessibilityRole="button"
      accessibilityLabel={t('callScreen.returnCall')}
      style={{ position: 'absolute', top: insets.top + 4, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: '#14532D', borderWidth: 1, borderColor: '#22C55E66' }}
    >
      {room.joined.length > 2 ? <Users size={14} color="#fff" /> : <Icon size={14} color="#fff" />}
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5, maxWidth: 160 }} color="#fff" numberOfLines={1}>{groupCallName(room.joined, room.ringing)}</AppText>
      {room.startedAt ? <CallTimer since={room.startedAt} style={{ fontFamily: fonts.medium, fontSize: 12.5 }} color="#DCFCE7" /> : null}
      <AppText style={{ fontSize: 12 }} color={colors.white}>{t('callScreen.tapReturn')}</AppText>
    </Pressable>
  );
}
