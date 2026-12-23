import React, { useCallback, useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { router, useFocusEffect, useNavigation } from 'expo-router';
import { EllipsisVertical, Lock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { ChatListItem } from '@/components/ChatListItem';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { useProfilePeek } from '@/components/ProfilePeek';
import { Screen } from '@/components/Screen';
import { PopupMenu } from '@/components/Sheets';
import { lockSession, useChatLock, useLockHold } from '@/lib/chatLock';
import { onlyLocked } from '@/lib/chatLockCore';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/** Chats › Locked chats (after fingerprint / screen lock / secret code): the chats hidden from the main list on
 *  this phone. Leaving this screen — or putting PingUp in the background — locks them again. */
export default function LockedChats() {
  const { state } = useApp();
  const { locked, unlocked } = useChatLock();
  const { openPeek, peek } = useProfilePeek();
  const [menu, setMenu] = useState(false);
  const wasOpened = React.useRef(false);
  // opened without unlocking (e.g. a stale link): ask first
  const allowed = unlocked;
  const navigation = useNavigation();
  const askAgain = () => router.replace({ pathname: '/chat-unlock', params: { then: 'locked' } });
  // relocked while a locked chat is open on top: that chat asks for itself (a replace from here would
  // act on the top screen and leave two Locked chats in the stack). Coming back here still locked asks.
  useLockHold(allowed, () => { if (navigation.isFocused()) askAgain(); });
  useFocusEffect(useCallback(() => {
    if (wasOpened.current && !lockSession.isUnlocked()) askAgain();
    wasOpened.current = true;
  }, []));
  const chats = useMemo(() => onlyLocked(state.chats, locked), [state.chats, locked]);

  if (!allowed) {
    return (
      <Screen>
        <Header title="Locked chats" />
        <EmptyState icon={Lock} title="Locked chats are locked" sub="Go back to Chats and tap Locked chats to open them." />
      </Screen>
    );
  }
  return (
    <Screen>
      <Header title="Locked chats" right={<IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenu(true)} />} />
      <FlatList
        data={chats}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => <ChatListItem chat={item} messages={state.messages[item.id]} onPhotoPress={() => openPeek(item.id)} onPress={() => nav.push({ pathname: '/chat/[id]', params: { id: item.id } })} />}
        ListHeaderComponent={
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14 }}>
            <Lock size={18} color={colors.accentText} />
            <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
              These chats are hidden from Chats and search on this phone. Their notifications don’t show who wrote or what. To unlock one, open it › tap the name › Chat lock.
            </AppText>
          </View>
        }
        ListEmptyComponent={<EmptyState icon={Lock} title="No locked chats" sub="Open a chat, tap its name and turn on Chat lock." />}
      />
      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[{ label: 'Chat lock settings', onPress: () => nav.push('/chat-lock-settings') }]} />
      {peek}
    </Screen>
  );
}
