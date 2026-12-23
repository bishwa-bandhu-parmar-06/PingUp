import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { ChevronRight, Star } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { MessageBubble } from '@/components/MessageBubble';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import type { Chat, Message } from '@/data/types';
import { chatFocus } from '@/lib/chatExtras';
import { useChatLock } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { starredMessages } from '@/store/reducer';
import { colors, fonts, rgba } from '@/theme';

/** Starred messages across every chat. Tap → open the chat at that message, long-press → unstar. Locked chats'
 *  messages never show here (like search). */
export default function Starred() {
  const { state, toggleStar, toast, security } = useApp();
  // chat ⋮ › Starred messages and Contact / Group info › Starred messages: just that chat's
  const { chatId } = useLocalSearchParams<{ chatId?: string }>();
  const only = chatId ? state.chats.find((c) => c.id === chatId) : undefined;
  const { locked } = useChatLock();
  const [stored, setStored] = useState<Message[] | null>(null);
  useEffect(() => {
    let alive = true;
    void security?.starred().then((list) => { if (alive) setStored(list); }).catch(() => {});
    return () => { alive = false; };
  }, [security]);
  const items = useMemo(() => {
    const loaded = starredMessages(state);
    const byId = new Map(state.chats.map((c) => [c.id, c]));
    const extra: { chat: Chat; message: Message }[] = [];
    for (const m of stored ?? []) {
      const chat = byId.get(m.chatId);
      if (!chat || m.deleted || state.messages[m.chatId]?.some((x) => x.id === m.id)) continue;
      extra.push({ chat, message: m });
    }
    return [...loaded, ...extra]
      .filter(({ chat }) => !locked.has(chat.id) && (!chatId || chat.id === chatId))
      .sort((a, b) => b.message.createdAt - a.message.createdAt);
  }, [state, stored, locked, chatId]);
  const unstar = (chatId: string, id: string) => {
    if (state.messages[chatId]?.some((x) => x.id === id)) toggleStar(chatId, id);
    else {
      // not loaded on screen: unstar it in the database
      void security?.setStarred(chatId, id, false);
      setStored((list) => list?.filter((x) => !(x.chatId === chatId && x.id === id)) ?? list);
    }
  };
  return (
    <Screen>
      <Header
        title={only ? `Starred · ${only.title}` : 'Starred messages'}
        subtitle={items.length ? `${items.length} message${items.length > 1 ? 's' : ''}` : undefined}
      />
      <FlatList
        data={items}
        keyExtractor={({ message }) => `${message.chatId}:${message.id}`}
        contentContainerStyle={{ paddingVertical: 8, flexGrow: 1 }}
        ListEmptyComponent={<EmptyState icon={Star} title="No starred messages" sub="Long-press any message and tap Star to keep it here for later." />}
        renderItem={({ item: { chat, message } }) => {
          const from = message.senderId === 'me' ? 'You' : getPerson(message.senderId).name;
          return (
            <Pressable
              onPress={() => {
                // the chat scrolls to the message (paging back if it's older) and flashes it
                chatFocus.request(chat.id, message.id);
                nav.push({ pathname: '/chat/[id]', params: { id: chat.id } });
              }}
              onLongPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                unstar(chat.id, message.id);
                toast('Removed from starred');
              }}
              accessibilityRole="button"
              accessibilityHint="Opens the chat. Long-press to unstar."
              style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}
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
