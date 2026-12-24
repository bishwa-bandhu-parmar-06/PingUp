import React, { useEffect, useState } from 'react';
import { Animated, Pressable, View, useAnimatedValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '@/store/AppStore';
import { useKeyboardHeight } from '@/lib/useKeyboardVisible';
import { colors, fonts, rgba } from '@/theme';
import { AppText, type AppTextProps } from './AppText';
import { motionOff, TypingDots } from './Motion';
import { t } from '@/i18n';

/** Global toast pill (driven by store.toast). Rendered once in the root layout. */
export function Toast() {
  const { state, runToastAction } = useApp();
  const insets = useSafeAreaInsets();
  // with the keyboard up the pill sits just above it (insets.bottom + 96 alone was behind the keyboard)
  const kb = useKeyboardHeight();
  const a = useAnimatedValue(0);
  // keep the last message (and its action label) on screen while the pill fades out
  const [shown, setShown] = useState<{ text: string; action: string | null } | null>(null);
  if (state.toast && (state.toast !== shown?.text || state.toastAction !== shown?.action)) setShown({ text: state.toast, action: state.toastAction });
  useEffect(() => {
    Animated.timing(a, { toValue: state.toast ? 1 : 0, duration: motionOff() ? 0 : 180, useNativeDriver: true }).start();
  }, [state.toast, a]);
  if (!shown) return null;
  const live = !!state.toast;
  const action = shown.action;
  return (
    <Animated.View
      pointerEvents={live && action ? 'box-none' : 'none'}
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute', left: 0, right: 0, bottom: kb ? kb + 72 : insets.bottom + 96, alignItems: 'center', paddingHorizontal: 16,
        opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
      }}
    >
      {action ? (
        // snackbar with an action (WhatsApp-style "Undo")
        <View style={{ alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.borderStrong, borderRadius: 14, paddingLeft: 16, paddingRight: 6, minHeight: 48, shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 12, elevation: 8 }}>
          <AppText style={{ flex: 1, fontFamily: fonts.medium, fontSize: 14 }} numberOfLines={2}>{shown.text}</AppText>
          <Pressable
            onPress={runToastAction}
            disabled={!live}
            accessibilityRole="button"
            accessibilityLabel={action}
            hitSlop={8}
            style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, backgroundColor: pressed ? rgba(colors.accentText, 0.16) : 'transparent' })}
          >
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.accentText}>{action}</AppText>
          </Pressable>
        </View>
      ) : (
        <View style={{ backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 10 }}>
          <AppText style={{ fontFamily: fonts.medium, fontSize: 13.5 }}>{shown.text}</AppText>
        </View>
      )}
    </Animated.View>
  );
}

/** "typing" label followed by three bouncing dots. */
export function TypingText({ prefix = t('chat.typing'), color = colors.accentText, ...rest }: AppTextProps & { prefix?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }} accessibilityLabel={prefix}>
      <AppText numberOfLines={1} {...rest} color={color} style={[{ flexShrink: 1 }, rest.style]}>{prefix}</AppText>
      <TypingDots color={color} size={4} />
    </View>
  );
}

/** Ticking mm:ss call timer. */
export function CallTimer({ start = 0, since, ...rest }: AppTextProps & { start?: number; since?: number }) {
  // `since` (epoch ms) keeps the timer correct when a call screen is minimised and reopened
  const [s, setS] = useState(() => (since ? Math.max(0, Math.floor((Date.now() - since) / 1000)) : start));
  useEffect(() => {
    const t = setInterval(() => setS((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return <AppText {...rest} style={[{ fontVariant: ['tabular-nums'] }, rest.style]}>{mm}:{ss}</AppText>;
}

/** Small pulsing "live" dot for active calls. */
export function LiveDot({ color = colors.online, size = 8 }: { color?: string; size?: number }) {
  const a = useAnimatedValue(0);
  useEffect(() => {
    if (motionOff()) return; // reduce motion: a steady dot, no pulse
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(a, { toValue: 1, duration: 900, useNativeDriver: true }),
      Animated.timing(a, { toValue: 0, duration: 900, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [a]);
  return (
    <View style={{ width: size * 2, height: size * 2, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={{ position: 'absolute', width: size * 2, height: size * 2, borderRadius: size, backgroundColor: color, opacity: a.interpolate({ inputRange: [0, 1], outputRange: [0, 0.35] }), transform: [{ scale: a.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1.2] }) }] }} />
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
    </View>
  );
}

/** Expanding ring used behind the voice-call avatar. */
export function PulseRing({ size, delay = 0 }: { size: number; delay?: number }) {
  const a = useAnimatedValue(0);
  useEffect(() => {
    if (motionOff()) { a.setValue(1); return; } // reduce motion: no expanding rings (1 = fully faded)
    const loop = Animated.loop(
      Animated.sequence([Animated.delay(delay), Animated.timing(a, { toValue: 1, duration: 2400, useNativeDriver: true }), Animated.timing(a, { toValue: 0, duration: 0, useNativeDriver: true })]),
    );
    loop.start();
    return () => loop.stop();
  }, [a, delay]);
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute', width: size, height: size, borderRadius: size / 2, borderWidth: 2, borderColor: rgba(colors.accentText, 0.5),
        opacity: a.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }),
        transform: [{ scale: a.interpolate({ inputRange: [0, 1], outputRange: [1, 1.7] }) }],
      }}
    />
  );
}
