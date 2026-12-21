/**
 * A small horizontal slider in plain JS (PanResponder), so it needs no native module or rebuild.
 * Value runs 0 … max; reports continuously while dragging. Accessible as an adjustable control.
 */
import React, { useMemo, useState } from 'react';
import { PanResponder, View } from 'react-native';
import { useLatest } from './editor/EditCanvas';
import { colors } from '@/theme';

interface Props {
  value: number;
  max: number;
  onChange: (v: number) => void;
  label: string;
  step?: number;
}

const THUMB = 22;

export function DimSlider({ value, max, onChange, label, step = 0.05 }: Props) {
  const [width, setWidth] = useState(0);
  const latest = useLatest({ width, max, onChange });

  // the children ignore touches, so locationX is always measured from the track's left edge
  const responder = useMemo(() => {
    const report = (x: number) => {
      const { width: w, max: m, onChange: cb } = latest();
      const t = Math.min(1, Math.max(0, (x - THUMB / 2) / Math.max(1, w - THUMB)));
      cb(Math.round(t * m * 100) / 100);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => report(e.nativeEvent.locationX),
      onPanResponderMove: (e) => report(e.nativeEvent.locationX),
    });
  }, [latest]);

  const t = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const x = t * Math.max(0, width - THUMB);
  const pct = Math.round(t * 100);

  return (
    <View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: pct, text: `${pct}%` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        const d = e.nativeEvent.actionName === 'increment' ? step : -step;
        onChange(Math.round(Math.min(max, Math.max(0, value + d)) * 100) / 100);
      }}
      hitSlop={{ top: 12, bottom: 12 }}
      style={{ height: 32, justifyContent: 'center' }}
      {...responder.panHandlers}
    >
      <View pointerEvents="none" style={{ height: 4, borderRadius: 2, marginHorizontal: THUMB / 2, backgroundColor: colors.borderStrong, overflow: 'hidden' }}>
        <View style={{ width: x, height: 4, backgroundColor: colors.accent }} />
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute', left: x, width: THUMB, height: THUMB, borderRadius: THUMB / 2,
          backgroundColor: colors.text, borderWidth: 3, borderColor: colors.accent,
        }}
      />
    </View>
  );
}
