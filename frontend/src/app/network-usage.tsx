import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { ArrowDown, ArrowUp, Image as ImageIcon, MessageCircle, Phone, Plane, CircleDashed, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Card, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { canDetectNetwork, USAGE_CATEGORIES, usageTotal, type UsageCategory, type UsageCell } from '@/lib/dataSettings';
import { fmtDate, t } from '@/i18n';
import { netUsage, useNetUsage } from '@/lib/netUsage';
import { formatBytes } from '@/lib/storage/paths';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const ICON: Record<UsageCategory, LucideIcon> = { calls: Phone, media: ImageIcon, messages: MessageCircle, status: CircleDashed };

function UsageRow({ icon: Icon, title, cell, note }: { icon: LucideIcon; title: string; cell: UsageCell; note?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 14 }}>
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.iconTile, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={18} color={colors.text} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText variant="bodyStrong">{title}</AppText>
        {note ? <AppText variant="caption" color={colors.textSecondary}>{note}</AppText> : null}
      </View>
      <View style={{ alignItems: 'flex-end', gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <ArrowUp size={12} color={colors.textSecondary} />
          <AppText variant="caption" color={colors.textSecondary}>{formatBytes(cell.sent)}</AppText>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <ArrowDown size={12} color={colors.textSecondary} />
          <AppText variant="caption" color={colors.textSecondary}>{formatBytes(cell.received)}</AppText>
        </View>
      </View>
    </View>
  );
}

/** Settings › Storage and data › Network usage — what PingUp sent and received since the last reset. */
export default function NetworkUsage() {
  const { toast } = useApp();
  const u = useNetUsage();
  const [confirm, setConfirm] = useState(false);
  const total = usageTotal(u);
  const since = fmtDate(u.since, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  return (
    <Screen>
      <Header title={t('storage.networkUsage')} />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
          <AppText style={{ fontFamily: fonts.headingBold, fontSize: 30 }}>{formatBytes(total.sent + total.received)}</AppText>
          <AppText color={colors.textSecondary}>{t('storage.sentReceived', { sent: formatBytes(total.sent), received: formatBytes(total.received) })}</AppText>
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 4 }}>{t('storage.since', { date: since })}</AppText>
        </View>

        <SectionLabel>{t('storage.usage')}</SectionLabel>
        <Card>
          {USAGE_CATEGORIES.map((c) => (
            <UsageRow key={c.key} icon={ICON[c.key]} title={c.label} cell={u.byCategory[c.key]} note={c.key === 'calls' || c.key === 'messages' ? t(c.key === 'calls' ? 'storage.callUpdates' : 'storage.msgEvents', { count: u.byCategory[c.key].count }) : undefined} />
          ))}
          <UsageRow icon={Plane} title={t('storage.roaming')} cell={u.byNetwork.roaming} note={t('storage.roamingNote')} />
        </Card>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
          {canDetectNetwork()
            ? t('storage.countedNote')
            : t('storage.countedNoteOld')}
        </AppText>

        <View style={{ marginHorizontal: 20, marginTop: 24 }}>
          <Button title={t('storage.resetStats')} variant="secondary" onPress={() => setConfirm(true)} />
        </View>
        <BottomInset />
      </ScrollView>
      <ConfirmDialog
        visible={confirm}
        title={t('storage.resetTitle')}
        message={t('storage.resetMsg')}
        confirmLabel={t('storage.reset')}
        onCancel={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); void netUsage.reset().then(() => toast(t('storage.resetDone'))); }}
      />
    </Screen>
  );
}
