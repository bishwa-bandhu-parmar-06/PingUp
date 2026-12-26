import React, { useEffect, useState } from 'react';
import { Animated, Pressable, View, useAnimatedValue } from 'react-native';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { Lock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Logo, Wordmark } from '@/components/Logo';
import { t } from '@/i18n';
import { takePendingLink } from '@/lib/deepLinks';
import { answerRoute } from '@/lib/callLaunchCore';
import { launchCallAction } from '@/lib/notifier';
import { api, isApiConfigured } from '@/services/api';
import { connectSocket } from '@/services/socket';
import { colors } from '@/theme';

/** Signed in on this device before? (refresh token in the secure store) → straight to chats, then the screen a
 *  cold-start link asked for (if any) on top, so Back returns to Chats. */
let continuing = false;
type AnswerRoute = ReturnType<typeof answerRoute>;
async function continueFromSplash(answer: AnswerRoute = null) {
  if (continuing) return;
  continuing = true;
  try {
    if (isApiConfigured && (await api.hasSession())) {
      connectSocket();
      // Answer on the call notification / lock screen: straight into the call, "Connecting…" (never the chats)
      if (answer) {
        router.replace(answer);
        return;
      }
      router.replace('/chats');
      const next = takePendingLink();
      if (next) router.push(next as never);
    } else {
      takePendingLink(); // signed out: a link never opens an app screen
      router.replace('/login');
    }
  } finally {
    // the splash can be shown again later (e.g. a link while signed out), so allow it next time
    setTimeout(() => { continuing = false; }, 1000);
  }
}

/** 01 · Splash — brand moment, then continues to Login (tap to skip). */
export default function Splash() {
  // read once, before anything shows: an answered call skips the brand moment
  const [answer] = useState(() => answerRoute(launchCallAction()));
  const a = useAnimatedValue(0);
  const dots = [useAnimatedValue(0.3), useAnimatedValue(0.3), useAnimatedValue(0.3)];

  useEffect(() => {
    Animated.spring(a, { toValue: 1, useNativeDriver: true, bounciness: 10, speed: 6 }).start();
    const loops = dots.map((d, i) =>
      Animated.loop(Animated.sequence([Animated.delay(i * 150), Animated.timing(d, { toValue: 1, duration: 400, useNativeDriver: true }), Animated.timing(d, { toValue: 0.3, duration: 400, useNativeDriver: true })])),
    );
    loops.forEach((l) => l.start());
    // signed in: straight to Chats (saved chats show at once); the 2 s brand moment is only before Log in
    let t: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    void (isApiConfigured ? api.hasSession() : Promise.resolve(false)).catch(() => false).then((signedIn) => {
      if (gone) return;
      if (signedIn) void continueFromSplash(answer);
      else t = setTimeout(() => void continueFromSplash(), 2000);
    });
    return () => { gone = true; clearTimeout(t); loops.forEach((l) => l.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the native "Connecting call…" cover is on top meanwhile
  if (answer) return <View style={{ flex: 1, backgroundColor: '#0F0F12' }} />;

  return (
    <Pressable style={{ flex: 1, backgroundColor: colors.bg }} onPress={() => void continueFromSplash()} accessibilityLabel={t('common.continue')}>
      <LinearGradient
        colors={['rgba(139,30,63,0.45)', 'rgba(139,30,63,0)']}
        start={{ x: 0.5, y: 0.25 }} end={{ x: 0.5, y: 0.75 }}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
      />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Animated.View style={{ opacity: a, transform: [{ scale: a.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }] }}>
          <Logo size={108} />
        </Animated.View>
        <Animated.View style={{ marginTop: 28, opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }}>
          <Wordmark size={42} />
        </Animated.View>
        <AppText color={colors.textSecondary} style={{ marginTop: 10 }}>{t('onboarding.tagline')}</AppText>
      </View>
      <View style={{ alignItems: 'center', gap: 16, paddingBottom: 64 }}>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {dots.map((d, i) => <Animated.View key={i} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accentText, opacity: d }} />)}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Lock size={13} color={colors.textSecondary} />
          <AppText variant="caption" color={colors.textSecondary}>{t('onboarding.e2ee')}</AppText>
        </View>
      </View>
    </Pressable>
  );
}
