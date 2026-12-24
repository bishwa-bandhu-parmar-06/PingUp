import React from 'react';
import { Pressable, View } from 'react-native';
import { Lock, MessagesSquare } from 'lucide-react-native';
import { t } from '@/i18n';
import { nav } from '@/lib/nav';
import { colors, fonts, radii } from '@/theme';
import { AppText } from './AppText';

/** Right pane with no chat open (wide windows). */
export function EmptyChatPane() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32, backgroundColor: colors.bg }}>
      <View style={{ width: 84, height: 84, borderRadius: 42, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
        <MessagesSquare size={36} color={colors.accentText} />
      </View>
      <AppText variant="title" style={{ textAlign: 'center' }}>{t('features.splitEmptyTitle')}</AppText>
      <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', maxWidth: 360 }}>{t('features.splitEmptySub')}</AppText>
    </View>
  );
}

/** A locked chat in the right pane: nothing of it shows until the chat lock check passes. */
export function LockedPane({ id }: { id: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32, backgroundColor: colors.bg }}>
      <Lock size={36} color={colors.accentText} />
      <AppText variant="bodyStrong" style={{ textAlign: 'center' }}>{t('features.splitLocked')}</AppText>
      <Pressable
        onPress={() => nav.push({ pathname: '/chat-unlock', params: { then: id } })}
        accessibilityRole="button"
        style={({ pressed }) => ({ paddingHorizontal: 22, paddingVertical: 11, borderRadius: radii.pill, backgroundColor: pressed ? colors.raised : colors.accent })}
      >
        <AppText style={{ fontFamily: fonts.semibold }} color={colors.white}>{t('features.splitUnlock')}</AppText>
      </Pressable>
    </View>
  );
}
