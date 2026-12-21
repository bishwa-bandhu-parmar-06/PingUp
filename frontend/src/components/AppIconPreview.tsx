import React, { useId } from 'react';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import type { AppIconDef } from '@/lib/appIconsCore';

/** A launcher icon as the home screen shows it (rounded square), drawn from the same artwork. */
export function AppIconPreview({ icon, size = 64 }: { icon: AppIconDef; size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Defs>
        <LinearGradient id={`b${uid}`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={icon.bg[0]} />
          <Stop offset="1" stopColor={icon.bg[1]} />
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="24" height="24" rx="6" fill={`url(#b${uid})`} />
      {/* the glyph sits in the middle 60% like the adaptive icon's safe zone */}
      <Path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" transform="translate(4.8 4.8) scale(0.6)" fill="none" stroke={icon.fg} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
      <Path d="m8.5 13.6 3.5-3.5 3.5 3.5" transform="translate(4.8 4.8) scale(0.6)" fill="none" stroke={icon.fg} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
      <Circle cx={20.3 * 0.6 + 4.8} cy={3.7 * 0.6 + 4.8} r={1.65 * 0.6} fill={icon.dot} />
    </Svg>
  );
}
