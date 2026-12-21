import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ArrowDownUp, ChevronRight, DatabaseBackup, Download, Gauge, HardDrive, ImageUp, Network, Phone, Wifi, Plane, Signal } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, Checkbox, Row, SectionLabel, Toggle, ValueText } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, OptionSheet } from '@/components/Sheets';
import {
  autoDownloadLabel, dataSettings, DOWNLOAD_QUALITIES, MEDIA_KINDS, NETWORKS, UPLOAD_QUALITIES, usageTotal, useDataSettings,
  type MediaKind, type NetworkKind,
} from '@/lib/dataSettings';
import { nav } from '@/lib/nav';
import { useNetUsage } from '@/lib/netUsage';
import { getMediaStore } from '@/lib/storage/expo';
import { formatBytes } from '@/lib/storage/paths';
import { colors } from '@/theme';

const chevron = <ChevronRight size={16} color={colors.textSecondary} />;
const value = (v: string) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><ValueText>{v}</ValueText>{chevron}</View>
);
const NET_ICON = { mobile: Signal, wifi: Wifi, roaming: Plane } as const;

/** Settings › Storage and data. */
export default function StorageAndData() {
  const s = useDataSettings();
  const usage = useNetUsage();
  const store = getMediaStore();
  const [used, setUsed] = useState<number | null>(null);
  const [sheet, setSheet] = useState<'upload' | 'download' | NetworkKind | null>(null);

  const refresh = useCallback(() => {
    void store?.usage().then((u) => setUsed(u.total)).catch(() => undefined);
  }, [store]);
  useFocusEffect(refresh);
  useEffect(() => store?.subscribe(refresh), [store, refresh]);

  const net = usageTotal(usage);
  const pickNet = sheet === 'mobile' || sheet === 'wifi' || sheet === 'roaming' ? sheet : null;
  const toggleKind = (n: NetworkKind, k: MediaKind) => {
    const list = s.autoDownload[n];
    dataSettings.set({ autoDownload: { ...s.autoDownload, [n]: list.includes(k) ? list.filter((x) => x !== k) : [...list, k] } });
  };

  return (
    <Screen>
      <Header title="Storage and data" />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row icon={HardDrive} title="Free up storage" subtitle={used == null ? (store ? 'Calculating…' : 'Available in the Android app') : `${formatBytes(used)} used`} right={chevron} onPress={() => nav.push('/free-up-storage')} />
          <Row icon={DatabaseBackup} title="Chat backup" subtitle="Encrypted backup of your chats" right={chevron} onPress={() => nav.push('/chat-backup')} />
          <Row icon={ArrowDownUp} title="Network usage" subtitle={`${formatBytes(net.sent)} sent · ${formatBytes(net.received)} received`} right={chevron} onPress={() => nav.push('/network-usage')} />
          <Row icon={Phone} title="Use less data for calls" subtitle="Lower call quality to save mobile data"
            right={<Toggle value={s.lessDataCalls} onChange={(v) => dataSettings.set({ lessDataCalls: v })} label="Use less data for calls" />} />
          <Row icon={Network} title="Proxy" right={value('Off')} onPress={() => nav.push('/proxy')} />
        </Card>

        <SectionLabel>Media quality</SectionLabel>
        <Card>
          <Row icon={ImageUp} title="Media upload quality" subtitle={UPLOAD_QUALITIES.find((q) => q.value === s.uploadQuality)?.label} right={chevron} onPress={() => setSheet('upload')} />
          <Row icon={Gauge} title="Auto-download quality" subtitle={DOWNLOAD_QUALITIES.find((q) => q.value === s.downloadQuality)?.label} right={chevron} onPress={() => setSheet('download')} />
        </Card>

        <SectionLabel icon={<Download size={14} color={colors.textSecondary} />}>Media auto-download</SectionLabel>
        <Card>
          {NETWORKS.map((n) => (
            <Row key={n.key} icon={NET_ICON[n.key]} title={n.label} subtitle={autoDownloadLabel(s.autoDownload[n.key])} right={chevron} onPress={() => setSheet(n.key)} />
          ))}
        </Card>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
          Media that isn’t downloaded automatically shows a download button in the chat — tap it to get the file.
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>

      <OptionSheet
        visible={sheet === 'upload'}
        title="Media upload quality"
        options={UPLOAD_QUALITIES}
        value={s.uploadQuality}
        onSelect={(v) => dataSettings.set({ uploadQuality: v })}
        onClose={() => setSheet(null)}
      />
      <OptionSheet
        visible={sheet === 'download'}
        title="Auto-download quality"
        options={DOWNLOAD_QUALITIES}
        value={s.downloadQuality}
        onSelect={(v) => dataSettings.set({ downloadQuality: v })}
        onClose={() => setSheet(null)}
      />
      <BottomSheet visible={!!pickNet} onClose={() => setSheet(null)} title={NETWORKS.find((n) => n.key === pickNet)?.label ?? ''}>
        {pickNet ? (
          <>
            {MEDIA_KINDS.map((k) => {
              const on = s.autoDownload[pickNet].includes(k.key);
              return (
                <Row key={k.key} title={k.label} onPress={() => toggleKind(pickNet, k.key)} right={<Checkbox value={on} onChange={() => toggleKind(pickNet, k.key)} />} />
              );
            })}
            <Row title="None" subtitle="Don’t download media automatically" onPress={() => dataSettings.set({ autoDownload: { ...s.autoDownload, [pickNet]: [] } })}
              right={<Checkbox round value={!s.autoDownload[pickNet].length} onChange={() => dataSettings.set({ autoDownload: { ...s.autoDownload, [pickNet]: [] } })} />} />
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}
