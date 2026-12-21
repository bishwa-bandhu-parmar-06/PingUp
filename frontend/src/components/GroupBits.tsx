import React from 'react';
import { Pressable, View } from 'react-native';
import { AppText } from '@/components/AppText';
import { colors } from '@/theme';

/** Round radio row (WhatsApp "Everyone / Only admins", timers) */
export function Radio({ label, on, onPress, disabled }: { label: string; on: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="radio" accessibilityState={{ checked: on, disabled }}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 24, paddingVertical: 14, opacity: disabled ? 0.5 : 1, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? colors.accentText : colors.textSecondary, alignItems: 'center', justifyContent: 'center' }}>
        {on ? <View style={{ width: 11, height: 11, borderRadius: 6, backgroundColor: colors.accentText }} /> : null}
      </View>
      <AppText style={{ fontSize: 16 }}>{label}</AppText>
    </Pressable>
  );
}
