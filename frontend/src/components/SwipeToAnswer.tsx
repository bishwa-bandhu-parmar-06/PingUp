import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, View, useAnimatedValue } from 'react-native';
import * as Haptics from 'expo-haptics';
import { ChevronUp, Phone, Video } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { motionOff } from '@/components/Motion';
import { SWIPE_ANSWER_DISTANCE, clampDrag, swipeEnd } from '@/lib/swipeAnswerCore';
import { t } from '@/i18n';

const ARROWS = 3;
const GREEN = '#16A34A';

/** One small chevron that fades in and drifts up, staggered so the three read as a moving arrow. */
function RisingChevron({ index }: { index: number }) {
  const v = useAnimatedValue(motionOff() ? 0.6 : 0);
  useEffect(() => {
    if (motionOff()) return;
    // bottom arrow first, top arrow last, then a short rest
    const loop = Animated.loop(Animated.sequence([
      Animated.delay(index * 170),
      Animated.timing(v, { toValue: 1, duration: 420, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: 420, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      Animated.delay((ARROWS - 1 - index) * 170 + 260),
    ]));
    loop.start();
    return () => loop.stop();
  }, [v, index]);
  return (
    <Animated.View style={{ opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.15, 1] }), transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [4, -4] }) }], marginTop: -8 }}>
      <ChevronUp size={22} color="#fff" strokeWidth={2.6} />
    </Animated.View>
  );
}

/** The incoming call's answer button: swipe it up to answer; animated arrows above it show the way. */
export function SwipeToAnswer({ media, disabled, onAnswer }: { media: 'voice' | 'video'; disabled?: boolean; onAnswer: () => void }) {
  const drag = useAnimatedValue(0);
  const answerRef = useRef(onAnswer);
  useEffect(() => { answerRef.current = onAnswer; });
  // a swipe past the goal bumps this; the effect then calls the latest onAnswer
  const [answered, setAnswered] = useState(0);
  useEffect(() => { if (answered) answerRef.current(); }, [answered]);

  const [pan] = useState(() => {
    const springBack = () => Animated.spring(drag, { toValue: 0, friction: 6, tension: 80, useNativeDriver: true }).start();
  return PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4,
    onPanResponderGrant: () => { void Haptics.selectionAsync().catch(() => {}); },
    onPanResponderMove: (_, g) => drag.setValue(clampDrag(g.dy)),
    onPanResponderRelease: (_, g) => {
      const end = swipeEnd(g.dy, g.vy);
      if (end === 'answer') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        Animated.timing(drag, { toValue: -SWIPE_ANSWER_DISTANCE * 1.25, duration: 120, useNativeDriver: true }).start();
        setAnswered((n) => n + 1);
      } else if (end === 'tap') {
        // a tap only nudges the button up: it has to be swiped
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        Animated.sequence([
          Animated.timing(drag, { toValue: -28, duration: 160, easing: Easing.out(Easing.quad), useNativeDriver: true }),
          Animated.spring(drag, { toValue: 0, friction: 4, tension: 90, useNativeDriver: true }),
        ]).start();
      } else springBack();
    },
    onPanResponderTerminate: springBack,
  });
  });

  // arrows and the label fade as the button rises; the button grows a little near the goal
  const rest = drag.interpolate({ inputRange: [-SWIPE_ANSWER_DISTANCE, 0], outputRange: [0, 1], extrapolate: 'clamp' });
  const scale = drag.interpolate({ inputRange: [-SWIPE_ANSWER_DISTANCE, 0], outputRange: [1.12, 1], extrapolate: 'clamp' });
  const label = t(media === 'video' ? 'callScreen.acceptVideo' : 'callScreen.acceptVoice');

  return (
    <View style={{ alignItems: 'center' }}>
      <Animated.View style={{ alignItems: 'center', marginBottom: 6, opacity: rest }} importantForAccessibility="no-hide-descendants">
        {Array.from({ length: ARROWS }, (_, i) => ARROWS - 1 - i).map((i) => <RisingChevron key={i} index={i} />)}
      </Animated.View>
      <Animated.View
        {...(disabled ? {} : pan.panHandlers)}
        accessible
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t('callScreen.swipeUp')}
        accessibilityState={{ disabled: !!disabled }}
        // screen readers can't swipe: a double-tap answers
        accessibilityActions={[{ name: 'activate' }]}
        onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'activate' && !disabled) onAnswer(); }}
        hitSlop={16}
        style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: GREEN, alignItems: 'center', justifyContent: 'center', shadowColor: '#22C55E', shadowOpacity: 0.6, shadowRadius: 16, elevation: 10, transform: [{ translateY: drag }, { scale }] }}
      >
        {media === 'video' ? <Video size={30} color="#fff" /> : <Phone size={30} color="#fff" />}
      </Animated.View>
      <Animated.View style={{ opacity: rest, marginTop: 10, maxWidth: 120 }}>
        <AppText variant="caption" color="rgba(255,255,255,0.75)" numberOfLines={2} style={{ textAlign: 'center' }}>{t('callScreen.swipeUp')}</AppText>
      </Animated.View>
    </View>
  );
}
