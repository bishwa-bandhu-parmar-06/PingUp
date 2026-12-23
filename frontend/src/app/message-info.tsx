import React from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Check, CheckCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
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

/** Message info (WhatsApp): the message, then when it was Read, Delivered and Sent. */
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
        {group && !chat.isSelf && m.senderId === 'me' ? (
          // per member, like WhatsApp: who has read it, who has it, who doesn't yet
          [
            { title: 'Read by', icon: CheckCheck, color: readTickColors[state.readTick], ids: others.filter((u) => m.receipts?.read.includes(u)) },
            { title: 'Delivered to', icon: CheckCheck, color: colors.textSecondary, ids: others.filter((u) => !m.receipts?.read.includes(u) && m.receipts?.delivered.includes(u)) },
            { title: 'Remaining', icon: Check, color: colors.textSecondary, ids: others.filter((u) => !m.receipts?.read.includes(u) && !m.receipts?.delivered.includes(u)) },
          ].filter((sec) => sec.ids.length).map((sec) => {
            const Icon = sec.icon;
            return (
              <View key={sec.title} style={{ paddingTop: 14 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingBottom: 6 }}>
                  <Icon size={16} color={sec.color} />
                  <AppText variant="caption" color={colors.textSecondary} style={{ fontFamily: fonts.semibold }}>{`${sec.title} · ${sec.ids.length} of ${others.length}`}</AppText>
                </View>
                {sec.ids.map((u) => (
                  <View key={u} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 8 }}>
                    <Avatar id={u} size={38} />
                    <AppText style={{ flex: 1, fontSize: 15 }} numberOfLines={1}>{getPerson(u).name}</AppText>
                  </View>
                ))}
              </View>
            );
          })
        ) : null}
        <BottomInset extra={8} />
      </ScrollView>
    </Screen>
  );
}
