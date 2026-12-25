import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ChevronRight, FileText, FolderLock, Mic, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button, Card, Row, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { logOutThisPhone } from '@/components/LogoutDialog';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import { t, type TKey } from '@/i18n';
import { chatLock, useChatLock } from '@/lib/chatLock';
import { spaceByChat, type ChatSpace } from '@/lib/dataSettingsCore';
import { nav } from '@/lib/nav';
import { getMediaStore, log } from '@/lib/storage/expo';
import type { Usage } from '@/lib/storage/mediaStore';
import { formatBytes } from '@/lib/storage/paths';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

type Bucket = 'sent' | 'received' | 'recordings' | 'logs';
const BAR: Record<Bucket, string> = { sent: '#E0577F', received: '#60A5FA', recordings: '#FBBF24', logs: '#94A3B8' };
const BAR_LABEL: Record<Bucket, TKey> = { sent: 'storage.sentMedia', received: 'storage.receivedMedia', recordings: 'storage.callRecordings', logs: 'storage.diagnosticLogs' };
const chevron = <ChevronRight size={16} color={colors.textSecondary} />;

/** Settings › Storage and data › Free up storage: what PingUp uses on this phone, the chats that take the most
 *  space (tap one to review and delete its files), and "Clear all app data". */
export default function FreeUpStorage() {
  const { state, toast, callControls } = useApp();
  const { locked } = useChatLock();
  const store = getMediaStore();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [allChats, setChats] = useState<ChatSpace[]>([]);
  const [confirm, setConfirm] = useState<'logs' | 'all' | null>(null);
  /** "delete this chat's files from this phone" (any type — also documents, voice notes, deleted chats) */
  const [clearChat, setClearChat] = useState<ChatSpace | null>(null);

  const refresh = useCallback(async () => {
    if (!store) return;
    try {
      setUsage(await store.usage());
      setChats(spaceByChat(await store.listMedia()));
    } catch (e) {
      log.warn('storage_usage_failed', { err: e });
    }
  }, [store]);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));
  useEffect(() => store?.subscribe(() => void refresh()), [store, refresh]);

  const total = usage?.total ?? 0;
  // locked chats never show here, and nothing does until this phone knows which ones are locked
  const chats = chatLock.known(callControls.myId, state.live) ? allChats.filter((c) => !locked.has(c.chatId)) : [];
  const buckets: Bucket[] = ['sent', 'received', 'recordings', 'logs'];
  const chatOf = (id: string) => state.chats.find((c) => c.id === id);

  const clearChatFiles = async (c: ChatSpace) => {
    setClearChat(null);
    if (!store) return;
    try {
      // a file still waiting to be sent (no message id yet) stays: the upload needs it
      const rows = (await store.listMedia()).filter((r) => r.chat_id === c.chatId && !!r.message_id);
      let freed = 0;
      for (const r of rows) if (await store.deleteMedia(r.id)) freed += r.size;
      toast(t('storage.freed', { size: formatBytes(freed) }));
    } catch (e) {
      log.warn('storage_clear_chat_failed', { err: e });
      toast(t('storage.deleteFilesFailed'));
    }
    await refresh();
  };

  const clearLogs = async () => {
    setConfirm(null);
    await log.clear().catch(() => undefined);
    toast(t('storage.logsCleared'));
    await refresh();
  };

  return (
    <Screen>
      <Header title={t('storage.freeUp')} />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
          <AppText style={{ fontFamily: fonts.headingBold, fontSize: 30 }}>{store ? formatBytes(total) : '—'}</AppText>
          <AppText color={colors.textSecondary}>{t('storage.usedByPingUp')}</AppText>
          <View style={{ flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', backgroundColor: colors.raised, marginTop: 14 }} accessibilityElementsHidden>
            {buckets.map((b) => (usage && total ? <View key={b} style={{ flex: usage[b].bytes / total, backgroundColor: BAR[b] }} /> : null))}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 10 }}>
            {buckets.map((b) => (
              <View key={b} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: BAR[b] }} />
                <AppText variant="caption" color={colors.textSecondary}>{`${t(BAR_LABEL[b])} · ${usage ? formatBytes(usage[b].bytes) : '…'}`}</AppText>
              </View>
            ))}
          </View>
        </View>

        <SectionLabel>{t('storage.chatsCount', { count: chats.length })}</SectionLabel>
        {chats.length ? (
          <Card>
            {chats.map((c) => {
              const chat = chatOf(c.chatId);
              const name = chat ? (chat.isSelf ? t('storage.selfName', { name: getPerson('me').name }) : chat.title) : t('storage.deletedChat');
              return (
                <Row
                  key={c.chatId}
                  leading={<View style={{ marginLeft: 12, marginRight: 2 }}><Avatar id={chat?.avatarId ?? c.chatId} size={40} /></View>}
                  title={name}
                  subtitle={t('storage.chatFiles', { size: formatBytes(c.bytes), count: c.count })}
                  right={(
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <IconButton icon={Trash2} label={t('storage.deleteChatFilesLabel', { name })} color={colors.danger} onPress={() => setClearChat(c)} />
                      {chat ? chevron : null}
                    </View>
                  )}
                  // a chat that no longer exists has no media screen: its files can only be deleted
                  onPress={() => (chat ? nav.push({ pathname: '/chat-storage', params: { chatId: c.chatId } }) : setClearChat(c))}
                />
              );
            })}
          </Card>
        ) : (
          <AppText variant="caption" color={colors.textSecondary} style={{ marginHorizontal: 20 }}>{t('storage.noChatFiles')}</AppText>
        )}

        <SectionLabel>{t('storage.other')}</SectionLabel>
        <Card>
          <Row icon={Mic} title={t('storage.callRecordings')} subtitle={usage ? `${formatBytes(usage.recordings.bytes)} · ${usage.recordings.count}` : '…'} right={chevron} onPress={() => nav.push('/recordings')} />
          <Row icon={FileText} title={t('storage.diagnosticLogs')} subtitle={usage ? formatBytes(usage.logs.bytes) : '…'}
            right={usage?.logs.count ? <IconButton icon={Trash2} label={t('storage.clearLogsLabel')} color={colors.danger} onPress={() => setConfirm('logs')} /> : undefined} />
        </Card>

        <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 20, marginTop: 14 }}>
          <FolderLock size={18} color={colors.accentText} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            {t('storage.filesNote')}
          </AppText>
        </View>

        <View style={{ marginHorizontal: 20, marginTop: 28 }}>
          <Button title={t('storage.clearAllData')} icon={Trash2} variant="danger" onPress={() => setConfirm('all')} />
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 8, lineHeight: 18, textAlign: 'center' }}>
            {t('storage.clearAllNote')}
          </AppText>
        </View>
        <BottomInset />
      </ScrollView>

      <ConfirmDialog
        visible={confirm === 'logs'}
        title={t('storage.clearLogsTitle')}
        message={t('storage.clearLogsMsg')}
        confirmLabel={t('storage.clear')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void clearLogs()}
      />
      <ConfirmDialog
        visible={!!clearChat}
        title={t('storage.deleteFilesTitle')}
        message={clearChat ? t('storage.deleteFilesMsg', { count: clearChat.count, size: formatBytes(clearChat.bytes) }) : ''}
        confirmLabel={t('common.delete')}
        onCancel={() => setClearChat(null)}
        onConfirm={() => { if (clearChat) void clearChatFiles(clearChat); }}
      />
      <ConfirmDialog
        visible={confirm === 'all'}
        title={t('storage.clearAllTitle')}
        message={t('storage.clearAllMsg')}
        confirmLabel={t('storage.clearAllConfirm')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { setConfirm(null); void logOutThisPhone(true, toast); }}
      />
    </Screen>
  );
}
