import React from 'react';
import { ScrollView } from 'react-native';
import { Card, RadioRow, SectionLabel } from '@/components/Controls';
import { FooterNotice } from '@/components/FooterNotice';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { appLanguage, useAppLanguage } from '@/lib/appLanguage';
import { LOCALES, LOCALE_INFO } from '@/i18n/locales';
import { t } from '@/i18n';
import { Info } from 'lucide-react-native';

/** Settings › App language: System default (the phone's language when PingUp has it) or one of PingUp's languages. */
export default function AppLanguageScreen() {
  const pref = useAppLanguage();
  const systemNow = LOCALE_INFO[appLanguage.current()].native;
  return (
    <Screen>
      <Header title={t('language.title')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <RadioRow label={t('common.systemDefault')} sub={pref === 'system' ? systemNow : t('language.systemSub')} selected={pref === 'system'} onPress={() => appLanguage.set('system')} />
        </Card>
        <SectionLabel>{t('language.languages')}</SectionLabel>
        <Card>
          {LOCALES.map((l) => (
            <RadioRow key={l} label={LOCALE_INFO[l].native} sub={LOCALE_INFO[l].english} selected={pref === l} onPress={() => appLanguage.set(l)} />
          ))}
        </Card>
        <FooterNotice icon={Info} text={t('language.footer')} style={{ paddingTop: 20, paddingHorizontal: 24 }} />
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
