import React, { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { Archive, Eraser, FileOutput, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Card, Row } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import type { Chat } from '@/data/types';
import { useChatLock } from '@/lib/chatLock';
import { useChatExport } from '@/lib/useChatExport';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

type Confirm = null | 'archive' | 'clear' | 'delete';

/** Settings › Chat settings › Chat history: export one chat as a text file, or archive / clear / delete every chat.
 *  Each "all chats" action asks first. */
export default function ChatHistory() {
  const { state, archiveChats, clearChats, deleteChats, toast } = useApp();
  const { exportChat: doExport, exporting } = useChatExport();
  const lock = useChatLock();
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [keepStarred, setKeepStarred] = useState(true);
  const [picking, setPicking] = useState(false);

  // the chats these actions touch: everything you can see in Chats + Archived (not locked or left-behind drafts)
  const chats = useMemo(() => state.chats.filter((c) => !lock.locked.has(c.id)), [state.chats, lock.locked]);
  const unarchived = chats.filter((c) => !c.archived);
  const n = (k: number) => `${k} chat${k === 1 ? '' : 's'}`;

  const run = () => {
    const ids = (confirm === 'archive' ? unarchived : chats).map((c) => c.id);
    if (confirm === 'archive') archiveChats(ids, true);
    else if (confirm === 'clear') clearChats(ids, keepStarred);
    else if (confirm === 'delete') deleteChats(ids);
    setConfirm(null);
  };

  const exportChat = async (chat: Chat) => {
    // the picker closes once the file is in the share sheet (stays open on "no messages" etc.)
    if (await doExport(chat)) setPicking(false);
  };

  const none = () => toast('You have no chats');
  return (
    <Screen>
      <Header title="Chat history" />
      <View style={{ paddingTop: 16 }}>
        <Card>
          <Row icon={FileOutput} title="Export chat" subtitle="Save a chat’s messages as a text file (media not included)" onPress={() => (chats.length ? setPicking(true) : none())} />
          <Row icon={Archive} title="Archive all chats" onPress={() => (unarchived.length ? setConfirm('archive') : toast(chats.length ? 'All chats are already archived' : 'You have no chats'))} />
          <Row icon={Eraser} title="Clear all chats" danger onPress={() => (chats.length ? setConfirm('clear') : none())} />
          <Row icon={Trash2} title="Delete all chats" danger onPress={() => (chats.length ? setConfirm('delete') : none())} />
        </Card>
        <AppText color={colors.textSecondary} style={{ fontSize: 13, lineHeight: 18, paddingHorizontal: 24, paddingTop: 12 }}>
          Locked chats aren’t affected. Your messages are end-to-end encrypted and live only on this phone, so cleared or deleted messages can’t be brought back unless you have a chat backup.
        </AppText>
      </View>

      <BottomSheet visible={picking} onClose={() => setPicking(false)} title="Export chat">
        <FlatList data={chats} keyExtractor={(c) => c.id} style={{ maxHeight: 460 }} keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <Row leading={<Avatar id={item.avatarId} size={40} />} title={item.title} subtitle={item.type === 'group' ? 'Group' : undefined}
              right={exporting === item.id ? <ActivityIndicator color={colors.accentText} /> : undefined} onPress={() => void exportChat(item)} />
          )} />
      </BottomSheet>

      <ConfirmDialog visible={confirm === 'archive'} title="Archive all chats?" destructive={false}
        message={`${n(unarchived.length)} will move to Archived. You can unarchive them any time.`}
        confirmLabel="Archive" onConfirm={run} onCancel={() => setConfirm(null)} />
      <ConfirmDialog visible={confirm === 'clear'} title="Clear all chats?"
        message={`Messages in ${n(chats.length)} will be removed from this phone. The chats stay in your list.`}
        option={{ label: 'Keep starred messages', value: keepStarred, onChange: setKeepStarred }}
        confirmLabel="Clear chats" onConfirm={run} onCancel={() => setConfirm(null)} />
      <ConfirmDialog visible={confirm === 'delete'} title="Delete all chats?"
        message={`${n(chats.length)} and all their messages will be deleted from this phone. This can’t be undone.`}
        confirmLabel="Delete chats" onConfirm={run} onCancel={() => setConfirm(null)} />
      <BottomInset />
    </Screen>
  );
}
