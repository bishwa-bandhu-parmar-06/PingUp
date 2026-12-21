/**
 * Live wallpapers: slow, gentle motion drawn on the phone (no video files) — aurora glows, rising
 * bubbles, twinkling stars, rolling waves. Transform / opacity only, on the native driver, so it costs
 * almost nothing while you chat. Still when `still` (thumbnails) or the phone's Reduce motion is on.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View, useAnimatedValue } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle, Defs, Path, RadialGradient, Stop } from 'react-native-svg';
import type { LiveDef } from '@/lib/wallpaper';

function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (alive) setReduce(v); });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => { alive = false; sub.remove(); };
  }, []);
  return reduce;
}

/** 0 → 1 → 0 forever (or held at `rest` when still) */
function useLoop(duration: number, still: boolean, delay = 0, pingPong = true) {
  const v = useAnimatedValue(0);
  useEffect(() => {
    if (still) { v.setValue(0.5); return; }
    const one = Animated.timing(v, { toValue: 1, duration, easing: pingPong ? Easing.inOut(Easing.sin) : Easing.linear, useNativeDriver: true });
    const anim = Animated.loop(pingPong
      ? Animated.sequence([Animated.delay(delay), one, Animated.timing(v, { toValue: 0, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: true })])
      : Animated.sequence([Animated.delay(delay), one, Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true })]));
    anim.start();
    return () => anim.stop();
  }, [v, duration, still, delay, pingPong]);
  return v;
}

/** a big soft glow drifting around */
function Glow({ color, size, x, y, dx, dy, duration, still, id }: { color: string; size: number; x: number; y: number; dx: number; dy: number; duration: number; still: boolean; id: string }) {
  const t = useLoop(duration, still);
  const tx = t.interpolate({ inputRange: [0, 1], outputRange: [-dx, dx] });
  const ty = t.interpolate({ inputRange: [0, 1], outputRange: [-dy, dy] });
  const sc = t.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.9, 1.12, 0.95] });
  return (
    <Animated.View style={{ position: 'absolute', left: x - size / 2, top: y - size / 2, width: size, height: size, transform: [{ translateX: tx }, { translateY: ty }, { scale: sc }] }}>
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={color} stopOpacity={0.55} />
            <Stop offset="0.55" stopColor={color} stopOpacity={0.18} />
            <Stop offset="1" stopColor={color} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={size / 2} cy={size / 2} r={size / 2} fill={`url(#${id})`} />
      </Svg>
    </Animated.View>
  );
}

function Bubble({ color, x, size, h, duration, delay, still }: { color: string; x: number; size: number; h: number; duration: number; delay: number; still: boolean }) {
  const t = useLoop(duration, still, delay, false);
  const ty = t.interpolate({ inputRange: [0, 1], outputRange: [h + size, -size * 2] });
  const sway = t.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, 8, 0, -8, 0] });
  const op = t.interpolate({ inputRange: [0, 0.1, 0.85, 1], outputRange: [0, 0.55, 0.4, 0] });
  return (
    <Animated.View style={{ position: 'absolute', left: x, top: 0, width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: color, backgroundColor: `${color}22`, opacity: still ? 0.4 : op, transform: [{ translateY: still ? h * ((x * 7) % 1 || 0.5) : ty }, { translateX: sway }] }} />
  );
}

function Twinkle({ color, x, y, r, duration, delay, still }: { color: string; x: number; y: number; r: number; duration: number; delay: number; still: boolean }) {
  const t = useLoop(duration, still, delay);
  const op = t.interpolate({ inputRange: [0, 1], outputRange: [0.15, 1] });
  return <Animated.View style={{ position: 'absolute', left: x - r, top: y - r, width: r * 2, height: r * 2, borderRadius: r, backgroundColor: color, opacity: still ? 0.7 : op }} />;
}

function Wave({ color, w, h, y, amp, duration, opacity, still }: { color: string; w: number; h: number; y: number; amp: number; duration: number; opacity: number; still: boolean }) {
  const t = useLoop(duration, still, 0, false);
  const tx = t.interpolate({ inputRange: [0, 1], outputRange: [0, -w] });
  // two identical periods side by side, slid left by one period: seamless
  const seg = w / 2;
  let d = `M0 ${y}`;
  for (let i = 0; i < 4; i++) d += ` q ${seg / 2} ${i % 2 ? amp : -amp} ${seg} 0`;
  d += ` V ${h} H 0 Z`;
  return (
    <Animated.View style={{ position: 'absolute', left: 0, top: 0, width: w * 2, height: h, transform: [{ translateX: tx }] }}>
      <Svg width={w * 2} height={h}><Path d={d} fill={color} fillOpacity={opacity} /></Svg>
    </Animated.View>
  );
}

/** pseudo-random but stable positions */
const rand = (i: number, salt: number) => {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

export const LiveWallpaper = React.memo(function LiveWallpaper({ def, still = false }: { def: LiveDef; still?: boolean }) {
  const reduce = useReduceMotion();
  const quiet = still || reduce;
  const [box, setBox] = useState({ w: 0, h: 0 });
  const { w, h } = box;
  const items = useMemo(() => Array.from({ length: def.kind === 'stars' ? 26 : 14 }, (_, i) => i), [def.kind]);

  let layer: React.ReactNode = null;
  if (w > 0) {
    if (def.kind === 'aurora') {
      layer = def.tint.map((c, i) => (
        <Glow key={i} id={`glow${def.id}${i}`} color={c} size={Math.max(w, h) * (0.9 - i * 0.12)} x={w * [0.25, 0.8, 0.45][i % 3]} y={h * [0.25, 0.5, 0.82][i % 3]}
          dx={w * 0.18} dy={h * 0.08} duration={9000 + i * 3500} still={quiet} />
      ));
    } else if (def.kind === 'bubbles') {
      layer = items.map((i) => (
        <Bubble key={i} color={def.tint[i % def.tint.length]} x={rand(i, 1) * (w - 20)} size={8 + rand(i, 2) * 26} h={h} duration={9000 + rand(i, 3) * 9000} delay={rand(i, 4) * 9000} still={quiet} />
      ));
    } else if (def.kind === 'stars') {
      layer = (
        <>
          <Svg width={w} height={h} style={StyleSheet.absoluteFill}>
            {Array.from({ length: 70 }, (_, i) => <Circle key={i} cx={rand(i, 9) * w} cy={rand(i, 8) * h} r={0.6 + rand(i, 7) * 0.9} fill={def.tint[i % 2]} fillOpacity={0.35 + rand(i, 6) * 0.4} />)}
          </Svg>
          {items.map((i) => <Twinkle key={i} color={def.tint[i % def.tint.length]} x={rand(i, 5) * w} y={rand(i, 4) * h} r={1.2 + rand(i, 3) * 1.6} duration={1400 + rand(i, 2) * 2600} delay={rand(i, 1) * 3000} still={quiet} />)}
          <Glow id={`neb${def.id}`} color={def.tint[1]} size={w * 1.2} x={w * 0.7} y={h * 0.3} dx={w * 0.05} dy={h * 0.03} duration={16000} still={quiet} />
        </>
      );
    } else {
      layer = (
        <>
          <Wave color={def.tint[0]} w={w} h={h} y={h * 0.62} amp={h * 0.04} duration={14000} opacity={0.18} still={quiet} />
          <Wave color={def.tint[1]} w={w} h={h} y={h * 0.72} amp={h * 0.035} duration={9000} opacity={0.22} still={quiet} />
          <Wave color={def.tint[0]} w={w} h={h} y={h * 0.84} amp={h * 0.03} duration={6500} opacity={0.3} still={quiet} />
        </>
      );
    }
  }
  return (
    <View style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      <LinearGradient colors={[def.base[0], def.base[1]]} style={StyleSheet.absoluteFill} />
      {layer}
    </View>
  );
});
