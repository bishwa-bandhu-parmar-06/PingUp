import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ArrowDownUp, ChevronRight, DatabaseBackup, Download, HardDrive, ImageUp, Phone, Wifi, Plane, Signal } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, Checkbox, Row, SectionLabel, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, OptionSheet } from '@/components/Sheets';
import {
  autoDownloadLabel, canDetectRoaming, dataSettings, MEDIA_KINDS, NETWORKS, UPLOAD_QUALITIES, usageTotal, useDataSettings,
  type MediaKind, type NetworkKind,
} from '@/lib/dataSettings';
import { t } from '@/i18n';
import { nav } from '@/lib/nav';
import { useNetUsage } from '@/lib/netUsage';
import { getMediaStore } from '@/lib/storage/expo';
import { formatBytes } from '@/lib/storage/paths';
import { colors } from '@/theme';

const chevron = <ChevronRight size={16} color={colors.textSecondary} />;
const NET_ICON = { mobile: Signal, wifi: Wifi, roaming: Plane } as const;

/** Settings › Storage and data. */
export default function StorageAndData() {
  const s = useDataSettings();
  const usage = useNetUsage();
  const store = getMediaStore();
  const [used, setUsed] = useState<number | null>(null);
  const [sheet, setSheet] = useState<'upload' | NetworkKind | null>(null);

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
      <Header title={t('storage.sdTitle')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <Row icon={HardDrive} title={t('storage.freeUp')} subtitle={used == null ? (store ? t('storage.calculating') : t('storage.androidOnly')) : t('storage.used', { size: formatBytes(used) })} right={chevron} onPress={() => nav.push('/free-up-storage')} />
          <Row icon={DatabaseBackup} title={t('storage.chatBackup')} subtitle={t('storage.chatBackupSub')} right={chevron} onPress={() => nav.push('/chat-backup')} />
          <Row icon={ArrowDownUp} title={t('storage.networkUsage')} subtitle={t('storage.sentReceived', { sent: formatBytes(net.sent), received: formatBytes(net.received) })} right={chevron} onPress={() => nav.push('/network-usage')} />
          <Row icon={Phone} title={t('storage.lessData')} subtitle={t('storage.lessDataSub')}
            right={<Toggle value={s.lessDataCalls} onChange={(v) => dataSettings.set({ lessDataCalls: v })} label={t('storage.lessData')} />} />
        </Card>

        <SectionLabel>{t('storage.mediaQuality')}</SectionLabel>
        <Card>
          <Row icon={ImageUp} title={t('storage.uploadQuality')} subtitle={UPLOAD_QUALITIES.find((q) => q.value === s.uploadQuality)?.label} right={chevron} onPress={() => setSheet('upload')} />
        </Card>

        <SectionLabel icon={<Download size={14} color={colors.textSecondary} />}>{t('storage.autoDownload')}</SectionLabel>
        <Card>
          {NETWORKS.map((n) => (
            <Row key={n.key} icon={NET_ICON[n.key]} title={n.label} subtitle={autoDownloadLabel(s.autoDownload[n.key])} right={chevron} onPress={() => setSheet(n.key)} />
          ))}
        </Card>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
          {canDetectRoaming() ? t('storage.autoNoteRoaming') : t('storage.autoNoteNoRoaming')}
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>

      <OptionSheet
        visible={sheet === 'upload'}
        title={t('storage.uploadQuality')}
        options={UPLOAD_QUALITIES}
        value={s.uploadQuality}
        onSelect={(v) => dataSettings.set({ uploadQuality: v })}
        onClose={() => setSheet(null)}
      />
      <BottomSheet visible={!!pickNet} onClose={() => setSheet(null)} title={NETWORKS.find((n) => n.key === pickNet)?.label ?? ''}>
        {pickNet ? (
          <>
            {MEDIA_KINDS.map((k) => {
              const on = s.autoDownload[pickNet].includes(k.key);
              return (
                <Row key={k.key} title={k.label} onPress={() => toggleKind(pickNet, k.key)} right={<Checkbox label={k.label} value={on} onChange={() => toggleKind(pickNet, k.key)} />} />
              );
            })}
            <Row title={t('storage.none')} subtitle={t('storage.noneSub')} onPress={() => dataSettings.set({ autoDownload: { ...s.autoDownload, [pickNet]: [] } })}
              right={<Checkbox label={t('storage.none')} round value={!s.autoDownload[pickNet].length} onChange={() => dataSettings.set({ autoDownload: { ...s.autoDownload, [pickNet]: [] } })} />} />
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}
