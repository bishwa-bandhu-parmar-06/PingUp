import React from 'react';
import { ScrollView, View } from 'react-native';
import { BellRing, ChevronRight, Disc, Gauge, ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow, Row, SectionLabel, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

/** Settings → Calls: low data mode and call recording mode (saved on this phone). */
export default function CallSettings() {
  const { state, setCallPrefs } = useApp();
  const p = state.callPrefs;
  return (
    <Screen>
      <Header title={t('common.calls')} />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <SectionLabel>{t('notify.network')}</SectionLabel>
        <Card>
          <Row
            icon={Gauge}
            title={t('notify.lowData')}
            subtitle={t('notify.lowDataSub')}
            wrap
            right={<Toggle value={p.lowData} onChange={(v) => setCallPrefs({ lowData: v })} label={t('notify.lowData')} />}
            onPress={() => setCallPrefs({ lowData: !p.lowData })}
          />
        </Card>

        <SectionLabel>{t('notify.callRecording')}</SectionLabel>
        <Card>
          <RadioRow label={t('notify.recManual')} sub={t('notify.recManualSub')} selected={p.recordingMode === 'manual'} onPress={() => setCallPrefs({ recordingMode: 'manual' })} icon={<Disc size={20} color={colors.textSecondary} />} />
          <RadioRow label={t('notify.recAuto')} sub={t('notify.recAutoSub')} selected={p.recordingMode === 'auto'} onPress={() => setCallPrefs({ recordingMode: 'auto' })} icon={<BellRing size={20} color={colors.textSecondary} />} />
        </Card>
        <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 20, marginTop: 12 }}>
          <ShieldCheck size={18} color={colors.accentText} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            {t('notify.recNote')}
          </AppText>
        </View>
        <Card style={{ marginTop: 16 }}>
          <Row icon={Disc} title={t('notify.callRecordings')} subtitle={t('notify.callRecordingsSub')} onPress={() => nav.push('/recordings')} right={<ChevronRight size={18} color={colors.textSecondary} />} />
        </Card>
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
