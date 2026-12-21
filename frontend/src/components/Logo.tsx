import React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';

/**
 * PingUp mark: a speech bubble with an upward "ping" chevron and a notification dot,
 * on a maroon gradient tile. Same geometry as assets/brand/logo.svg.
 */
export function Logo({ size = 56 }: { size?: number }) {
  return (
    <View
      style={{
        width: size, height: size, borderRadius: size * 0.293,
        shadowColor: colors.accent, shadowOpacity: 0.7, shadowRadius: size / 3, shadowOffset: { width: 0, height: size / 6 },
        elevation: 12,
      }}
    >
      <Svg width={size} height={size} viewBox="0 0 1024 1024">
        <Defs>
          <LinearGradient id="pg" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#B12A55" />
            <Stop offset="1" stopColor="#5C162B" />
          </LinearGradient>
          <RadialGradient id="ph" cx="0.3" cy="0.2" r="0.8">
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.16" />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect width="1024" height="1024" rx="300" fill="url(#pg)" />
        <Rect width="1024" height="1024" rx="300" fill="url(#ph)" />
        <G transform="translate(225 225) scale(23.9)">
          <Path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" fill="none" stroke="#FFFFFF" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
          <Path d="m8.5 13.6 3.5-3.5 3.5 3.5" fill="none" stroke="#FFFFFF" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
          <Circle cx="20.3" cy="3.7" r="1.65" fill="#FFD6E2" />
        </G>
      </Svg>
    </View>
  );
}

/** "PingUp" wordmark — Montserrat ExtraBold, "Up" in accent text colour. */
export function Wordmark({ size = 26 }: { size?: number }) {
  return (
    <AppText style={{ fontFamily: fonts.display, fontSize: size, lineHeight: size * 1.2, letterSpacing: -size * 0.02 }}>
      Ping<AppText style={{ fontFamily: fonts.display, fontSize: size }} color={colors.accentText}>Up</AppText>
    </AppText>
  );
}
