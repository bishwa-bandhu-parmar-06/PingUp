import React, { useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { MailQuestion } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { ChatListItem } from '@/components/ChatListItem';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { ReportSheet, type ReportTarget } from '@/components/ReportSheet';
import { BottomInset, Screen } from '@/components/Screen';
import { ChoiceDialog, ConfirmDialog } from '@/components/Sheets';
import { firstName, savedNameOf } from '@/data/people';
import type { Chat } from '@/data/types';
import { nav } from '@/lib/nav';
import { requestChats } from '@/lib/messageRequests';
import { useApp } from '@/store/AppStore';
import { sortChats } from '@/store/reducer';
import { t } from '@/i18n';
import { colors } from '@/theme';

/** Chats a stranger started. Open one to read it (they don't see that); Accept, Delete or Block & report. */
export default function MessageRequests() {
  const { state, acceptRequest, deleteChats, toast } = useApp();
  const list = useMemo(() => sortChats(requestChats(state.chats, (id) => !!savedNameOf(id), state.blocked)), [state.chats, state.blocked]);
  const [actions, setActions] = useState<Chat | null>(null);
  const [del, setDel] = useState<Chat | null>(null);
  const [report, setReport] = useState<ReportTarget | null>(null);

  return (
    <Screen>
      <Header title={t('msgExtras.messageRequests')} />
      <View style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
        <AppText variant="caption" color={colors.textSecondary}>
          {t('msgExtras.requestsExplain')}
        </AppText>
      </View>
      {!list.length ? (
        <EmptyState icon={MailQuestion} title={t('msgExtras.noRequests')} />
      ) : (
        <FlatList
          data={list}
          keyExtractor={(c) => c.id}
          ListFooterComponent={<BottomInset extra={16} />}
          renderItem={({ item }) => (
            <ChatListItem chat={item} messages={state.messages[item.id]} onPress={() => nav.push({ pathname: '/chat/[id]', params: { id: item.id } })} onLongPress={() => setActions(item)} />
          )}
        />
      )}
      <ChoiceDialog
        visible={!!actions}
        title={actions ? firstName(actions.avatarId) : ''}
        choices={actions ? [
          { label: t('msgExtras.accept'), onPress: () => { const c = actions; setActions(null); void acceptRequest(c.id).then((ok) => { if (ok) toast(t('msgExtras.accepted')); }); } },
          { label: t('common.delete'), danger: true, onPress: () => { setDel(actions); setActions(null); } },
          { label: t('msgExtras.blockReport'), danger: true, onPress: () => { const c = actions; setActions(null); setReport({ type: 'user', chatId: c.id, userId: c.avatarId, name: firstName(c.avatarId), messages: state.messages[c.id] ?? [] }); } },
        ] : []}
        onCancel={() => setActions(null)}
      />
      <ConfirmDialog
        visible={!!del}
        title={t('msgExtras.deleteRequestTitle')}
        message={t('msgExtras.deleteRequestBody')}
        confirmLabel={t('common.delete')}
        onConfirm={() => { const c = del; setDel(null); if (c) deleteChats([c.id]); }}
        onCancel={() => setDel(null)}
      />
      <ReportSheet target={report} onClose={() => setReport(null)} />
    </Screen>
  );
}
