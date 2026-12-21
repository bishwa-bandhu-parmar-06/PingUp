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

/** Settings → Calls: low data mode and call recording mode (saved on this phone). */
export default function CallSettings() {
  const { state, setCallPrefs } = useApp();
  const p = state.callPrefs;
  return (
    <Screen>
      <Header title="Calls" />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <SectionLabel>Network</SectionLabel>
        <Card>
          <Row
            icon={Gauge}
            title="Low data mode"
            subtitle="Audio-first calls: video starts paused and stays at low resolution. Best on 2G/3G or patchy 4G."
            wrap
            right={<Toggle value={p.lowData} onChange={(v) => setCallPrefs({ lowData: v })} label="Low data mode" />}
            onPress={() => setCallPrefs({ lowData: !p.lowData })}
          />
        </Card>

        <SectionLabel>Call recording</SectionLabel>
        <Card>
          <RadioRow label="Manual (ask during call)" sub="A Record button on the call screen. Default." selected={p.recordingMode === 'manual'} onPress={() => setCallPrefs({ recordingMode: 'manual' })} icon={<Disc size={20} color={colors.textSecondary} />} />
          <RadioRow label="Auto-record calls (with consent notice)" sub="Starts when a call connects. The other person is told immediately and can stop it." selected={p.recordingMode === 'auto'} onPress={() => setCallPrefs({ recordingMode: 'auto' })} icon={<BellRing size={20} color={colors.textSecondary} />} />
        </Card>
        <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 20, marginTop: 12 }}>
          <ShieldCheck size={18} color={colors.accentText} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            PingUp never records secretly. Whenever recording starts, both of you see a red “Recording” label and hear a chime, and the other person can decline — which stops and deletes the recording. Recordings are saved only on your phone, in PingUp’s private folder.
          </AppText>
        </View>
        <Card style={{ marginTop: 16 }}>
          <Row icon={Disc} title="Call recordings" subtitle="Play, rename, share or delete" onPress={() => nav.push('/recordings')} right={<ChevronRight size={18} color={colors.textSecondary} />} />
        </Card>
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
