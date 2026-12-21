import React from 'react';
import { Image, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { CalendarDays } from 'lucide-react-native';
import { coverPreset } from '@/lib/callLinks';
import { colors } from '@/theme';
import { AppText } from './AppText';

/** A cover: a photo, a built-in drawing, or nothing. */
export function EventCover({ cover, size, radius = 12 }: { cover: string | null | undefined; size: number; radius?: number }) {
  const preset = coverPreset(cover);
  if (preset) {
    return (
      <LinearGradient colors={[...preset.colors]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: size, height: size, borderRadius: radius, alignItems: 'center', justifyContent: 'center' }}>
        <AppText style={{ fontSize: size * 0.45 }}>{preset.emoji}</AppText>
      </LinearGradient>
    );
  }
  if (cover) return <Image source={{ uri: cover }} style={{ width: size, height: size, borderRadius: radius }} resizeMode="cover" />;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
      <CalendarDays size={size * 0.42} color={colors.textSecondary} />
    </View>
  );
}
