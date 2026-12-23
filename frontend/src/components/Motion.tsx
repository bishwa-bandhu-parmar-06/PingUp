/** Small motion primitives. Everything animates transform/opacity on the native driver, so it stays at 60 fps even
 *  while JS is busy (mid-range Android included). */
import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, View, useAnimatedValue, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

/** Respect the OS "reduce motion" setting. */
let reduceMotion = false;
AccessibilityInfo.isReduceMotionEnabled().then((v) => { reduceMotion = v; }).catch(() => {});
AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => { reduceMotion = v; });
export const motionOff = () => reduceMotion;

/** Pressable that springs down to `scaleTo` while pressed. */
export function PressableScale({ children, style, scaleTo = 0.94, ...rest }: Omit<PressableProps, 'style' | 'children'> & { children: React.ReactNode; style?: StyleProp<ViewStyle>; scaleTo?: number }) {
  const s = useAnimatedValue(1);
  const to = (v: number) => Animated.spring(s, { toValue: v, useNativeDriver: true, speed: 40, bounciness: v === 1 ? 8 : 0 }).start();
  return (
    <Pressable
      {...rest}
      onPressIn={(e) => { if (!motionOff()) to(scaleTo); rest.onPressIn?.(e); }}
      onPressOut={(e) => { to(1); rest.onPressOut?.(e); }}
    >
      <Animated.View style={[style, { transform: [{ scale: s }] }]}>{children}</Animated.View>
    </Pressable>
  );
}

/** Slides + fades its child in once on mount (used for freshly sent bubbles). */
export function EnterView({ children, enabled = true, from = 14, style }: { children: React.ReactNode; enabled?: boolean; from?: number; style?: StyleProp<ViewStyle> }) {
  // decide once, at mount — re-renders must not replay the animation
  const [animate] = useState(() => enabled && !motionOff());
  const a = useAnimatedValue(animate ? 0 : 1);
  useEffect(() => {
    if (animate) Animated.spring(a, { toValue: 1, useNativeDriver: true, speed: 18, bounciness: 6 }).start();
  }, [a, animate]);
  return (
    <Animated.View
      style={[style, {
        opacity: a,
        transform: [
          { translateY: a.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) },
          { scale: a.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
        ],
      }]}
    >
      {children}
    </Animated.View>
  );
}

/** Re-plays a springy "pop" every time `trigger` changes (reaction pills, like hearts). */
export function PopOnChange({ trigger, children, style, peak = 1.35 }: { trigger: unknown; children: React.ReactNode; style?: StyleProp<ViewStyle>; peak?: number }) {
  const s = useAnimatedValue(1);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (motionOff()) return;
    s.setValue(0.6);
    Animated.sequence([
      Animated.timing(s, { toValue: peak, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.spring(s, { toValue: 1, useNativeDriver: true, speed: 14, bounciness: 12 }),
    ]).start();
  }, [trigger, s, peak]);
  return <Animated.View style={[style, { transform: [{ scale: s }] }]}>{children}</Animated.View>;
}

/** Three bouncing dots — the typing indicator. */
export function TypingDots({ color, size = 5 }: { color: string; size?: number }) {
  const d0 = useAnimatedValue(0);
  const d1 = useAnimatedValue(0);
  const d2 = useAnimatedValue(0);
  useEffect(() => {
    const dots = [d0, d1, d2];
    if (reduceMotion) return; // reduce motion: three still dots
    const loop = Animated.loop(
      Animated.stagger(140, dots.map((d) =>
        Animated.sequence([
          Animated.timing(d, { toValue: 1, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: true }),
          Animated.timing(d, { toValue: 0, duration: 260, easing: Easing.in(Easing.quad), useNativeDriver: true }),
        ]),
      )),
    );
    loop.start();
    return () => loop.stop();
  }, [d0, d1, d2]);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: size * 0.6, height: size * 3, paddingTop: size }} accessibilityElementsHidden>
      {[d0, d1, d2].map((d, i) => (
        <Animated.View
          key={i}
          style={{
            width: size, height: size, borderRadius: size / 2, backgroundColor: color,
            opacity: d.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
            transform: [{ translateY: d.interpolate({ inputRange: [0, 1], outputRange: [0, -size * 0.9] }) }],
          }}
        />
      ))}
    </View>
  );
}

/** Big emoji that floats up and fades — feedback for liking/reacting to a status. */
export function FloatingEmoji({ emoji, onDone }: { emoji: string; onDone: () => void }) {
  const a = useAnimatedValue(0);
  const done = useRef(onDone);
  useEffect(() => { done.current = onDone; });
  useEffect(() => {
    if (reduceMotion) { done.current(); return; } // reduce motion: no floating emoji (the reaction itself still shows)
    Animated.timing(a, { toValue: 1, duration: 1100, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(() => done.current());
  }, [a]);
  return (
    <Animated.Text
      pointerEvents="none"
      style={{
        position: 'absolute', alignSelf: 'center', top: '38%', fontSize: 96,
        opacity: a.interpolate({ inputRange: [0, 0.15, 0.7, 1], outputRange: [0, 1, 1, 0] }),
        transform: [
          { translateY: a.interpolate({ inputRange: [0, 1], outputRange: [40, -140] }) },
          { scale: a.interpolate({ inputRange: [0, 0.2, 0.35, 1], outputRange: [0.3, 1.25, 1, 0.9] }) },
        ],
      }}
    >
      {emoji}
    </Animated.Text>
  );
}
