import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated as RNAnimated, useAnimatedValue } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { clampPan, clampZoom, DOUBLE_TAP_ZOOM, fitted, zoomAround, type Size } from '@/lib/zoomMath';
import { t } from '@/i18n';

const EASE = { duration: 200 };

/** Pinch to zoom at the fingers, drag when zoomed, double-tap to zoom in / out; `rotation` turns it smoothly.
 *  Native gestures: they win over the swipe between photos as soon as a second finger is down. */
export function ZoomablePhoto({ uri, width, height, rotation = 0, onZoom, onTap }: { uri: string; width: number; height: number; rotation?: number; onZoom: (zoomed: boolean) => void; onTap: () => void }) {
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const start = useSharedValue({ s: 1, x: 0, y: 0, fx: 0, fy: 0 });
  const [zoomed, setZoomed] = useState(false);
  const [photo, setPhoto] = useState<Size | null>(null);

  const turn = useAnimatedValue(rotation);
  const shownTurn = useRef(rotation);
  useEffect(() => {
    // opening a photo doesn't turn it: only a tap on Rotate does
    if (shownTurn.current === rotation) return;
    shownTurn.current = rotation;
    // 270 → 0 keeps turning clockwise (to 360) instead of spinning back
    RNAnimated.timing(turn, { toValue: rotation === 0 ? 360 : rotation, duration: 220, useNativeDriver: true }).start(() => { if (rotation === 0) turn.setValue(0); });
  }, [rotation, turn]);
  const rotate = turn.interpolate({ inputRange: [0, 360], outputRange: ['0deg', '360deg'] });

  // a quarter turn swaps the box so "contain" still fits the screen
  const sideways = rotation % 180 !== 0;
  const boxW = sideways ? height : width;
  const boxH = sideways ? width : height;
  const fit = fitted({ width: boxW, height: boxH }, photo);
  const shownW = sideways ? fit.height : fit.width;
  const shownH = sideways ? fit.width : fit.height;

  // the phone or the photo was turned: back to the whole photo
  const shape = `${width}x${height}/${rotation}`;
  const lastShape = useRef(shape);
  useEffect(() => {
    if (lastShape.current === shape) return;
    lastShape.current = shape;
    scale.set(1);
    x.set(0);
    y.set(0);
    setZoomed(false);
    onZoom(false);
  }, [shape, scale, x, y, onZoom]);

  const gesture = useMemo(() => {
    const tell = (z: boolean) => { setZoomed(z); onZoom(z); };
    const pinch = Gesture.Pinch()
      .onStart((e) => {
        'worklet';
        start.set({ s: scale.get(), x: x.get(), y: y.get(), fx: e.focalX - width / 2, fy: e.focalY - height / 2 });
        scheduleOnRN(tell, true);
      })
      .onUpdate((e) => {
        'worklet';
        // lifting one finger makes the middle point jump: ignore it
        if (e.numberOfPointers < 2) return;
        const g = start.get();
        const s = clampZoom(g.s * e.scale);
        scale.set(s);
        x.set(clampPan(zoomAround(g.x, g.fx, e.focalX - width / 2, g.s, s), shownW, width, s));
        y.set(clampPan(zoomAround(g.y, g.fy, e.focalY - height / 2, g.s, s), shownH, height, s));
      })
      .onEnd(() => {
        'worklet';
        if (scale.get() > 1.05) return;
        scale.set(withTiming(1, EASE));
        x.set(withTiming(0, EASE));
        y.set(withTiming(0, EASE));
        scheduleOnRN(tell, false);
      });
    const pan = Gesture.Pan()
      .enabled(zoomed)
      .maxPointers(1)
      .onChange((e) => {
        'worklet';
        x.set(clampPan(x.get() + e.changeX, shownW, width, scale.get()));
        y.set(clampPan(y.get() + e.changeY, shownH, height, scale.get()));
      });
    const double = Gesture.Tap()
      .numberOfTaps(2)
      .maxDistance(24)
      .onEnd((e, ok) => {
        'worklet';
        if (!ok) return;
        const s = scale.get() > 1 ? 1 : DOUBLE_TAP_ZOOM;
        const fx = e.x - width / 2;
        const fy = e.y - height / 2;
        scale.set(withTiming(s, EASE));
        x.set(withTiming(s === 1 ? 0 : clampPan(zoomAround(0, fx, fx, 1, s), shownW, width, s), EASE));
        y.set(withTiming(s === 1 ? 0 : clampPan(zoomAround(0, fy, fy, 1, s), shownH, height, s), EASE));
        scheduleOnRN(tell, s > 1);
      });
    // shows / hides the bars, only once it's clearly not a double tap
    const single = Gesture.Tap()
      .maxDistance(10)
      .onEnd((_e, ok) => {
        'worklet';
        if (ok) scheduleOnRN(onTap);
      });
    return Gesture.Simultaneous(pinch, pan, Gesture.Exclusive(double, single));
  }, [zoomed, width, height, shownW, shownH, onZoom, onTap, scale, x, y, start]);

  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: scale.get() }] }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        collapsable={false}
        accessible
        accessibilityRole="image"
        accessibilityLabel={t('common.photo')}
        accessibilityHint={t('msgScreens.zoomHint')}
        accessibilityActions={[{ name: 'activate' }]}
        onAccessibilityAction={onTap}
        style={{ width, height, overflow: 'hidden' }}
      >
        <Animated.View style={[{ width, height, alignItems: 'center', justifyContent: 'center' }, moved]}>
          <RNAnimated.Image
            source={{ uri }}
            onLoad={(e) => { const s = e.nativeEvent.source; if (s?.width && s.height) setPhoto({ width: s.width, height: s.height }); }}
            // decoded larger than the screen, so it stays sharp when zoomed
            resizeMethod="resize"
            resizeMultiplier={2}
            style={{ width: boxW, height: boxH, transform: [{ rotate }] }}
            resizeMode="contain"
          />
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}
