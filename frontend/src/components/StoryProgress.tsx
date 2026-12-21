import React, { useEffect, useRef } from 'react';
import { Animated, View, useAnimatedValue } from 'react-native';

/** Segmented story progress. The active segment fills over `duration` ms then calls onDone. Pausing keeps its position. */
export function StoryProgress({ count, index, duration = 5000, paused, onDone }: { count: number; index: number; duration?: number; paused?: boolean; onDone: () => void }) {
  const a = useAnimatedValue(0);
  const current = useRef(0);
  const doneRef = useRef(onDone);
  useEffect(() => { doneRef.current = onDone; });

  useEffect(() => {
    const id = a.addListener((v) => { current.current = v.value; });
    return () => a.removeListener(id);
  }, [a]);

  useEffect(() => {
    a.setValue(0);
    current.current = 0;
  }, [index, a]);

  useEffect(() => {
    if (paused) { a.stopAnimation(); return; }
    const anim = Animated.timing(a, { toValue: 1, duration: Math.max(50, duration * (1 - current.current)), useNativeDriver: false });
    anim.start(({ finished }) => { if (finished) doneRef.current(); });
    return () => anim.stop();
  }, [index, paused, duration, a]);

  return (
    <View style={{ flexDirection: 'row', gap: 4 }}>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)', overflow: 'hidden' }}>
          {i < index ? <View style={{ flex: 1, backgroundColor: '#fff' }} /> : null}
          {i === index ? (
            <Animated.View style={{ height: '100%', backgroundColor: '#fff', width: a.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }} />
          ) : null}
        </View>
      ))}
    </View>
  );
}
