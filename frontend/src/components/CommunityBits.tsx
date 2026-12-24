import React, { useEffect } from 'react';
import { Pressable, View } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { registerPeople } from '@/data/people';
import { offlineMessage } from '@/lib/connectivity';
import { ApiError, errorText } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { AppText } from '@/components/AppText';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** Runs a community call: needs the server, toasts the server's reason (or offline) and resolves null on failure. */
export function useCommunityRun() {
  const { state, toast } = useApp();
  return async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | null> => {
    if (!state.live) {
      toast(t('communities.needsServer'));
      return null;
    }
    try {
      const r = await fn();
      if (ok) toast(ok);
      return r;
    } catch (e) {
      toast(e instanceof ApiError && e.isNetwork ? offlineMessage() : errorText(e, t('store.somethingWrong')));
      return null;
    }
  };
}

/** A community's photo (or its emoji), drawn by the shared Avatar under the community id. */
export function CommunityAvatar({ id, name, avatarUrl, size = 52 }: { id: string; name: string; avatarUrl: string | null; size?: number }) {
  useEffect(() => { registerPeople([{ id, name, username: '', about: '', emoji: '🏘️', avatarUrl }]); }, [id, name, avatarUrl]);
  return <Avatar id={id} size={size} />;
}

/** A small pill button (Join / Request / Requested). */
export function PillButton({ label, onPress, muted, disabled }: { label: string; onPress?: () => void; muted?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole="button"
      hitSlop={6}
      style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 16, backgroundColor: muted ? colors.raised : pressed ? colors.accentHover : colors.accent, opacity: disabled ? 0.6 : 1 })}
    >
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={muted ? colors.textSecondary : colors.white}>{label}</AppText>
    </Pressable>
  );
}

/** List row: avatar, title, subtitle and something on the right. */
export function CommunityRowView({ leading, title, subtitle, right, onPress, onLongPress }: {
  leading: React.ReactNode; title: string; subtitle?: string; right?: React.ReactNode; onPress?: () => void; onLongPress?: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={!onPress && !onLongPress}
      accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: pressed ? colors.pressed : 'transparent' })}
    >
      {leading}
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontSize: 16 }} numberOfLines={1}>{title}</AppText>
        {subtitle ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} style={{ marginTop: 2 }}>{subtitle}</AppText> : null}
      </View>
      {right}
    </Pressable>
  );
}
