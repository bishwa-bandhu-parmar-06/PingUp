import React from 'react';
import { ScrollView } from 'react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nativeNotify } from '@/lib/nativeNotify';
import { notifySettings, useNotifySettings, type BadgeMode } from '@/lib/notifySettings';
import { colors } from '@/theme';

const OPTIONS: { key: BadgeMode; label: string; sub: string }[] = [
  { key: 'viewed', label: 'Clears when you’ve viewed all messages and calls', sub: 'The badge stays until you open each chat and your missed calls' },
  { key: 'open', label: 'Clears when you open PingUp', sub: 'Opening the app clears the badge and its notifications' },
];

/** Settings › Notifications › App icon badge: when the number / dot on PingUp's icon goes away. */
export default function NotificationBadgeScreen() {
  const { badge } = useNotifySettings();
  const pick = (b: BadgeMode) => {
    notifySettings.set({ badge: b });
    if (b === 'open') nativeNotify.cancelAll();
  };
  return (
    <Screen>
      <Header title="App icon badge" />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          {OPTIONS.map((o) => <RadioRow key={o.key} label={o.label} sub={o.sub} selected={badge === o.key} onPress={() => pick(o.key)} />)}
        </Card>
        <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 24, paddingTop: 14, lineHeight: 18 }}>
          The badge counts PingUp’s notifications. Some phones show a dot instead of a number; you can turn badges off in your phone’s settings.
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
