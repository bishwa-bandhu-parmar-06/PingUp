import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { ArrowDown, ArrowUp, Image as ImageIcon, MessageCircle, Phone, Plane, CircleDashed, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Card, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { canDetectNetwork, USAGE_CATEGORIES, usageTotal, type UsageCategory, type UsageCell } from '@/lib/dataSettings';
import { netUsage, useNetUsage } from '@/lib/netUsage';
import { formatBytes } from '@/lib/storage/paths';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const ICON: Record<UsageCategory, LucideIcon> = { calls: Phone, media: ImageIcon, messages: MessageCircle, status: CircleDashed };

function UsageRow({ icon: Icon, title, cell, note }: { icon: LucideIcon; title: string; cell: UsageCell; note?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 14 }}>
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.06)', alignItems: 'center', justifyContent: 'center' }}>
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
  const since = new Date(u.since).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  return (
    <Screen>
      <Header title="Network usage" />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
          <AppText style={{ fontFamily: fonts.headingBold, fontSize: 30 }}>{formatBytes(total.sent + total.received)}</AppText>
          <AppText color={colors.textSecondary}>{`${formatBytes(total.sent)} sent · ${formatBytes(total.received)} received`}</AppText>
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 4 }}>{`Since ${since}`}</AppText>
        </View>

        <SectionLabel>Usage</SectionLabel>
        <Card>
          {USAGE_CATEGORIES.map((c) => (
            <UsageRow key={c.key} icon={ICON[c.key]} title={c.label} cell={u.byCategory[c.key]} note={c.key === 'calls' || c.key === 'messages' ? `${u.byCategory[c.key].count} ${c.key === 'calls' ? 'updates' : 'events'}` : undefined} />
          ))}
          <UsageRow icon={Plane} title="Roaming" cell={u.byNetwork.roaming} note="Data used while roaming" />
        </Card>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12, lineHeight: 18 }}>
          {canDetectNetwork()
            ? 'Counted on this phone. Messages and calls are estimates; your carrier’s numbers may differ slightly.'
            : 'Counted on this phone. Update the app to tell Wi-Fi from mobile data. Your carrier’s numbers may differ slightly.'}
        </AppText>

        <View style={{ marginHorizontal: 20, marginTop: 24 }}>
          <Button title="Reset statistics" variant="secondary" onPress={() => setConfirm(true)} />
        </View>
        <BottomInset />
      </ScrollView>
      <ConfirmDialog
        visible={confirm}
        title="Reset network usage?"
        message="All counts go back to zero and start again from now."
        confirmLabel="Reset"
        onCancel={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); void netUsage.reset().then(() => toast('Network usage reset')); }}
      />
    </Screen>
  );
}
