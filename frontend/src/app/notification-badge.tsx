import React from 'react';
import { ScrollView } from 'react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nativeNotify } from '@/lib/nativeNotify';
import { notifySettings, useNotifySettings, type BadgeMode } from '@/lib/notifySettings';
import { colors } from '@/theme';
import { t, type TKey } from '@/i18n';

const OPTIONS: { key: BadgeMode; label: TKey; sub: TKey }[] = [
  { key: 'viewed', label: 'notify.badgeViewed', sub: 'notify.badgeViewedSub' },
  { key: 'open', label: 'notify.badgeOpen', sub: 'notify.badgeOpenSub' },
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
      <Header title={t('notify.badge')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          {OPTIONS.map((o) => <RadioRow key={o.key} label={t(o.label)} sub={t(o.sub)} selected={badge === o.key} onPress={() => pick(o.key)} />)}
        </Card>
        <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 24, paddingTop: 14, lineHeight: 18 }}>
          {t('notify.badgeNote')}
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
