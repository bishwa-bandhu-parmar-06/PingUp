import React, { useEffect, useState } from 'react';
import { Animated, AppState, Easing, StyleSheet, View, useAnimatedValue } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { Lock, MessageSquareText, Phone, Video } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { PulseRing } from '@/components/Feedback';
import { PressableScale } from '@/components/Motion';
import { BottomSheet } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import { safeId } from '@/lib/validation';
import { nativeNotify } from '@/lib/nativeNotify';
import { consumePendingAnswer } from '@/lib/notifier';
import { useApp } from '@/store/AppStore';
import { fonts } from '@/theme';
import { CallStatusBar, callColors } from '@/lib/callsTheme';

/** Cold-started by a full-screen intent there may be no history to go back to. */
const leave = () => (router.canGoBack() ? router.back() : router.replace('/chats'));

const QUICK_REPLIES = ['Can’t talk now. What’s up?', 'I’ll call you right back.', 'I’m in a meeting, text me 🙏', 'On my way!'];

/** Incoming call — pulsing avatar, swing-in accept button, decline, or reply with a message. */
export default function IncomingCall() {
  const colors = callColors();
  const params = useLocalSearchParams<{ id?: string; media?: string; callId?: string }>();
  const id = safeId(params.id) ?? 'rohan';
  const media: 'voice' | 'video' = params.media === 'video' ? 'video' : 'voice';
  const p = getPerson(id);
  const { state, openChatWith, sendMessage, toast, acceptCall, declineCall } = useApp();
  /** live: the server's call (it handles the ring timeout → missed call) */
  const callId = state.live && params.callId && /^[0-9a-f-]{36}$/i.test(params.callId) ? params.callId : null;
  const ringing = !!callId && state.incomingCall?.callId === callId;
  /** I acted on it (answer / decline / reply) — the screen closes itself, not the watcher below */
  const [handled, setHandled] = useState(false);
  const insets = useSafeAreaInsets();
  const [replyOpen, setReplyOpen] = useState(false);
  const bob = useAnimatedValue(0);

  // gentle bounce on the accept button + ring haptic every 1.6 s (stops when the screen closes)
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(bob, { toValue: 1, duration: 500, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(bob, { toValue: 0, duration: 500, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      Animated.delay(600),
    ]));
    loop.start();
    // the native build rings + vibrates with Settings › Notifications › Calls; elsewhere a haptic buzz
    const buzz = nativeNotify.available ? undefined : setInterval(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {}), 1600);
    // demo: auto-miss after 30 s like a real call (live: the server times the call out)
    const timeout = callId ? undefined : setTimeout(() => { toast(`Missed ${media} call from ${p.name}`); leave(); }, 30_000);
    return () => { loop.stop(); clearInterval(buzz); clearTimeout(timeout); };
  }, [bob, media, p.name, toast, callId]);

  // live: the caller hung up, it timed out, or I answered on another device → close
  useEffect(() => {
    if (callId && !ringing && !handled) leave();
  }, [callId, ringing, handled]);

  // a blocked or silenced caller never rings
  useEffect(() => {
    if (state.blocked.includes(id)) { toast('Call from a blocked contact was rejected'); leave(); }
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const accept = async () => {
    if (callId) {
      setHandled(true);
      const ok = await acceptCall(callId);
      if (!ok) return leave();
    }
    router.replace({ pathname: media === 'video' ? '/call/video' : '/call/voice', params: { id } });
  };
  // "Answer" on the call notification opened PingUp: answer as soon as the call is here
  useEffect(() => {
    if (!callId || !ringing || handled) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const answerIfAsked = () => { t = setTimeout(() => { if (consumePendingAnswer(callId)) void accept(); }, 0); };
    answerIfAsked();
    // this screen was already open in the background: the notification's Answer brings it to the front
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') answerIfAsked(); });
    const action = nativeNotify.onCallAction(answerIfAsked);
    return () => { clearTimeout(t); sub.remove(); action.remove(); };
  }, [callId, ringing, handled]); // eslint-disable-line react-hooks/exhaustive-deps

  const decline = () => {
    if (callId) { setHandled(true); declineCall(callId); }
    toast('Call declined');
    leave();
  };
  const replyWith = (text: string) => {
    setReplyOpen(false);
    if (callId) { setHandled(true); declineCall(callId); }
    void openChatWith(id).then((chatId) => { if (chatId) sendMessage(chatId, text); });
    toast(`Message sent to ${p.name.split(' ')[0]}`);
    leave();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <CallStatusBar />
      <LinearGradient colors={[p.gradient[0], '#2A0B16', colors.bg]} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 0.8 }} style={StyleSheet.absoluteFill} />
      <View style={{ paddingTop: insets.top + 24, alignItems: 'center', gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Lock size={12} color="rgba(255,255,255,0.7)" />
          <AppText variant="caption" color="rgba(255,255,255,0.7)">Encrypted call</AppText>
        </View>
        <AppText color={colors.text} variant="h1" style={{ fontSize: 30, marginTop: 18, paddingHorizontal: 24, textAlign: 'center' }} numberOfLines={2} adjustsFontSizeToFit>{p.name}</AppText>
        <AppText color="rgba(255,255,255,0.8)" style={{ fontSize: 16 }}>Incoming PingUp {media} call…</AppText>
      </View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: 150, height: 150, alignItems: 'center', justifyContent: 'center' }}>
          <PulseRing size={150} />
          <PulseRing size={150} delay={800} />
          <PulseRing size={150} delay={1600} />
          <Avatar id={id} size={140} />
        </View>
      </View>

      <View style={{ paddingHorizontal: 40, paddingBottom: insets.bottom + 40 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <View style={{ alignItems: 'center', gap: 10 }}>
            <PressableScale onPress={decline} accessibilityRole="button" accessibilityLabel="Decline call" style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.endCall, alignItems: 'center', justifyContent: 'center' }}>
              <Phone size={30} color="#fff" style={{ transform: [{ rotate: '135deg' }] }} />
            </PressableScale>
            <AppText variant="caption" color={colors.textSecondary}>Decline</AppText>
          </View>
          <View style={{ alignItems: 'center', gap: 10 }}>
            <PressableScale onPress={() => setReplyOpen(true)} accessibilityRole="button" accessibilityLabel="Reply with a message" style={{ width: 54, height: 54, borderRadius: 27, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' }}>
              <MessageSquareText size={22} color="#fff" />
            </PressableScale>
            <AppText variant="caption" color={colors.textSecondary}>Message</AppText>
          </View>
          <View style={{ alignItems: 'center', gap: 10 }}>
            <Animated.View style={{ transform: [{ translateY: bob.interpolate({ inputRange: [0, 1], outputRange: [0, -10] }) }] }}>
              <PressableScale onPress={() => void accept()} disabled={handled} accessibilityRole="button" accessibilityLabel={`Accept ${media} call`} style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: '#16A34A', alignItems: 'center', justifyContent: 'center', shadowColor: '#22C55E', shadowOpacity: 0.6, shadowRadius: 16, elevation: 10 }}>
                {media === 'video' ? <Video size={30} color="#fff" /> : <Phone size={30} color="#fff" />}
              </PressableScale>
            </Animated.View>
            <AppText variant="caption" color={colors.textSecondary}>Accept</AppText>
          </View>
        </View>
      </View>

      <BottomSheet visible={replyOpen} onClose={() => setReplyOpen(false)} title={`Reply to ${p.name.split(' ')[0]}`}>
        {QUICK_REPLIES.map((r) => (
          <PressableScale key={r} onPress={() => replyWith(r)} scaleTo={0.98} style={{ paddingHorizontal: 20, paddingVertical: 14 }} accessibilityRole="button">
            <AppText color={colors.text} style={{ fontSize: 15, fontFamily: fonts.regular }}>{r}</AppText>
          </PressableScale>
        ))}
      </BottomSheet>
    </View>
  );
}
