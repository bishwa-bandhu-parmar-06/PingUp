import React, { useCallback, useEffect, useState } from 'react';
import { BackHandler, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import {
  Archive, ArchiveRestore, Bell, BellOff, CheckCheck, EllipsisVertical, Heart, HeartOff, Info, ListChecks, ListPlus, Lock, LogOut, MessageSquareDot, Pin, PinOff, Plus, Trash2, User, X,
  type LucideIcon,
} from 'lucide-react-native';
import type { Chat, ChatId } from '@/data/types';
import { chatListStore } from '@/lib/chatListStore';
import { addChatsToList, chatsToMuteOnAdd, MAX_LISTS } from '@/lib/chatLists';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { selectionState } from '@/store/reducer';
import { colors } from '@/theme';
import { AppText } from './AppText';
import { IconButton } from './IconButton';
import { EnterView, PopOnChange } from './Motion';
import { ConfirmDialog, PopupMenu, type MenuItem } from './Sheets';
import { t } from '@/i18n';

type Dialog = { kind: 'delete' } | { kind: 'exit'; chat: Chat } | null;

/** WhatsApp-style multi-select for a chat list (Chats tab and Archived screen). */
export function useChatSelection({ visibleIds, archived = false }: { visibleIds: ChatId[]; archived?: boolean }) {
  const app = useApp();
  const [mode, setMode] = useState(false);
  const [picked, setPicked] = useState<ChatId[]>([]);
  // drop ids that left this list (deleted / archived elsewhere) without an effect
  const selected = picked.filter((id) => visibleIds.includes(id));

  const exit = useCallback(() => { setMode(false); setPicked([]); }, []);

  useEffect(() => {
    if (!mode) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { exit(); return true; });
    return () => sub.remove();
  }, [mode, exit]);
  // leaving the screen (tab switch / navigation) cancels selection, like WhatsApp
  useFocusEffect(useCallback(() => exit, [exit]));

  const toggle = (id: ChatId) => {
    Haptics.selectionAsync().catch(() => {});
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    setPicked(next);
    if (!next.length) setMode(false);
  };
  const onLongPress = (id: ChatId) => {
    if (mode) { toggle(id); return; }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setMode(true);
    setPicked([id]);
  };
  /** Row tap: toggles in selection mode, otherwise runs `open`. */
  const onPress = (id: ChatId, open: () => void) => (mode ? toggle(id) : open());
  const begin = () => { setMode(true); setPicked([]); };

  const st = selectionState(app.state.chats, selected);
  const [dialog, setDialog] = useState<Dialog>(null);
  const done = () => exit();

  const actions: { icon: LucideIcon; label: string; onPress: () => void; hide?: boolean }[] = [
    {
      icon: st.allPinned ? PinOff : Pin, label: st.allPinned ? t('common.unpin') : t('common.pin'), hide: archived,
      onPress: () => { if (app.pinChats(selected, !st.allPinned)) done(); },
    },
    { icon: Trash2, label: t('common.delete'), onPress: () => setDialog({ kind: 'delete' }) },
    { icon: st.allMuted ? Bell : BellOff, label: st.allMuted ? t('common.unmute') : t('common.mute'), onPress: () => { app.muteChats(selected, !st.allMuted); done(); } },
    {
      icon: archived ? ArchiveRestore : Archive, label: archived ? t('chat.unarchive') : t('chat.archive'),
      onPress: () => { app.archiveChats(selected, !archived); done(); },
    },
  ];

  const single = st.single;
  const menu: MenuItem[] = [
    st.anyUnread
      ? { label: t('chat.markRead'), icon: CheckCheck, onPress: () => { app.markChats(selected, true); done(); } }
      : { label: t('chat.markUnread'), icon: MessageSquareDot, onPress: () => { app.markChats(selected, false); done(); } },
    st.allFavorite
      ? { label: t('chat.removeFavorites'), icon: HeartOff, onPress: () => { app.favoriteChats(selected, false); done(); } }
      : { label: t('chat.addFavorites'), icon: Heart, onPress: () => { app.favoriteChats(selected, true); done(); } },
    { label: t('chat.addToList'), icon: ListPlus, onPress: () => setListMenu(true) },
    { label: t('chat.selectAll'), icon: ListChecks, onPress: () => setPicked(visibleIds) },
    ...(single
      ? [single.type === 'group'
          ? { label: t('chat.groupInfo'), icon: Info, onPress: () => { done(); nav.push({ pathname: '/group-info/[id]', params: { id: single.id } }); } }
          : { label: t('chat.viewContact'), icon: User, onPress: () => { done(); nav.push({ pathname: '/contact-info/[id]', params: { id: single.id } }); } }]
      : []),
    // Chat lock (one chat at a time): asks for the phone's lock / secret code, then hides it in Locked chats
    ...(single && !single.isSelf
      ? [{ label: t('chat.lockChat'), icon: Lock, onPress: () => { done(); nav.push({ pathname: '/chat-unlock', params: { lock: single.id } }); } }]
      : []),
    ...(single && single.type === 'group' && !single.left
      ? [{ label: t('chat.exitGroup'), icon: LogOut, danger: true, onPress: () => setDialog({ kind: 'exit', chat: single }) }]
      : []),
  ];

  const [menuOpen, setMenuOpen] = useState(false);
  const [listMenu, setListMenu] = useState(false);
  const n = selected.length;

  /** "Add to list": the custom lists, then New list (with these chats already picked) */
  const addTo = (listId: string) => {
    const l = chatListStore.find(listId);
    if (!l) return;
    const { list, added } = addChatsToList(l, selected);
    if (!added.length) { app.toast(t('chat.alreadyInList', { count: n, name: l.name })); done(); return; }
    // a muted list stays muted: chats added to it are muted as well
    const mute = chatsToMuteOnAdd(l.chatIds.map((id) => app.state.chats.find((c) => c.id === id)).filter((c): c is Chat => !!c), list.chatIds);
    if (mute.length) app.muteChats(mute, true);
    chatListStore.save(list);
    app.toast(added.length < selected.filter((id) => !l.chatIds.includes(id)).length ? t('chat.addedListFull', { count: added.length, name: l.name }) : t('chat.addedToList', { name: l.name }));
    done();
  };
  const listItems: MenuItem[] = [
    ...chatListStore.get().map((l) => ({ label: l.name, icon: ListPlus, onPress: () => addTo(l.id) })),
    {
      label: t('chat.newList'), icon: Plus,
      onPress: () => {
        if (chatListStore.full) { app.toast(t('chat.maxLists', { max: MAX_LISTS })); return; }
        const ids = selected.join(',');
        done();
        nav.push({ pathname: '/new-list', params: { add: ids } });
      },
    },
  ];
  const groupsToExit = st.activeGroups.length;

  const bar = mode ? (
    <EnterView from={-6}>
      <View
        accessibilityRole="toolbar"
        style={{ height: 58, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border }}
      >
        <IconButton icon={X} label={t('chat.exitSelection')} onPress={exit} />
        <PopOnChange trigger={n} peak={1.15} style={{ flex: 1, marginLeft: 6 }}>
          <AppText variant="title" accessibilityLiveRegion="polite">{t('common.selected', { count: n })}</AppText>
        </PopOnChange>
        {actions.filter((a) => !a.hide).map((a) => (
          <View key={a.label} style={{ opacity: n ? 1 : 0.4 }} pointerEvents={n ? 'auto' : 'none'}>
            <IconButton icon={a.icon} label={a.label} onPress={a.onPress} />
          </View>
        ))}
        <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => (n ? setMenuOpen(true) : setPicked(visibleIds))} />
      </View>
    </EnterView>
  ) : null;

  const overlays = (
    <>
      <PopupMenu visible={menuOpen} onClose={() => setMenuOpen(false)} items={menu} />
      <PopupMenu visible={listMenu} onClose={() => setListMenu(false)} items={listItems} />
      <ConfirmDialog
        visible={dialog?.kind === 'delete'}
        title={t('chat.deleteChatsTitle', { count: n })}
        message={groupsToExit ? t('chat.deleteChatsAlsoExit', { count: groupsToExit }) : t('chat.deleteChatsMessage')}
        confirmLabel={groupsToExit ? t('chat.exitAndDelete') : t('chat.deleteChats', { count: n })}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          st.activeGroups.forEach((g) => app.exitGroup(g.id));
          app.deleteChats(selected);
          setDialog(null);
          done();
        }}
      />
      <ConfirmDialog
        visible={dialog?.kind === 'exit'}
        title={dialog?.kind === 'exit' ? t('chat.exitTitle', { name: dialog.chat.title }) : ''}
        message={t('chat.exitMessage')}
        confirmLabel={t('chat.exitGroup')}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind === 'exit') app.exitGroup(dialog.chat.id);
          setDialog(null);
          done();
        }}
      />
    </>
  );

  return { selecting: mode, selected, onPress, onLongPress, begin, bar, overlays };
}
