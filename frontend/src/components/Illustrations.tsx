import React from 'react';
import { StyleSheet, View, type DimensionValue } from 'react-native';
import { LinearGradient as ExpoGradient } from 'expo-linear-gradient';
import Svg, { Circle, Defs, Ellipse, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

/** Cubbon Park photo placeholder (used for image bubbles). */
export function ParkScene({ width = 240, height = 180, radius = 12 }: { width?: DimensionValue; height?: DimensionValue; radius?: number }) {
  return (
    <View style={{ width, height, borderRadius: radius, overflow: 'hidden' }}>
      <Svg width="100%" height="100%" viewBox="0 0 248 186" preserveAspectRatio="xMidYMid slice">
        <Defs>
          <LinearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#9AD8F5" />
            <Stop offset="0.62" stopColor="#FCE7B2" />
            <Stop offset="1" stopColor="#F7C98B" />
          </LinearGradient>
        </Defs>
        <Rect width="248" height="186" fill="url(#sky)" />
        <Circle cx="196" cy="46" r="20" fill="#FFF4D6" opacity={0.95} />
        <Path d="M0 132 Q62 112 124 126 T248 118 V186 H0Z" fill="#3F8F4E" />
        <Path d="M0 150 Q80 136 150 150 T248 146 V186 H0Z" fill="#2F7A3F" />
        <Path d="M110 186 Q128 150 156 138 L170 140 Q142 156 136 186Z" fill="#E8D3A8" opacity={0.9} />
        <G fill="#1F5F31">
          <Circle cx="34" cy="98" r="30" /><Circle cx="64" cy="108" r="24" /><Circle cx="12" cy="112" r="20" />
          <Circle cx="214" cy="104" r="28" /><Circle cx="236" cy="92" r="22" />
        </G>
        <G fill="#2B7A3E"><Circle cx="46" cy="84" r="20" /><Circle cx="222" cy="86" r="18" /></G>
        <Rect x="31" y="118" width="6" height="22" fill="#5B3A22" />
        <Rect x="211" y="122" width="6" height="20" fill="#5B3A22" />
        <Rect x="92" y="96" width="44" height="30" rx="2" fill="#B91C1C" />
        <Path d="M88 96 L114 78 L140 96Z" fill="#B91C1C" />
        <G fill="#FDE68A"><Rect x="99" y="104" width="7" height="9" /><Rect x="111" y="104" width="7" height="9" /><Rect x="123" y="104" width="7" height="9" /></G>
      </Svg>
    </View>
  );
}

/** Full-bleed Marine Drive sunset (status viewer background). */
export function MarineDriveScene() {
  const lights = Array.from({ length: 16 }, (_, i) => ({ x: 10 + i * 25, y: 703 - Math.sin((i / 15) * Math.PI) * 32 + (i > 8 ? (i - 8) * 3 : 0) }));
  return (
    <Svg style={StyleSheet.absoluteFill} viewBox="0 0 390 844" preserveAspectRatio="xMidYMid slice">
      <Defs>
        <LinearGradient id="md" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#1E1B4B" />
          <Stop offset="0.3" stopColor="#5B2155" />
          <Stop offset="0.58" stopColor="#C2410C" />
          <Stop offset="0.67" stopColor="#FDBA74" />
        </LinearGradient>
      </Defs>
      <Rect width="390" height="844" fill="url(#md)" />
      <Circle cx="195" cy="545" r="58" fill="#FFE4B5" opacity={0.95} />
      <Rect x="0" y="560" width="390" height="284" fill="#3B1E4A" />
      <Path d="M0 560 H390 V600 Q195 580 0 600Z" fill="#7C3A5C" opacity={0.7} />
      <G fill="#FCD9A8" opacity={0.5}><Rect x="140" y="580" width="110" height="3" rx="1.5" /><Rect x="160" y="596" width="70" height="2" rx="1" /></G>
      <G fill="#1A0F24">
        <Rect x="0" y="470" width="30" height="92" /><Rect x="34" y="440" width="22" height="122" /><Rect x="58" y="488" width="38" height="74" />
        <Rect x="300" y="452" width="26" height="110" /><Rect x="328" y="476" width="34" height="86" /><Rect x="364" y="430" width="26" height="132" />
      </G>
      <Path d="M-10 700 Q195 640 400 720 L400 760 Q195 680 -10 740Z" fill="#120A18" />
      <G fill="#FDE68A">{lights.map((l, i) => <Circle key={i} cx={l.x} cy={l.y} r={2.6} />)}</G>
    </Svg>
  );
}

export interface PersonLook {
  bg: readonly [string, string];
  skin?: string;
  shirt?: string;
  hair?: string;
  long?: boolean;
  glasses?: boolean;
}

/** Stylised "camera feed" of a person for video-call placeholders. */
export function PersonScene({ bg, skin = '#B97A5B', shirt = '#334155', hair = '#1b1210', long, glasses }: PersonLook) {
  return (
    <View style={StyleSheet.absoluteFill}>
      <ExpoGradient colors={bg} start={{ x: 0.2, y: 0 }} end={{ x: 0.8, y: 1 }} style={StyleSheet.absoluteFill} />
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 200 300" preserveAspectRatio="xMidYMax slice">
        {long ? <Path d="M58 146 C50 88 80 80 100 80 C126 80 150 90 142 150 L148 228 C126 236 74 236 52 228Z" fill={hair} /> : null}
        <Path d="M22 300 C28 232 66 206 100 206 C134 206 172 232 178 300Z" fill={shirt} />
        <Rect x="87" y="168" width="26" height="44" rx="11" fill={skin} />
        <Ellipse cx="100" cy="138" rx="35" ry="43" fill={skin} />
        {long ? (
          <Path d="M64 132 C62 98 84 88 100 88 C122 88 140 100 136 130 C126 110 112 106 96 108 C82 110 70 118 64 132Z" fill={hair} />
        ) : (
          <Path d="M64 134 C58 96 84 86 100 86 C122 86 144 96 137 136 C133 116 121 106 100 106 C82 106 70 116 64 134Z" fill={hair} />
        )}
        {glasses ? (
          <G fill="none" stroke="#111" strokeWidth={3}>
            <Circle cx="86" cy="140" r="10" /><Circle cx="114" cy="140" r="10" /><Path d="M96 140h8" />
          </G>
        ) : null}
      </Svg>
      <ExpoGradient colors={['transparent', 'rgba(0,0,0,0.45)']} style={StyleSheet.absoluteFill} start={{ x: 0.5, y: 0.4 }} end={{ x: 0.5, y: 1 }} />
    </View>
  );
}

export const looks = {
  priya: { bg: ['#4A3A33', '#17110F'], long: true, skin: '#C58C6D', shirt: '#9F1239', hair: '#1a100c' },
  me: { bg: ['#2B3A4A', '#141C26'], skin: '#A86F4F', shirt: '#1F2937', glasses: true },
  rohan: { bg: ['#1E3A47', '#0D1A21'], skin: '#B07A58', shirt: '#0E7490' },
  ananya: { bg: ['#3B2D4F', '#18122A'], long: true, skin: '#C99377', shirt: '#6D28D9' },
  kabir: { bg: ['#4A3A22', '#1E170D'], skin: '#A26A48', shirt: '#B45309', hair: '#2a1a0a' },
  sneha: { bg: ['#1F3B2F', '#0C1A14'], long: true, skin: '#B98066', shirt: '#047857' },
} satisfies Record<string, PersonLook>;
