import React from 'react';
import { View, type ViewStyle } from 'react-native';
import { colors } from '@/theme';
import { AppText } from './AppText';

/** Unread count pill. `muted` = grey (muted chats). */
export function Badge({ count, muted, inverted, style }: { count: number | string; muted?: boolean; inverted?: boolean; style?: ViewStyle }) {
  const bg = inverted ? colors.text : muted ? colors.borderStrong : colors.accent;
  const fg = inverted ? colors.accent : muted ? '#D4D4DA' : colors.white;
  return (
    <View style={[{ minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }, style]}>
      <AppText variant="micro" color={fg}>{count}</AppText>
    </View>
  );
}

/** Small "Admin" tag used in member lists. */
export function AdminTag() {
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(139,30,63,0.25)', borderWidth: 1, borderColor: 'rgba(224,87,127,0.3)' }}>
      <AppText variant="micro" color={colors.accentText}>Admin</AppText>
    </View>
  );
}
