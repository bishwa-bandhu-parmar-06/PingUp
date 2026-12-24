import React, { useCallback, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { Share2, ShieldCheck, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Card, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { log } from '@/lib/storage/expo';
import { formatBytes } from '@/lib/storage/paths';
import { useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { colors, fonts, readableOn } from '@/theme';
import { t } from '@/i18n';

type Summary = Awaited<ReturnType<typeof log.summary>>;

/** Settings → Help → Diagnostics & Error Logs. What's in the logs: errors, warnings, socket disconnects, API
 *  failure codes and call failure codes — never messages, passwords, codes, tokens, emails or phone numbers. */
export default function Diagnostics() {
  const { toast } = useApp();
  const [s, setS] = useState<Summary | null>(null);
  const [confirm, setConfirm] = useState(false);
  const refresh = useCallback(async () => setS(await log.summary().catch(() => null)), []);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  const share = async () => {
    const latest = s?.files[0];
    if (!latest) return toast(t('notify.noLogsYet'));
    try {
      if (!(await Sharing.isAvailableAsync())) return toast(t('notify.sharingUnavailable'));
      await withSystemUi(() => Sharing.shareAsync(log.uriOf(latest.name), { mimeType: 'text/plain', dialogTitle: t('notify.shareDiagnostics') }));
    } catch {
      toast(t('notify.shareLogFailed'));
    }
  };
  const clear = async () => {
    setConfirm(false);
    await log.clear();
    toast(t('notify.logsCleared'));
    await refresh();
  };

  return (
    <Screen>
      <Header title={t('notify.diagnostics')} />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <View style={{ flexDirection: 'row', gap: 12, margin: 20, padding: 14, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          <ShieldCheck size={20} color={colors.accentText} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            {t('notify.diagnosticsNote')}
          </AppText>
        </View>

        <View style={{ flexDirection: 'row', gap: 10, marginHorizontal: 20 }}>
          {[
            { id: 'e', label: t('notify.errors'), n: s?.errors ?? 0, c: colors.danger },
            { id: 'w', label: t('notify.warnings'), n: s?.warnings ?? 0, c: '#FBBF24' },
            { id: 'v', label: t('notify.events'), n: s?.events ?? 0, c: colors.textSecondary },
          ].map((x) => (
            <View key={x.id} style={{ flex: 1, paddingVertical: 14, paddingHorizontal: 10, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
              <AppText style={{ fontFamily: fonts.headingBold, fontSize: 24 }} color={x.c}>{String(x.n)}</AppText>
              <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} adjustsFontSizeToFit>{x.label}</AppText>
            </View>
          ))}
        </View>

        <View style={{ flexDirection: 'row', gap: 10, marginHorizontal: 20, marginTop: 16 }}>
          <Button title={t('notify.shareLog')} icon={Share2} onPress={() => void share()} style={{ flex: 1 }} />
          <Button title={t('notify.clearLogs')} icon={Trash2} variant="secondary" onPress={() => setConfirm(true)} style={{ flex: 1 }} disabled={!s?.files.length} />
        </View>

        <SectionLabel>{t('notify.logFiles', { count: s?.files.length ?? 0 })}</SectionLabel>
        <Card>
          {(s?.files ?? []).map((f) => (
            <View key={f.name} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12 }}>
              <AppText style={{ fontFamily: fonts.medium }}>{f.name}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{formatBytes(f.size)}</AppText>
            </View>
          ))}
          {!s?.files.length ? <AppText variant="caption" color={colors.textSecondary} style={{ padding: 16 }}>{t('notify.noLogs')}</AppText> : null}
        </Card>

        {s?.recent.length ? (
          <>
            <SectionLabel>{t('notify.mostRecent')}</SectionLabel>
            <View style={{ marginHorizontal: 16, padding: 12, borderRadius: 12, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border }}>
              {s.recent.map((l, i) => (
                <AppText key={i} selectable style={{ fontFamily: 'monospace', fontSize: 11, lineHeight: 16 }} color={l.includes(' ERROR ') ? colors.danger : l.includes(' WARN ') ? readableOn('#F59E0B', colors.bg) : colors.textSecondary}>{l}</AppText>
              ))}
            </View>
          </>
        ) : null}
        <BottomInset />
      </ScrollView>
      <ConfirmDialog visible={confirm} title={t('notify.clearAllTitle')} message={t('notify.clearAllMsg')} confirmLabel={t('notify.clear')} onCancel={() => setConfirm(false)} onConfirm={() => void clear()} />
    </Screen>
  );
}
