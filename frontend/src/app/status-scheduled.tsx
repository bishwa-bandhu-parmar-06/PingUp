import React, { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { CalendarClock, Mic, Pencil, Play, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState } from '@/components/Controls';
import { LoadError } from '@/components/LoadError';
import { useLatest } from '@/components/editor/EditCanvas';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { ScheduleSheet } from '@/components/status/ScheduleSheet';
import { StatusBackdrop } from '@/components/status/StatusLook';
import { t } from '@/i18n';
import { scheduledLabel } from '@/lib/statusSchedule';
import { scheduledStatuses, useScheduledStatuses, type ScheduledStatus } from '@/lib/statusScheduled';
import { statusFontStyle } from '@/lib/statusStyle';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { errorText } from '@/services/api';

const what = (s: ScheduledStatus) => (s.kind === 'text' ? s.text ?? '' : s.caption || (s.kind === 'image' ? t('common.photo') : s.kind === 'video' ? t('common.video') : t('status.modeVoice')));

function Thumb({ s }: { s: ScheduledStatus }) {
  return (
    <View style={{ width: 52, height: 52, borderRadius: 12, overflow: 'hidden', backgroundColor: s.background ?? '#1F1F24', alignItems: 'center', justifyContent: 'center' }}>
      {s.kind === 'text' ? (
        <>
          <StatusBackdrop background={s.background} style={s.style} />
          <AppText color="#fff" numberOfLines={2} style={[{ fontSize: 10, lineHeight: 12, padding: 4, textAlign: 'center' }, statusFontStyle(s.font)]}>{s.text}</AppText>
        </>
      ) : s.kind === 'image' && s.mediaUrl ? <Image source={{ uri: s.mediaUrl }} style={{ width: 52, height: 52 }} />
        : s.kind === 'voice' ? <Mic size={22} color="#fff" /> : <Play size={22} color="#fff" fill="#fff" />}
    </View>
  );
}

/** My status › Scheduled: statuses waiting on the server for their time. Change the time or cancel. */
export default function ScheduledStatuses() {
  const { toast } = useApp();
  const list = useScheduledStatuses();
  const [editing, setEditing] = useState<ScheduledStatus | null>(null);
  const [cancelling, setCancelling] = useState<ScheduledStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  // (toast changes with every store update: a failed load must not start itself again)
  const latest = useLatest({ toast });
  const load = useCallback(() => {
    setFailed(false);
    void scheduledStatuses.refresh().then(() => setLoaded(true), () => {
      // an empty list after a failed load isn't "nothing scheduled"
      if (!scheduledStatuses.get().length) setFailed(true);
      else latest().toast(t('status.couldntLoadScheduled'));
    });
  }, [latest]);
  useFocusEffect(load);

  const save = async (at: number | null) => {
    const s = editing;
    setEditing(null);
    if (!s || at === null) return;
    try {
      await scheduledStatuses.reschedule(s.id, at);
      toast(scheduledLabel(at, nowMs()));
    } catch (e) {
      toast(errorText(e, t('status.couldntChangeTime')));
    }
  };
  const cancel = async () => {
    const s = cancelling;
    setCancelling(null);
    if (!s) return;
    try {
      await scheduledStatuses.cancel(s.id);
      toast(t('status.scheduledCancelled'));
    } catch (e) {
      toast(errorText(e, t('status.couldntCancel')));
    }
  };

  return (
    <Screen>
      <Header title={t('status.scheduledStatuses')} />
      <FlatList
        data={list}
        keyExtractor={(s) => s.id}
        contentContainerStyle={{ flexGrow: 1, paddingVertical: 8 }}
        renderItem={({ item }) => (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 16, paddingRight: 6, paddingVertical: 8 }}>
            <Thumb s={item} />
            <Pressable style={{ flex: 1, minWidth: 0 }} onPress={() => setEditing(item)} accessibilityRole="button" accessibilityLabel={t('status.changeTimeA11y', { what: what(item), when: scheduledLabel(item.publishAt, nowMs()) })}>
              <AppText numberOfLines={1} style={{ fontFamily: fonts.medium, fontSize: 15.5 }}>{what(item)}</AppText>
              <AppText color={colors.accentText} style={{ fontSize: 13.5, marginTop: 2 }}>{scheduledLabel(item.publishAt, nowMs())}{item.closeFriends ? ` · ${t('status.closeFriendsBadge')}` : ''}</AppText>
            </Pressable>
            <IconButton icon={Pencil} label={t('status.changeTime')} size={18} color={colors.textSecondary} onPress={() => setEditing(item)} />
            <IconButton icon={Trash2} label={t('status.cancelScheduled')} size={18} color={colors.textSecondary} onPress={() => setCancelling(item)} />
          </View>
        )}
        ListHeaderComponent={list.length ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingBottom: 8, lineHeight: 18 }}>
            {t('status.scheduledNote')}
          </AppText>
        ) : undefined}
        ListEmptyComponent={failed ? <LoadError title={t('status.couldntLoadScheduled')} onRetry={load} />
          : loaded ? <EmptyState icon={CalendarClock} title={t('status.nothingScheduled')} sub={t('status.nothingScheduledSub')} />
          : <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentText} />}
        ListFooterComponent={<BottomInset extra={16} />}
      />
      <ScheduleSheet canClear={false} visible={!!editing} value={editing?.publishAt ?? null} onClose={() => setEditing(null)} onDone={(at) => void save(at)} />
      <ConfirmDialog visible={!!cancelling} title={t('status.cancelTitle')} message={t('status.cancelMsg')}
        confirmLabel={t('status.cancelStatus')} cancelLabel={t('status.keep')} onConfirm={() => void cancel()} onCancel={() => setCancelling(null)} />
    </Screen>
  );
}
