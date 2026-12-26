import React, { useEffect, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { CalendarClock, Image as ImageIcon, Plus, Video } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ChoiceDialog, ConfirmDialog } from '@/components/Sheets';
import { nav } from '@/lib/nav';
import { failureText, whenLabel, type ScheduledItem } from '@/lib/scheduledMessages';
import { cancelScheduled, scheduledStore, sendScheduledNow, syncScheduled, useScheduled } from '@/lib/scheduledStore';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';
import { errorText } from '@/services/api';

/** A chat's scheduled messages: view, edit, send now, cancel. */
export default function Scheduled() {
  const { chatId } = useLocalSearchParams<{ chatId: string }>();
  const { state, toast } = useApp();
  const chat = state.chats.find((c) => c.id === chatId);
  const all = useScheduled();
  const items = all.filter((x) => x.chatId === chatId).sort((a, b) => a.sendAt - b.sendAt);
  const [open, setOpen] = useState<ScheduledItem | null>(null);
  const [cancelAsk, setCancelAsk] = useState<ScheduledItem | null>(null);
  useEffect(() => { void syncScheduled(); }, []);

  const run = async (f: () => Promise<unknown>, done: string) => {
    try {
      await f();
      toast(done);
    } catch (e) {
      toast(errorText(e, t('msgExtras.couldntDoThat'), { local: true }));
    }
  };

  return (
    <Screen>
      <Header title={t('msgExtras.scheduledTitle')} subtitle={chat?.title}
        right={chat && !chat.left ? <IconButton icon={Plus} label={t('msgExtras.scheduleAMessage')} onPress={() => nav.push({ pathname: '/schedule-message', params: { chatId } })} /> : undefined} />
      {!items.length ? (
        <EmptyState icon={CalendarClock} title={t('msgExtras.nothingScheduled')} sub={t('msgExtras.nothingScheduledSub')} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          ListFooterComponent={<BottomInset extra={16} />}
          contentContainerStyle={{ padding: 12, gap: 10 }}
          renderItem={({ item }) => {
            const m = item.message;
            const Icon = m.kind === 'image' ? ImageIcon : m.kind === 'video' ? Video : null;
            const pending = item.state === 'scheduled';
            return (
              <Pressable onPress={() => setOpen(item)} accessibilityRole="button"
                style={({ pressed }) => ({ padding: 12, borderRadius: 14, gap: 6, backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border })}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <CalendarClock size={14} color={pending ? colors.accentText : colors.danger} />
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 13 }} color={pending ? colors.accentText : colors.danger}>
                    {pending ? whenLabel(item.sendAt, nowMs()) : failureText(item.error)}
                  </AppText>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  {Icon ? <Icon size={15} color={colors.textSecondary} /> : null}
                  <AppText numberOfLines={3} style={{ flex: 1 }} color={item.orphan ? colors.textSecondary : undefined}>
                    {item.orphan ? t('msgExtras.scheduledOnServer') : (m.kind === 'text' ? m.text : m.caption) || (m.kind === 'image' ? t('common.photo') : m.kind === 'video' ? t('common.video') : '')}
                  </AppText>
                </View>
              </Pressable>
            );
          }}
        />
      )}
      <ChoiceDialog
        visible={!!open}
        title={open ? (open.state === 'scheduled' ? whenLabel(open.sendAt, nowMs()) : failureText(open.error)) : ''}
        choices={open ? (open.state === 'scheduled' && open.orphan ? [
          { label: t('msgExtras.cancelMessage'), danger: true, onPress: () => { setCancelAsk(open); setOpen(null); } },
        ] : open.state === 'scheduled' ? [
          { label: t('msgExtras.sendNow'), onPress: () => { const it = open; setOpen(null); void run(() => sendScheduledNow(it.id), t('msgExtras.sending')); } },
          { label: t('common.edit'), onPress: () => { const it = open; setOpen(null); nav.push({ pathname: '/schedule-message', params: { chatId, editId: it.id } }); } },
          { label: t('msgExtras.cancelMessage'), danger: true, onPress: () => { setCancelAsk(open); setOpen(null); } },
        ] : [
          { label: t('common.remove'), danger: true, onPress: () => { const it = open; setOpen(null); void scheduledStore.set((cur) => cur.filter((x) => x.id !== it.id)); } },
        ]) : []}
        onCancel={() => setOpen(null)}
      />
      <ConfirmDialog
        visible={!!cancelAsk}
        title={t('msgExtras.cancelScheduledTitle')}
        message={t('msgExtras.cancelScheduledBody')}
        confirmLabel={t('msgExtras.cancelMessage')}
        cancelLabel={t('msgExtras.keep')}
        onConfirm={() => { const it = cancelAsk; setCancelAsk(null); if (it) void run(() => cancelScheduled(it.id), t('msgExtras.cancelled')); }}
        onCancel={() => setCancelAsk(null)}
      />
    </Screen>
  );
}
