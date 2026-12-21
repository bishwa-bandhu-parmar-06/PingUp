import React from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Check, CheckCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { MessageBubble } from '@/components/MessageBubble';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { nowMs } from '@/lib/time';
import { clockTime, dayLabelFor } from '@/services/api/mappers';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { ChatWallpaper } from '@/components/Wallpaper';
import { useChatWallpaper } from '@/lib/useChatWallpaper';
import { readTickColors } from '@/theme/colors';

const when = (t: number | undefined, now: number) => (t ? `${dayLabelFor(t, now)}, ${clockTime(t)}` : '—');

/**
 * Message info (WhatsApp): the message, then when it was Read, Delivered and Sent. Times are recorded
 * on this phone as the ticks move; in groups each step is "by everyone".
 */
export default function MessageInfo() {
  const { chatId, id } = useLocalSearchParams<{ chatId: string; id: string }>();
  const { state } = useApp();
  const chat = state.chats.find((c) => c.id === chatId);
  const m = (state.messages[chatId ?? ''] ?? []).find((x) => x.id === id);
  const wall = useChatWallpaper(chat?.id);
  const now = nowMs();

  if (!chat || !m) {
    return (
      <Screen>
        <Header title="Message info" />
        <EmptyState title="Message not found" sub="It may have been deleted." />
      </Screen>
    );
  }
  const group = chat.type === 'group';
  const others = group ? chat.memberIds.filter((x) => x !== 'me') : [];
  const at = m.statusAt ?? {};
  const rows = [
    { label: group ? 'Read by everyone' : 'Read', icon: CheckCheck, color: readTickColors[state.readTick], t: m.status === 'read' ? at.read : undefined },
    { label: group ? 'Delivered to everyone' : 'Delivered', icon: CheckCheck, color: colors.textSecondary, t: m.status === 'read' || m.status === 'delivered' ? at.delivered : undefined },
    { label: 'Sent', icon: Check, color: colors.textSecondary, t: m.status !== 'pending' ? at.sent : undefined },
  ];

  return (
    <Screen>
      <Header title="Message info" />
      <ScrollView contentContainerStyle={{ paddingBottom: 16 }}>
        <View style={{ paddingHorizontal: 12, paddingVertical: 18 }}>
          <ChatWallpaper setting={wall.setting} scheme={wall.scheme} />
          <MessageBubble message={{ ...m, dayLabel: undefined, reactions: undefined }} preview />
        </View>
        {chat.isSelf ? (
          <AppText color={colors.textSecondary} style={{ padding: 20, lineHeight: 20 }}>
            Messages to yourself stay on this phone. They’re never sent anywhere.
          </AppText>
        ) : (
          rows.map((r) => {
            const Icon = r.icon;
            return (
              <View key={r.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                <Icon size={20} color={r.color} />
                <View style={{ flex: 1 }}>
                  <AppText style={{ fontFamily: fonts.medium, fontSize: 15.5 }}>{r.label}</AppText>
                  <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 2 }}>{when(r.t, now)}</AppText>
                </View>
              </View>
            );
          })
        )}
        {group && m.receipts && !chat.isSelf ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 14, lineHeight: 18 }}>
            {`Read by ${m.receipts.read.length} of ${others.length}${m.receipts.read.length ? `: ${m.receipts.read.map((u) => getPerson(u).name).join(', ')}` : ''}`}
          </AppText>
        ) : null}
        <BottomInset extra={8} />
      </ScrollView>
    </Screen>
  );
}
