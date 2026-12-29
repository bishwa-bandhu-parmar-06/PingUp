import React, { useEffect, useRef } from 'react';
import { AppState, Pressable } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Phone, Users, Video } from 'lucide-react-native';
import { firstName } from '@/data/people';
import { groupCall, useGroupCall, groupIsVideo } from '@/lib/groupCall';
import type { CallEvent } from '@/lib/callLinks';
import { createCallReminders, onMyCallEventChange } from '@/lib/callEventReminders';
import { cancelCallEventAlarms, scheduleCallEventAlarms } from '@/lib/callEventAlarms';
import { nativeNotify } from '@/lib/nativeNotify';
import { pip } from '@/lib/pip';
import { pauseCameraNow, resumeCameraNow } from '@/lib/groupCallScreenCore';
import { launchCallAction } from '@/lib/notifier';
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

/** how long a just-answered call gets to join before a room I'm not in is left */
const STALE_ROOM_MS = 5000;

/** a call notification opened Vaanio: its call shows up within this time, or it's over */
const NO_CALL_AFTER_MS = 15_000;
/** the call screen has finished sliding in over the chats */
const SCREEN_SHOWN_MS = 600;
/** after going to the background: PiP has opened by now, if it was going to */
const BACKGROUND_SETTLE_MS = 1_500;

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
  const lowDataRef = useRef(state.callPrefs.lowData);
  useEffect(() => { lowDataRef.current = state.callPrefs.lowData; }, [state.callPrefs.lowData]);

  const controlsRef = useRef(callControls);
  useEffect(() => { controlsRef.current = callControls; }, [callControls]);
  // listen at once: a ring sent on connect waits in groupCall until my id is known
  useEffect(() => {
    if (!ready) {
      groupCall.attach(null, { myId: '', iceServers: async () => [], toast: (m) => toastRef.current(m) });
      return;
    }
    groupCall.attach(callControls.group, { myId: groupCall.myId, iceServers: () => controlsRef.current.iceServers(), toast: (m) => toastRef.current(m), nameOf: firstName, lowData: () => !!lowDataRef.current, silenceUnknown: () => silenceRef.current, log });
    return () => groupCall.attach(null, { myId: '', iceServers: async () => [], toast: (m) => toastRef.current(m) });
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    // before the profile loads (offline start), the id saved on this phone
    void (myId ? Promise.resolve(myId) : api.currentUserId()).then((id) => { if (!cancelled) groupCall.identify(id ?? ''); }, () => {});
    return () => { cancelled = true; };
  }, [ready, myId]);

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

  // screen locked / Home without PiP: my camera pauses (no frozen picture, less battery and upload), back in front
  useEffect(() => {
    /** the room whose camera this paused */
    let paused: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      // PiP also reports "background": wait until it's known whether the window opened
      timer = setTimeout(() => {
        const r = groupCall.getState().room;
        if (!r || r.waiting) return;
        // nobody can see their video: stop decoding it
        if (AppState.currentState !== 'active' && !pip.isActive()) groupCall.setVisible(false);
        if (!pauseCameraNow({ background: AppState.currentState !== 'active', pip: pip.isActive(), video: r.video && !!r.localUrl, sharing: r.sharing || r.shareAsking, held: groupCall.held })) return;
        paused = r.roomId;
        groupCall.setVideo(false);
      }, BACKGROUND_SETTLE_MS);
    };
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'background') return check();
      if (s !== 'active') return;
      clearTimeout(timer);
      groupCall.setVisible(true);
      const r = groupCall.getState().room;
      if (resumeCameraNow({ pausedByUs: !!paused && paused === r?.roomId, foreground: true, video: !!r?.video, inRoom: !!r && !r.waiting })) groupCall.setVideo(true);
      paused = null;
    });
    // the PiP window was closed while Vaanio stays in the background
    const offPip = pip.subscribe(() => {
      if (pip.isActive()) groupCall.setVisible(true);
      else if (AppState.currentState !== 'active') check();
    });
    return () => { app.remove(); offPip(); clearTimeout(timer); };
  }, []);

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
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    const ringing = groupCall.getState().incoming?.roomId;
    void port.request<{ direct?: unknown; group?: { roomId?: string; state?: string; incoming?: Record<string, unknown>; toGroup?: unknown } | null }>('/calls/current').then((r) => {
      if (cancelled) return;
      // the app restarted mid-call: the server still has me in a room I can't return to, so leave it now
      // (a call moved into a room, toGroup, is rejoined by the call's own check)
      if (r?.group?.state === 'joined' && r.group.roomId && !r.group.toGroup && !groupCall.getState().room) {
        const roomId = r.group.roomId;
        // an Answer may still be joining it: ask again once it has had time to
        staleTimer = setTimeout(() => {
          if (cancelled || groupCall.getState().room || groupCall.getState().incoming) return;
          void port.request<{ group?: { roomId?: string; state?: string } | null }>('/calls/current').then((n) => {
            if (!cancelled && !groupCall.getState().room && n?.group?.state === 'joined' && n.group.roomId === roomId) void port.emit('gcall:leave', { roomId });
          }, () => {});
        }, STALE_ROOM_MS);
      }
      if (r?.group === null) groupCall.stopRinging(ringing);
      // still ringing for me, but the ring was missed (cold start): ring from the server's copy, else the lock-screen Answer
      const again = r?.group?.state === 'ringing' && r.group.incoming ? groupCall.ringAgain(r.group.incoming) : false;
      const a = r?.group?.state === 'ringing' && !again ? launchCallAction() : null;
      if (a?.group && a.callId === r?.group?.roomId) groupCall.ringFromNotice({ roomId: a.callId, media: a.media, from: a.callerId, chatId: a.chatId });
      if (r?.group === null && r.direct === null && !callScreenRef.current) nativeNotify.setShowWhenLocked(false);
    }, () => {});
    return () => { cancelled = true; clearTimeout(staleTimer); };
  }, [ready, online]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scheduled calls: an in-app banner while Vaanio is open; the phone's own notifications cover the background.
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
