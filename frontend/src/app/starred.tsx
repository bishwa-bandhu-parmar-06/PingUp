import React from 'react';
import { FlatList, Pressable, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { ChevronRight, Star } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { MessageBubble } from '@/components/MessageBubble';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { starredMessages } from '@/store/reducer';
import { colors, fonts } from '@/theme';

/** Starred messages across every chat. Tap → open the chat, long-press → unstar. */
export default function Starred() {
  const { state, toggleStar, toast } = useApp();
  const items = starredMessages(state);
  return (
    <Screen>
      <Header title="Starred messages" subtitle={items.length ? `${items.length} message${items.length > 1 ? 's' : ''}` : undefined} />
      <FlatList
        data={items}
        keyExtractor={({ message }) => `${message.chatId}:${message.id}`}
        contentContainerStyle={{ paddingVertical: 8, flexGrow: 1 }}
        ListEmptyComponent={<EmptyState icon={Star} title="No starred messages" sub="Long-press any message and tap Star to keep it here for later." />}
        renderItem={({ item: { chat, message } }) => {
          const from = message.senderId === 'me' ? 'You' : getPerson(message.senderId).name;
          return (
            <Pressable
              onPress={() => nav.push({ pathname: '/chat/[id]', params: { id: chat.id } })}
              onLongPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                toggleStar(chat.id, message.id);
                toast('Removed from starred');
              }}
              accessibilityRole="button"
              accessibilityHint="Opens the chat. Long-press to unstar."
              style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: pressed ? 'rgba(255,255,255,0.03)' : 'transparent' })}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4, marginBottom: 4 }}>
                <Avatar id={message.senderId} size={24} />
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5, flexShrink: 1 }} numberOfLines={1}>
                  {from} <AppText variant="caption" color={colors.textSecondary}>▸ {chat.title}</AppText>
                </AppText>
                <View style={{ flex: 1 }} />
                <ChevronRight size={16} color={colors.textSecondary} />
              </View>
              <View pointerEvents="none">
                <MessageBubble message={message} preview />
              </View>
            </Pressable>
          );
        }}
        ListFooterComponent={<BottomInset extra={12} />}
      />
    </Screen>
  );
}
