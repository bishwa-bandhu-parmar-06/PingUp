import React from 'react';
import { ScrollView, View } from 'react-native';
import { AppText } from '@/components/AppText';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** "Learn more" from Create event: what scheduling shares, and with whom. */
export default function EventPrivacy() {
  const paras = [t('events.p1'), t('events.p2'), t('events.p3'), t('events.p4'), t('events.p5', { max: 4 })];
  return (
    <Screen>
      <Header title={t('events.helpArticle')} />
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 16 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 24 }}>{t('events.privacyTitle')}</AppText>
        <View style={{ padding: 14, borderRadius: 12, backgroundColor: colors.raised }}>
          <AppText color={colors.textSecondary}>{t('events.privacyNote')}</AppText>
        </View>
        {paras.map((p) => <AppText key={p} color={colors.textSecondary} style={{ fontSize: 16, lineHeight: 24 }}>{p}</AppText>)}
      </ScrollView>
    </Screen>
  );
}
