import React, { useState, useSyncExternalStore } from 'react';
import { Image, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle } from 'react-native-svg';
import { getPerson, initialsOf, peopleVersion, subscribePeople } from '@/data/people';
import { colors, fonts } from '@/theme';

export interface AvatarProps {
  id: string;
  size?: number;
  online?: boolean;
  /** Status ring: 'new' (accent) or 'seen' (grey); split into `segments` arcs */
  ring?: 'new' | 'seen';
  segments?: number;
  /** Colour behind the avatar (used for the gap around the online dot / ring) */
  bg?: string;
}

/** Profile photo when there is one (falls back to the gradient + initials if it can't load); emoji for groups. */
export function Avatar({ id, size = 48, online, ring, segments = 1, bg = colors.bg }: AvatarProps) {
  useSyncExternalStore(subscribePeople, peopleVersion); // repaint when someone's photo changes
  const p = getPerson(id);
  const [broken, setBroken] = useState<string | null>(null);
  const photo = p.avatarUrl && /^(https?|file):/.test(p.avatarUrl) && broken !== p.avatarUrl ? p.avatarUrl : null;
  const label = p.emoji ?? initialsOf(p);
  const dot = Math.max(10, Math.round(size * 0.25));
  const ringPad = ring ? 5 : 0;
  const outer = size + ringPad * 2;

  let ringEl: React.ReactNode = null;
  if (ring) {
    const r = outer / 2 - 1.5;
    const c = 2 * Math.PI * r;
    const gap = segments > 1 ? 6 : 0;
    const seg = c / segments - gap;
    ringEl = (
      <Svg width={outer} height={outer} style={{ position: 'absolute', top: 0, left: 0 }}>
        <Circle
          cx={outer / 2} cy={outer / 2} r={r}
          stroke={ring === 'seen' ? colors.control : colors.accentText}
          strokeWidth={2.6} fill="none"
          strokeDasharray={segments > 1 ? `${seg} ${gap}` : undefined}
          strokeLinecap="butt"
          transform={`rotate(-90 ${outer / 2} ${outer / 2})`}
        />
      </Svg>
    );
  }

  return (
    <View style={{ width: outer, height: outer, alignItems: 'center', justifyContent: 'center' }}>
      {ringEl}
      <LinearGradient
        colors={p.gradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center' }}
      >
        <Text
          style={{ color: colors.white, fontFamily: fonts.semibold, fontSize: p.emoji ? size * 0.44 : size * 0.36 }}
          allowFontScaling={false}
        >
          {label}
        </Text>
      </LinearGradient>
      {photo ? (
        <Image
          source={{ uri: photo }}
          onError={() => setBroken(photo)}
          style={{ position: 'absolute', top: ringPad, left: ringPad, width: size, height: size, borderRadius: size / 2, backgroundColor: colors.raised }}
          accessibilityIgnoresInvertColors
        />
      ) : null}
      {online ? (
        <View
          style={{
            position: 'absolute', right: ringPad + (size > 60 ? 3 : 0), bottom: ringPad + (size > 60 ? 3 : 0),
            width: dot, height: dot, borderRadius: dot / 2, backgroundColor: colors.online,
            borderWidth: 2.5, borderColor: bg,
          }}
        />
      ) : null}
    </View>
  );
}
