import React from 'react';
import { View, type ViewStyle } from 'react-native';
import { colors } from '@/theme';
import { AppText } from './AppText';

/** Unread count pill. `muted` = grey (muted chats). */
export function Badge({ count, muted, inverted, style }: { count: number | string; muted?: boolean; inverted?: boolean; style?: ViewStyle }) {
  const bg = inverted ? colors.badgeInverted : muted ? colors.badgeMuted : colors.accent;
  const fg = inverted ? colors.badgeInvertedText : muted ? colors.badgeMutedText : colors.white;
  return (
    <View style={[{ minWidth: 20, minHeight: 20, paddingHorizontal: 6, borderRadius: 10, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }, style]}>
      <AppText variant="micro" color={fg}>{count}</AppText>
    </View>
  );
}
