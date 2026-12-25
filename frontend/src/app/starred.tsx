import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Bookmark, ChevronRight, Star } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { MessageBubble } from '@/components/MessageBubble';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import type { Chat, Message } from '@/data/types';
import { chatFocus } from '@/lib/chatExtras';
import { useChatLock, useLockHold } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { starredMessages } from '@/store/reducer';
import { colors, fonts, rgba } from '@/theme';

/** Starred messages across every chat. Tap → open the chat at that message, long-press → unstar. Locked chats'
 *  messages show only in that chat's own list, while it is unlocked. */
export default function Starred() {
  // chat ⋮ › Starred messages and Contact / Group info › Starred messages: just that chat's
  const { chatId, kept } = useLocalSearchParams<{ chatId?: string; kept?: string }>();
  if (kept === '1' && chatId) return <Kept chatId={chatId} />;
  return <StarredList chatId={chatId} />;
}

/** One chat's list: hidden while that chat is locked; open, it keeps the chat unlocked like the chat screen does. */
function useLockedOut(chatId?: string) {
  const { locked, unlocked } = useChatLock();
  const mine = !!chatId && locked.has(chatId);
  useLockHold(mine && unlocked, () => {});
  return mine && !unlocked;
}

/** Chat ⋮ › Kept messages: messages someone kept in a disappearing-messages chat. Tap → the message in the chat. */
function Kept({ chatId }: { chatId: string }) {
  const { state, security } = useApp();
  const chat = state.chats.find((c) => c.id === chatId);
  const [stored, setStored] = useState<Message[] | null>(null);
  useEffect(() => {
    let alive = true;
    void security?.kept(chatId).then((list) => { if (alive) setStored(list); }).catch(() => { if (alive) setStored([]); });
    return () => { alive = false; };
  }, [security, chatId]);
  const items = useMemo(() => {
    const loaded = (state.messages[chatId] ?? []).filter((m) => m.kept && !m.deleted);
    const ids = new Set(loaded.map((m) => m.id));
    // the copy on screen is the newest (it may have been unkept a moment ago)
    const onScreen = new Set((state.messages[chatId] ?? []).map((m) => m.id));
    return [...loaded, ...(stored ?? []).filter((m) => !ids.has(m.id) && !onScreen.has(m.id) && !m.deleted)].sort((a, b) => b.createdAt - a.createdAt);
  }, [state.messages, stored, chatId]);
  const lockedOut = useLockedOut(chatId);
  if (!chat || lockedOut) return <Screen><Header title={t('msgScreens.keptMessages')} /><EmptyState icon={Bookmark} title={t('msgScreens.nothingToShow')} sub={t('msgScreens.chatUnavailable')} /></Screen>;
  return (
    <Screen>
      <Header title={t('msgScreens.keptIn', { name: chat.title })} subtitle={items.length ? t('msgScreens.messageCount', { count: items.length }) : undefined} />
      <FlatList
        data={items}
        keyExtractor={(m) => m.id}
        contentContainerStyle={{ paddingVertical: 8, flexGrow: 1 }}
        ListEmptyComponent={security && stored === null ? <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentText} /> : <EmptyState icon={Bookmark} title={t('msgScreens.noKept')} sub={t('msgScreens.noKeptSub')} />}
        renderItem={({ item: m }) => (
          <Pressable
            onPress={() => { chatFocus.request(chatId, m.id); nav.back(); }}
            accessibilityRole="button"
            accessibilityHint={t('msgScreens.showsInChat')}
            style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4, marginBottom: 4 }}>
              <Avatar id={m.senderId} size={24} />
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5, flexShrink: 1 }} numberOfLines={1}>
                {m.senderId === 'me' ? t('common.you') : getPerson(m.senderId).name}{' '}
                <AppText variant="caption" color={colors.textSecondary}>{m.kept?.by === 'me' ? t('msgScreens.keptByYouShort') : t('msgScreens.keptByShort', { name: getPerson(m.kept?.by ?? '').name })}</AppText>
              </AppText>
            </View>
            <View pointerEvents="none">
              <MessageBubble message={m} preview />
            </View>
          </Pressable>
        )}
        ListFooterComponent={<BottomInset extra={12} />}
      />
    </Screen>
  );
}

function StarredList({ chatId }: { chatId?: string }) {
  const { state, toggleStar, toast, security } = useApp();

  const only = chatId ? state.chats.find((c) => c.id === chatId) : undefined;
  const { locked } = useChatLock();
  const lockedOut = useLockedOut(chatId);
  const [stored, setStored] = useState<Message[] | null>(null);
  useEffect(() => {
    let alive = true;
    void security?.starred().then((list) => { if (alive) setStored(list); }).catch(() => { if (alive) setStored([]); });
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
      .filter(({ chat }) => (chatId ? chat.id === chatId && !lockedOut : !locked.has(chat.id)))
      .sort((a, b) => b.message.createdAt - a.message.createdAt);
  }, [state, stored, locked, lockedOut, chatId]);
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
        title={only ? t('msgScreens.starredIn', { name: only.title }) : t('msgScreens.starredMessages')}
        subtitle={items.length ? t('msgScreens.messageCount', { count: items.length }) : undefined}
      />
      <FlatList
        data={items}
        keyExtractor={({ message }) => `${message.chatId}:${message.id}`}
        contentContainerStyle={{ paddingVertical: 8, flexGrow: 1 }}
        ListEmptyComponent={security && stored === null ? <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentText} /> : <EmptyState icon={Star} title={t('msgScreens.noStarred')} sub={t('msgScreens.noStarredSub')} />}
        renderItem={({ item: { chat, message } }) => {
          const from = message.senderId === 'me' ? t('common.you') : getPerson(message.senderId).name;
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
                toast(t('msgScreens.removedFromStarred'));
              }}
              accessibilityRole="button"
              accessibilityHint={t('msgScreens.starredHint')}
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
