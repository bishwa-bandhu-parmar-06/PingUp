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
import { t } from '@/i18n';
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

  const none = () => toast(t('storage.noChats'));
  return (
    <Screen>
      <Header title={t('storage.historyTitle')} />
      <View style={{ paddingTop: 16 }}>
        <Card>
          <Row icon={FileOutput} title={t('storage.exportChat')} subtitle={t('storage.exportChatSub')} onPress={() => (chats.length ? setPicking(true) : none())} />
          <Row icon={Archive} title={t('storage.archiveAll')} onPress={() => (unarchived.length ? setConfirm('archive') : toast(chats.length ? t('storage.allArchived') : t('storage.noChats')))} />
          <Row icon={Eraser} title={t('storage.clearAllChats')} danger onPress={() => (chats.length ? setConfirm('clear') : none())} />
          <Row icon={Trash2} title={t('storage.deleteAllChats')} danger onPress={() => (chats.length ? setConfirm('delete') : none())} />
        </Card>
        <AppText color={colors.textSecondary} style={{ fontSize: 13, lineHeight: 18, paddingHorizontal: 24, paddingTop: 12 }}>
          {t('storage.historyNote')}
        </AppText>
      </View>

      <BottomSheet visible={picking} onClose={() => setPicking(false)} title={t('storage.exportChat')}>
        <FlatList data={chats} keyExtractor={(c) => c.id} style={{ maxHeight: 460 }} keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <Row leading={<Avatar id={item.avatarId} size={40} />} title={item.title} subtitle={item.type === 'group' ? t('common.group') : undefined}
              right={exporting === item.id ? <ActivityIndicator color={colors.accentText} /> : undefined} onPress={() => void exportChat(item)} />
          )} />
      </BottomSheet>

      <ConfirmDialog visible={confirm === 'archive'} title={t('storage.archiveAllTitle')} destructive={false}
        message={t('storage.archiveAllMsg', { count: unarchived.length })}
        confirmLabel={t('storage.archive')} onConfirm={run} onCancel={() => setConfirm(null)} />
      <ConfirmDialog visible={confirm === 'clear'} title={t('storage.clearAllChatsTitle')}
        message={t('storage.clearChatsMsg', { count: chats.length })}
        option={{ label: t('storage.keepStarred'), value: keepStarred, onChange: setKeepStarred }}
        confirmLabel={t('storage.clearChats')} onConfirm={run} onCancel={() => setConfirm(null)} />
      <ConfirmDialog visible={confirm === 'delete'} title={t('storage.deleteAllChatsTitle')}
        message={t('storage.deleteChatsMsg', { count: chats.length })}
        confirmLabel={t('storage.deleteChats')} onConfirm={run} onCancel={() => setConfirm(null)} />
      <BottomInset />
    </Screen>
  );
}
