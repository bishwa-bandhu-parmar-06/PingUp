import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { Archive, EllipsisVertical, ListChecks, Lock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { ChatListItem } from '@/components/ChatListItem';
import { useChatSelection } from '@/components/ChatSelection';
import { EmptyState, Toggle } from '@/components/Controls';
import { FooterNotice } from '@/components/FooterNotice';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { useProfilePeek } from '@/components/ProfilePeek';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, PopupMenu } from '@/components/Sheets';
import { useChatLock } from '@/lib/chatLock';
import { withoutLocked } from '@/lib/chatLockCore';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { filterChats } from '@/store/reducer';
import { colors, fonts, rgba } from '@/theme';
import { t } from '@/i18n';

/** Archived chats — long-press multi-select with Unarchive / Delete / Mute / Mark read-unread. */
export default function Archived() {
  const { state, setKeepArchived } = useApp();
  // Chat lock: a locked chat that's also archived stays behind Locked chats, never here
  const { locked } = useChatLock();
  const list = useMemo(() => filterChats(withoutLocked(state.chats, locked), { archived: true }), [state.chats, locked]);
  const visibleIds = useMemo(() => list.map((c) => c.id), [list]);
  const sel = useChatSelection({ visibleIds, archived: true });
  const { openPeek, peek } = useProfilePeek();
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const keep = state.keepArchived;

  const note = keep
    ? t('msgScreens.archiveNoteKeep')
    : t('msgScreens.archiveNoteMove');

  return (
    <Screen>
      {sel.bar ?? (
        <Header
          title={t('msgScreens.archived')}
          right={<IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenuOpen(true)} />}
        />
      )}
      <FlatList
        contentContainerStyle={{ flexGrow: 1 }}
        data={list}
        keyExtractor={(c) => c.id}
        ListHeaderComponent={
          list.length ? (
            <Pressable
              onPress={() => setSettingsOpen(true)}
              accessibilityRole="button"
              accessibilityHint={t('msgScreens.opensArchiveSettings')}
              style={{ paddingHorizontal: 24, paddingVertical: 14, alignItems: 'center' }}
            >
              <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 18 }}>
                {note}{' '}
                <AppText variant="caption" color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('msgScreens.archiveSettings')}</AppText>
              </AppText>
            </Pressable>
          ) : undefined
        }
        renderItem={({ item: c }) => (
          <ChatListItem
            chat={c}
            messages={state.messages[c.id]}
            selecting={sel.selecting}
            selected={sel.selected.includes(c.id)}
            onPress={() => sel.onPress(c.id, () => nav.push({ pathname: '/chat/[id]', params: { id: c.id } }))}
            onLongPress={() => sel.onLongPress(c.id)}
            onPhotoPress={() => openPeek(c.id)}
          />
        )}
        ListEmptyComponent={
          <EmptyState icon={Archive} title={t('msgScreens.noArchived')} sub={t('msgScreens.noArchivedSub')} />
        }
        ListFooterComponent={
          list.length ? (
            <FooterNotice icon={Lock} text={t('msgScreens.e2eeFooter')} style={{ paddingTop: 20 }} />
          ) : undefined
        }
        ListFooterComponentStyle={{ paddingBottom: 24 }}
      />
      <BottomInset />

      <PopupMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={[
          { label: t('msgScreens.archiveSettings'), icon: Archive, onPress: () => setSettingsOpen(true) },
          ...(list.length ? [{ label: t('msgScreens.selectChats'), icon: ListChecks, onPress: sel.begin }] : []),
        ]}
      />
      <BottomSheet visible={settingsOpen} onClose={() => setSettingsOpen(false)} title={t('msgScreens.archiveSettings')}>
        <Pressable
          onPress={() => setKeepArchived(!keep)}
          accessibilityRole="switch"
          accessibilityState={{ checked: keep }}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? rgba(colors.text, 0.04) : 'transparent' })}
        >
          <View style={{ flex: 1 }}>
            <AppText style={{ fontFamily: fonts.medium, fontSize: 15.5 }}>{t('msgScreens.keepArchived')}</AppText>
            <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 4, lineHeight: 18 }}>
              {t('msgScreens.keepArchivedSub')}
            </AppText>
          </View>
          <Toggle value={keep} onChange={setKeepArchived} label={t('msgScreens.keepArchived')} />
        </Pressable>
      </BottomSheet>
      {sel.overlays}
      {peek}
    </Screen>
  );
}
