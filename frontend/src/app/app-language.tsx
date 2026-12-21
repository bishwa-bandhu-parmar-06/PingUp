import React from 'react';
import { ScrollView } from 'react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { colors } from '@/theme';

/** Settings › App language. PingUp is in English for now; more languages come later. */
export default function AppLanguage() {
  return (
    <Screen>
      <Header title="App language" />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <RadioRow label="English" sub="Device language" selected onPress={() => undefined} />
        </Card>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 14, lineHeight: 18 }}>
          More languages are coming soon.
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
