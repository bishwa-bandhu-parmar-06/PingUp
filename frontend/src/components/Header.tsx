import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { colors } from '@/theme';
import { AppText } from './AppText';
import { IconButton } from './IconButton';
import { NetworkStatus } from './NetworkStatus';

export interface HeaderProps {
  title?: string;
  subtitle?: React.ReactNode;
  back?: boolean | (() => void);
  right?: React.ReactNode;
  flat?: boolean;
  large?: boolean;
}

/** App bar. `large` = tab-root style (Montserrat 24, no back button). */
export function Header({ title, subtitle, back = true, right, flat, large }: HeaderProps) {
  const onBack = typeof back === 'function' ? back : () => (router.canGoBack() ? router.back() : router.replace('/chats'));
  return (
    <View
      style={{
        minHeight: large ? 58 : 62, flexDirection: 'row', alignItems: 'center',
        paddingLeft: large ? 20 : 6, paddingRight: 8, gap: 4,
        backgroundColor: flat || large ? 'transparent' : colors.surface,
        borderBottomWidth: flat || large ? 0 : 1, borderBottomColor: colors.border,
      }}
    >
      {back && !large ? <IconButton icon={ArrowLeft} label="Back" onPress={onBack} /> : null}
      <View style={{ flex: 1, minWidth: 0, paddingHorizontal: large ? 0 : 4 }}>
        {title ? (
          <AppText variant={large ? 'h2' : 'title'} numberOfLines={1} style={large ? { fontSize: 24, lineHeight: 30 } : undefined}>
            {title}
          </AppText>
        ) : null}
        {subtitle ? (typeof subtitle === 'string' ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{subtitle}</AppText> : subtitle) : large ? <NetworkStatus /> : null}
      </View>
      {right}
    </View>
  );
}
