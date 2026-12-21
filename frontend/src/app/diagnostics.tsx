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
import { colors, fonts } from '@/theme';

type Summary = Awaited<ReturnType<typeof log.summary>>;

/**
 * Settings → Help → Diagnostics & Error Logs. What's in the logs: errors, warnings, socket
 * disconnects, API failure codes and call failure codes — never messages, passwords, codes, tokens,
 * emails or phone numbers. Logs stay on the phone (7 days) unless the user shares a file.
 */
export default function Diagnostics() {
  const { toast } = useApp();
  const [s, setS] = useState<Summary | null>(null);
  const [confirm, setConfirm] = useState(false);
  const refresh = useCallback(async () => setS(await log.summary().catch(() => null)), []);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  const share = async () => {
    const latest = s?.files[0];
    if (!latest) return toast('No logs yet — nothing has gone wrong 🎉');
    try {
      if (!(await Sharing.isAvailableAsync())) return toast('Sharing isn’t available on this device');
      await Sharing.shareAsync(log.uriOf(latest.name), { mimeType: 'text/plain', dialogTitle: 'Share PingUp diagnostics' });
    } catch {
      toast('Couldn’t share the log file');
    }
  };
  const clear = async () => {
    setConfirm(false);
    await log.clear();
    toast('Logs cleared');
    await refresh();
  };

  return (
    <Screen>
      <Header title="Diagnostics & error logs" />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <View style={{ flexDirection: 'row', gap: 12, margin: 20, padding: 14, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          <ShieldCheck size={20} color={colors.accentText} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            Only errors, warnings, connection drops and failure codes are recorded. Messages, passwords, codes, tokens, emails and phone numbers are never written. Logs stay on this phone for 7 days.
          </AppText>
        </View>

        <View style={{ flexDirection: 'row', gap: 10, marginHorizontal: 20 }}>
          {[
            { label: 'Errors', n: s?.errors ?? 0, c: colors.danger },
            { label: 'Warnings', n: s?.warnings ?? 0, c: '#FBBF24' },
            { label: 'Events', n: s?.events ?? 0, c: colors.textSecondary },
          ].map((x) => (
            <View key={x.label} style={{ flex: 1, padding: 14, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
              <AppText style={{ fontFamily: fonts.headingBold, fontSize: 24 }} color={x.c}>{String(x.n)}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{x.label}</AppText>
            </View>
          ))}
        </View>

        <View style={{ flexDirection: 'row', gap: 10, marginHorizontal: 20, marginTop: 16 }}>
          <Button title="Share log file" icon={Share2} onPress={() => void share()} style={{ flex: 1 }} />
          <Button title="Clear logs" icon={Trash2} variant="secondary" onPress={() => setConfirm(true)} style={{ flex: 1 }} disabled={!s?.files.length} />
        </View>

        <SectionLabel>{`Log files · ${s?.files.length ?? 0}`}</SectionLabel>
        <Card>
          {(s?.files ?? []).map((f) => (
            <View key={f.name} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12 }}>
              <AppText style={{ fontFamily: fonts.medium }}>{f.name}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{formatBytes(f.size)}</AppText>
            </View>
          ))}
          {!s?.files.length ? <AppText variant="caption" color={colors.textSecondary} style={{ padding: 16 }}>No logs yet.</AppText> : null}
        </Card>

        {s?.recent.length ? (
          <>
            <SectionLabel>Most recent</SectionLabel>
            <View style={{ marginHorizontal: 16, padding: 12, borderRadius: 12, backgroundColor: '#0A0A0D', borderWidth: 1, borderColor: colors.border }}>
              {s.recent.map((l, i) => (
                <AppText key={i} selectable style={{ fontFamily: 'monospace', fontSize: 11, lineHeight: 16 }} color={l.includes(' ERROR ') ? colors.danger : l.includes(' WARN ') ? '#FBBF24' : colors.textSecondary}>{l}</AppText>
              ))}
            </View>
          </>
        ) : null}
        <BottomInset />
      </ScrollView>
      <ConfirmDialog visible={confirm} title="Clear all logs?" message="Diagnostic logs on this phone are deleted." confirmLabel="Clear" onCancel={() => setConfirm(false)} onConfirm={() => void clear()} />
    </Screen>
  );
}
