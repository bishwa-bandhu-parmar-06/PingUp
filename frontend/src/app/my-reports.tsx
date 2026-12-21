import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { Flag } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';
import { complianceApi, REPORT_REASONS, REPORT_STATUS_LABEL, type MyReport } from '@/lib/legal';
import { api, ApiError } from '@/services/api';
import { colors, fonts } from '@/theme';

const legal = complianceApi(api);
const reasonLabel = (r: string) => REPORT_REASONS.find((x) => x.value === r)?.label ?? r;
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
      setError(e instanceof ApiError ? e.message : 'Couldn’t load your reports');
    }
  }, []);
  useEffect(() => {
    let alive = true;
    legal.myReports().then(
      (r) => { if (alive) setItems(r); },
      (e: unknown) => { if (alive) { setItems([]); setError(e instanceof ApiError ? e.message : 'Couldn’t load your reports'); } },
    );
    return () => { alive = false; };
  }, []);

  return (
    <Screen>
      <Header title="My reports" />
      <FlatList
        data={items ?? []}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={colors.accentText} />}
        ListEmptyComponent={items ? <EmptyState icon={Flag} title={error ?? 'No reports yet'} sub="Report a person, message or group from its chat menu." /> : undefined}
        renderItem={({ item }) => (
          <View style={{ padding: 14, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, gap: 4 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <AppText style={{ fontFamily: fonts.semibold }} selectable>{item.reference}</AppText>
              <AppText variant="label" color={statusColor(item.status)}>{REPORT_STATUS_LABEL[item.status]}</AppText>
            </View>
            <AppText variant="caption" color={colors.textSecondary}>
              {reasonLabel(item.reason)} · {item.targetType} · {new Date(item.createdAt).toLocaleDateString()}
            </AppText>
            {item.resolutionNote ? <AppText variant="caption" style={{ marginTop: 4 }}>{item.resolutionNote}</AppText> : null}
          </View>
        )}
        ListFooterComponent={items?.length ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', marginTop: 10 }}>
            Quote the reference when you contact the Grievance Officer.
          </AppText>
        ) : undefined}
      />
    </Screen>
  );
}
