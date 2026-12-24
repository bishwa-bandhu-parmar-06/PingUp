import React, { useEffect } from 'react';
import { Animated, Easing, Pressable, View, useAnimatedValue } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { ArrowDown, ArrowUp, X } from 'lucide-react-native';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { t } from '@/i18n';

export type LoaderState =
  | { kind: 'active'; direction: 'up' | 'down'; progress?: number; onCancel?: () => void }
  | { kind: 'retry'; direction: 'up' | 'down'; onPress: () => void; label?: string }
  | { kind: 'idle'; direction: 'up' | 'down'; onPress: () => void; label?: string };

const AnimatedSvg = Animated.createAnimatedComponent(Svg);

/** WhatsApp's media loader: a dark translucent circle on the photo. Active → a progress ring (a spinning arc while
 *  progress is unknown) around ✕ to cancel. Failed → an ↑/↓ "Retry" pill. */
export function MediaLoader({ state, size = 50 }: { state: LoaderState; size?: number }) {
  const spin = useAnimatedValue(0);
  const indeterminate = state.kind === 'active' && state.progress === undefined;
  useEffect(() => {
    if (!indeterminate) return;
    const loop = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [indeterminate, spin]);

  if (state.kind !== 'active') {
    const Arrow = state.direction === 'up' ? ArrowUp : ArrowDown;
    const label = state.label ?? (state.kind === 'retry' ? t('common.retry') : undefined);
    return (
      <Pressable
        onPress={state.onPress}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={state.kind === 'retry' ? (state.direction === 'up' ? t('bubble.retrySending') : t('bubble.retryDownload')) : state.direction === 'up' ? t('common.send') : label ? t('bubble.downloadSize', { size: label }) : t('common.download')}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingLeft: 12, paddingRight: label ? 16 : 12, borderRadius: 20,
          backgroundColor: pressed ? 'rgba(0,0,0,0.75)' : 'rgba(0,0,0,0.6)',
        })}
      >
        <Arrow size={18} color={colors.white} strokeWidth={2.4} />
        {label ? <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.white}>{label}</AppText> : null}
      </Pressable>
    );
  }

  const stroke = 3;
  const r = (size - stroke) / 2 - 2;
  const c = 2 * Math.PI * r;
  const p = state.progress ?? 0.28; // indeterminate: a quarter arc that spins
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Pressable
      onPress={state.onCancel}
      disabled={!state.onCancel}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={`${state.progress !== undefined ? t(state.direction === 'up' ? 'bubble.sendingPct' : 'bubble.downloadingPct', { pct: Math.round(state.progress * 100) }) : t(state.direction === 'up' ? 'bubble.sendingA11y' : 'bubble.downloadingA11y')}${state.onCancel ? `. ${t('common.cancel')}` : ''}`}
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}
    >
      <AnimatedSvg width={size} height={size} style={{ position: 'absolute', transform: indeterminate ? [{ rotate }] : [{ rotate: '-90deg' }] }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(255,255,255,0.18)" strokeWidth={stroke} fill="none" />
        <Circle
          cx={size / 2} cy={size / 2} r={r} stroke={colors.white} strokeWidth={stroke} fill="none" strokeLinecap="round"
          strokeDasharray={`${c} ${c}`} strokeDashoffset={c * (1 - Math.max(0.02, Math.min(1, p)))}
        />
      </AnimatedSvg>
      {state.onCancel ? <X size={size * 0.38} color={colors.white} strokeWidth={2.4} /> : <View />}
    </Pressable>
  );
}
