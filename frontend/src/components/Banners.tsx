import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, View, useAnimatedValue } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Phone, Video, X } from 'lucide-react-native';
import { getPerson } from '@/data/people';
import type { Banner } from '@/data/types';
import { fullScreenAskDue, permissionsOnboardingDone } from '@/lib/appPermissions';
import { waitingChoice } from '@/lib/callWaiting';
import { answerRoute } from '@/lib/callLaunchCore';
import { nativeNotify } from '@/lib/nativeNotify';
import { useGroupCall } from '@/lib/groupCall';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { CallTimer } from './Feedback';
import { motionOff } from './Motion';

/** Top slide-down in-app notification (status reactions, incoming calls…). Rendered once in the root layout. */
export function NotificationBanner() {
  const { state, dismissBanner } = useApp();
  const insets = useSafeAreaInsets();
  const a = useAnimatedValue(0);
  const [shown, setShown] = useState<Banner | null>(state.banner);
  if (state.banner && state.banner !== shown) setShown(state.banner);

  useEffect(() => {
    Animated.spring(a, { toValue: state.banner ? 1 : 0, useNativeDriver: true, speed: 14, bounciness: state.banner ? 6 : 0 }).start();
  }, [state.banner, a]);

  if (!shown) return null;
  const open = () => {
    dismissBanner();
    if (shown.href) router.push(shown.href as never);
  };
  return (
    <Animated.View
      pointerEvents={state.banner ? 'box-none' : 'none'}
      style={{
        position: 'absolute', top: insets.top + 6, left: 10, right: 10,
        opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [-120, 0] }) }],
      }}
    >
      <Pressable
        onPress={open}
        accessibilityRole="alert"
        accessibilityLabel={`${shown.title}: ${shown.body}`}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 18,
          backgroundColor: colors.raised, opacity: pressed ? 0.82 : 1, borderWidth: 1, borderColor: colors.borderStrong,
          shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 14,
        })}
      >
        <Avatar id={shown.personId} size={40} bg={colors.raised} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} numberOfLines={1}>{shown.title}</AppText>
          <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{shown.body}</AppText>
        </View>
        <Pressable onPress={dismissBanner} hitSlop={10} accessibilityLabel={t('onboarding.dismissNotification')}>
          <X size={18} color={colors.textSecondary} />
        </Pressable>
      </Pressable>
    </Animated.View>
  );
}

/** "Ongoing call · 02:14 — tap to return" bar shown while a call is minimised. */
export function ActiveCallBanner() {
  const { state } = useApp();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const pulse = useAnimatedValue(0);
  const call = state.activeCall;
  const visible = !!call && !pathname.startsWith('/call');

  useEffect(() => {
    // Reduce motion: the dot stays still
    if (!visible || motionOff()) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [visible, pulse]);

  if (!visible || !call) return null;
  const p = getPerson(call.personId);
  const back = () => router.push({ pathname: call.media === 'group' ? '/call/group' : call.media === 'video' ? '/call/video' : '/call/voice', params: { id: call.personId } });
  const Icon = call.media === 'voice' ? Phone : Video;
  return (
    <Pressable
      onPress={back}
      accessibilityRole="button"
      accessibilityLabel={t('onboarding.returnToCall', { name: p.name })}
      style={{ position: 'absolute', top: insets.top + 4, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: '#14532D', borderWidth: 1, borderColor: '#22C55E66' }}
    >
      <Animated.View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.online, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) }} />
      <Icon size={14} color="#fff" />
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5, maxWidth: 160 }} color="#fff" numberOfLines={1}>{p.name}</AppText>
      <CallTimer since={call.startedAt} style={{ fontFamily: fonts.medium, fontSize: 12.5 }} color="#DCFCE7" />
      <AppText style={{ fontSize: 12 }} color="#BBF7D0">{t('onboarding.tapToReturn')}</AppText>
    </Pressable>
  );
}

/** Live: opens the ringing screen when a call comes in (from anywhere in the app). */
export function IncomingCallWatcher() {
  const { state } = useApp();
  const pathname = usePathname();
  const inc = state.incomingCall;
  const callId = inc?.callId;
  const { room } = useGroupCall();
  // already on a call: the call-waiting sheet shows instead (CallWaiting); the ringing screen once that call ends
  const waiting = waitingChoice(inc, state.activeCall, state.heldCall, !!room).waiting;
  useEffect(() => {
    if (!inc || waiting || pathname.startsWith('/call/incoming')) return;
    router.push({ pathname: '/call/incoming', params: { id: inc.personId, media: inc.media, callId: inc.callId } });
  }, [callId, waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  // Answer on the call notification while Vaanio was in the background: the call screen at once, "Connecting…"
  const path = useRef(pathname);
  useEffect(() => { path.current = pathname; }, [pathname]);
  useEffect(() => {
    const sub = nativeNotify.onCallAction((a) => {
      const route = answerRoute(a);
      // a call screen that is open already answers by itself
      if (route && !path.current.startsWith('/call/')) router.push(route);
    });
    return () => sub.remove();
  }, []);
  return null;
}

/** Live: the account hasn't accepted the current Terms / Privacy Policy (Google sign-up, updated terms) → ask first. */
export function ConsentWatcher() {
  const { state } = useApp();
  const pathname = usePathname();
  const pending = state.needsConsent;
  useEffect(() => {
    if (!pending || pathname === '/consent' || pathname === '/legal' || pathname === '/login' || pathname === '/' || pathname === '/delete-account') return;
    router.replace('/consent');
  }, [pending, pathname]);
  return null;
}

/** Once per install: after sign-in and profile setup (Terms accepted, mobile number set), the first time the Chats
 *  tab shows, open the permissions step. Never over a call or the app lock. */
export function PermissionsWatcher() {
  const { state } = useApp();
  const pathname = usePathname();
  const ready = pathname === '/chats' && !state.needsConsent && !state.needsMobileSetup && !state.activeCall && !state.incomingCall;
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void permissionsOnboardingDone()
        .then(async (done) => !done || (await fullScreenAskDue()))
        .then((show) => { if (show && !cancelled) router.push('/permissions'); });
    }, 600); // let Chats settle after the sign-in transition
    return () => { cancelled = true; clearTimeout(t); };
  }, [ready]);
  return null;
}

/** Live: a Google account without a mobile number (e.g. the app was closed mid-setup) → finish setup first. */
export function MobileSetupWatcher() {
  const { state } = useApp();
  const pathname = usePathname();
  const pending = state.needsMobileSetup && !state.needsConsent;
  useEffect(() => {
    if (!pending || pathname === '/complete-profile' || pathname === '/login' || pathname === '/') return;
    router.replace('/complete-profile');
  }, [pending, pathname]);
  return null;
}
