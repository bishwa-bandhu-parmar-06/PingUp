import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { Flag } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';
import { complianceApi, REASON_KEYS, REPORT_STATUS_KEYS, type MyReport } from '@/lib/legal';
import { api, errorText } from '@/services/api';
import { colors, fonts } from '@/theme';
import { fmtDate, t } from '@/i18n';

const legal = complianceApi(api);
// (a reason or status from a newer server shows as it is)
const reasonLabel = (r: MyReport['reason']) => (REASON_KEYS[r] ? t(REASON_KEYS[r][0]) : r);
const statusLabel = (s: MyReport['status']) => (REPORT_STATUS_KEYS[s] ? t(REPORT_STATUS_KEYS[s]) : s);
const targetLabel = (k: string) => (k === 'user' ? t('notify.targetUser') : k === 'message' ? t('common.message') : k === 'group' ? t('common.group') : k);
const statusColor = (s: MyReport['status']) => (s === 'actioned' ? colors.success : s === 'dismissed' ? colors.textSecondary : colors.accentText);

/** Help › My reports — grievance tracking: every report's reference number and status. */
export default function MyReports() {
  const [items, setItems] = useState<MyReport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await legal.myReports());
      setError(null);
    } catch (e) {
      setItems((cur) => cur ?? []);
      setError(errorText(e, t('notify.reportsLoadFailed')));
    }
  }, []);
  useEffect(() => {
    let alive = true;
    legal.myReports().then(
      (r) => { if (alive) setItems(r); },
      (e: unknown) => { if (alive) { setItems([]); setError(errorText(e, t('notify.reportsLoadFailed'))); } },
    );
    return () => { alive = false; };
  }, []);

  return (
    <Screen>
      <Header title={t('notify.myReports')} />
      <FlatList
        data={items ?? []}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={colors.accentText} />}
        ListEmptyComponent={items ? <EmptyState icon={Flag} title={error ?? t('notify.noReports')} sub={t('notify.noReportsSub')} /> : undefined}
        renderItem={({ item }) => (
          <View style={{ padding: 14, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, gap: 4 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <AppText style={{ fontFamily: fonts.semibold }} selectable>{item.reference}</AppText>
              <AppText variant="label" color={statusColor(item.status)}>{statusLabel(item.status)}</AppText>
            </View>
            <AppText variant="caption" color={colors.textSecondary}>
              {reasonLabel(item.reason)} · {targetLabel(item.targetType)} · {fmtDate(new Date(item.createdAt), { day: 'numeric', month: 'short', year: 'numeric' })}
            </AppText>
            {item.resolutionNote ? <AppText variant="caption" style={{ marginTop: 4 }}>{item.resolutionNote}</AppText> : null}
          </View>
        )}
        ListFooterComponent={items?.length ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', marginTop: 10 }}>
            {t('notify.quoteReference')}
          </AppText>
        ) : undefined}
      />
    </Screen>
  );
}
