import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, View } from 'react-native';
import { Archive, Bell, BellOff, Camera, CheckCheck, Contact, EllipsisVertical, Equal, Heart, ListChecks, ListPlus, Lock, Pencil, Trash2, MessageCircle, MessageCirclePlus, Pin, Plus, QrCode, Search, Settings, Star, Users } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Badge } from '@/components/Badge';
import { ChatListItem } from '@/components/ChatListItem';
import { useChatSelection } from '@/components/ChatSelection';
import { Chip, EmptyState, Fab, SectionLabel } from '@/components/Controls';
import { FooterNotice } from '@/components/FooterNotice';
import { IconButton } from '@/components/IconButton';
import { Wordmark } from '@/components/Logo';
import { NetworkStatus } from '@/components/NetworkStatus';
import { useProfilePeek } from '@/components/ProfilePeek';
import { Screen } from '@/components/Screen';
import { PopupMenu, type MenuItem } from '@/components/Sheets';
import type { Chat } from '@/data/types';
import { useChatLock } from '@/lib/chatLock';
import { lockedRowVisible, withoutLocked } from '@/lib/chatLockCore';
import { nav } from '@/lib/nav';
import * as ImagePicker from 'expo-image-picker';
import { photoMime, PICK_CHAT, setPendingPhotos } from '@/lib/pendingMedia';
import { canUseVideo } from '@/lib/videoKit';
import { useApp } from '@/store/AppStore';
import { archivedSummary, filterChats, isUnread, sortChats, type ChatFilter } from '@/store/reducer';
import { chatListStore, useListPrefs } from '@/lib/chatListStore';
import { filterOrder, listIdOf, orderFavorites, PRESETS } from '@/lib/chatLists';
import { ListMenu, type ListMenuItem } from '@/components/ListMenu';
import { ConfirmDialog } from '@/components/Sheets';
import { colors, fonts, radii, rgba } from '@/theme';
import { withSystemUi } from '@/lib/appLock';

type Filter = ChatFilter | `list:${string}`;
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
  { key: 'favorites', label: 'Favorites' },
  { key: 'groups', label: 'Groups' },
];
type Item =
  | { kind: 'label'; key: string; text: string; pin?: boolean }
  | { kind: 'chat'; key: string; chat: Chat }
  | { kind: 'archived'; key: string }
  | { kind: 'locked'; key: string };

/** 05 · Chats home  ·  FAB → Select contact  ·  long-press multi-select with a contextual action bar */
export default function Chats() {
  const { state, toast, markAllRead, muteChats } = useApp();
  const [picked, setFilter] = useState<Filter>('all');
  const prefs = useListPrefs();
  const { locked, hasSecret, hideRow } = useChatLock();
  const lists = prefs.lists;
  const order = useMemo(() => filterOrder(prefs), [prefs]);
  const listId = listIdOf(picked);
  const activeList = listId ? lists.find((l) => l.id === listId) : undefined;
  // a list deleted (or a preset removed) while selected falls back to All
  const filter: Filter = (listId && !activeList) || (picked !== 'all' && !listId && !order.includes(picked)) ? 'all' : picked;
  const [pillMenu, setPillMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const { openPeek, peek } = useProfilePeek();
  const [menuOpen, setMenuOpen] = useState(false);
  // locked chats are hidden everywhere here (list, archive, counts) — they live behind "Locked chats"
  const visibleChats = useMemo(() => withoutLocked(state.chats, locked), [state.chats, locked]);
  const unreadCount = visibleChats.filter((c) => isUnread(c) && !c.archived).length;
  const archived = archivedSummary(visibleChats);

  const open = (c: Chat) => nav.push({ pathname: '/chat/[id]', params: { id: c.id } });

  const list = useMemo(() => {
    if (activeList) {
      // a list holds its chats wherever they are (archived ones too), in the order set in its Edit (drag ≡)
      const ids = new Set(activeList.chatIds);
      return orderFavorites(sortChats(visibleChats.filter((c) => ids.has(c.id))), activeList.chatIds);
    }
    const base = filterChats(visibleChats, { filter: filter as ChatFilter });
    // Favorites › Edit's order
    return filter === 'favorites' ? orderFavorites(base, prefs.favOrder) : base;
  }, [visibleChats, filter, activeList, prefs.favOrder]);
  const lockedCount = state.chats.length - visibleChats.length;
  // a secret code can hide this row: typing the code in search opens Locked chats instead
  const showLockedRow = lockedRowVisible(lockedCount, { hasSecretCode: hasSecret, hideRow });
  const nothingFound = !list.length;
  const visibleIds = useMemo(() => list.map((c) => c.id), [list]);
  const sel = useChatSelection({ visibleIds });

  const items = useMemo<Item[]>(() => {
    const pinned = list.filter((c) => c.pinned);
    const rest = list.filter((c) => !c.pinned);
    const out: Item[] = [];
    if (filter === 'all' && showLockedRow) out.push({ kind: 'locked', key: 'locked' });
    if (filter === 'all' && archived.total > 0) out.push({ kind: 'archived', key: 'archived' });
    if (pinned.length) {
      out.push({ kind: 'label', key: 'l-pinned', text: 'Pinned', pin: true });
      pinned.forEach((c) => out.push({ kind: 'chat', key: c.id, chat: c }));
    }
    if (rest.length) {
      out.push({ kind: 'label', key: 'l-all', text: pinned.length ? 'All chats' : (activeList ? activeList.name : (FILTERS.find((f) => f.key === filter)?.label ?? 'All') + (filter === 'all' ? ' chats' : '')) });
      rest.forEach((c) => out.push({ kind: 'chat', key: c.id, chat: c }));
    }
    return out;
  }, [list, filter, archived.total, activeList, showLockedRow]);

  /** chats a pill stands for (Favorites / a custom list) — what Mute acts on */
  const chatsOf = (key: string) => {
    if (key === 'favorites') return state.chats.filter((c) => c.favorite).map((c) => c.id);
    const l = lists.find((x) => `list:${x.id}` === key);
    return l ? l.chatIds.filter((id) => state.chats.some((c) => c.id === id)) : [];
  };
  const reorder: ListMenuItem = { key: 'reorder', label: 'Reorder lists', icon: Equal, dividerBefore: true, onPress: () => nav.push('/reorder-lists') };
  function pillMenuItems(key: string): ListMenuItem[] {
    if (key === 'all') return [{ key: 'manage', label: 'Manage lists', icon: Contact, onPress: () => nav.push('/manage-lists') }, reorder];
    if (key === 'unread' || key === 'groups') {
      return [{
        key: 'delete', label: 'Delete', icon: Trash2, danger: true,
        onPress: () => {
          chatListStore.removeFilter(key);
          if (filter === key) setFilter('all');
          toast(`${key === 'unread' ? 'Unread' : 'Groups'} removed — add it back from Reorder lists`);
        },
      }, reorder];
    }
    const ids = chatsOf(key);
    const allMuted = ids.length > 0 && ids.every((id) => state.chats.find((c) => c.id === id)?.muted);
    const mute: ListMenuItem = {
      key: 'mute', label: allMuted ? 'Unmute' : 'Mute', icon: allMuted ? Bell : BellOff,
      onPress: () => (ids.length ? muteChats(ids, !allMuted) : toast('Add chats to this list first')),
    };
    if (key === 'favorites') return [mute, { key: 'edit', label: 'Edit', icon: Pencil, onPress: () => nav.push({ pathname: '/new-list', params: { id: 'favorites' } }) }, reorder];
    const id = listIdOf(key)!;
    return [
      mute,
      { key: 'manage', label: 'Manage', icon: Pencil, onPress: () => nav.push({ pathname: '/list/[id]', params: { id } }) },
      { key: 'delete', label: 'Delete', icon: Trash2, danger: true, onPress: () => setConfirmDelete(key) },
      reorder,
    ];
  }

  /** the in-app camera (photo + video); an older build uses the phone's camera app. Then "Send to…". */
  async function openCamera() {
    if (canUseVideo()) return nav.push('/camera');
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return toast('Allow camera access to take a photo');
    const r = await withSystemUi(() => ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (!a) return;
    setPendingPhotos(PICK_CHAT, [{ uri: a.uri, width: a.width, height: a.height, mimeType: photoMime(a.mimeType) }]);
    nav.push({ pathname: '/media-preview', params: { chatId: PICK_CHAT } });
  }

  const menu: MenuItem[] = [
    { label: 'New group', icon: Users, onPress: () => nav.push('/create-group') },
    { label: 'Starred messages', icon: Star, onPress: () => nav.push('/starred') },
    { label: 'Select chats', icon: ListChecks, onPress: sel.begin },
    { label: 'Mark all as read', icon: CheckCheck, onPress: () => { markAllRead(); toast('All chats marked as read'); } },
    { label: 'Settings', icon: Settings, onPress: () => nav.push('/settings') },
  ];

  return (
    <Screen>
      {sel.bar ?? (
        <View style={{ height: 58, paddingLeft: 20, paddingRight: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View>
            <Wordmark size={26} />
            <NetworkStatus />
          </View>
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={QrCode} label="My QR code" onPress={() => nav.push('/profile-qr')} />
            <IconButton icon={Camera} label="Camera" onPress={() => void openCamera()} />
            <IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenuOpen(true)} />
          </View>
        </View>
      )}

      <FlatList
        data={items}
        keyExtractor={(i) => i.key}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ flexGrow: 1 }}
        ListFooterComponentStyle={{ flexGrow: 1 }}
        ListFooterComponent={
          <>
            {nothingFound ? (
              filter === 'unread' ? (
                <View style={{ flexGrow: 1 }}>
                  <EmptyState icon={CheckCheck} title="No unread chats" sub="You’re all caught up." />
                  <Pressable onPress={() => setFilter('all')} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'center', marginTop: -24, padding: 8 }}>
                    <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>View all chats</AppText>
                  </Pressable>
                </View>
              )
                  : filter === 'favorites' ? <EmptyState icon={Heart} title="No favorites yet" sub="Long-press a chat, tap ⋮ and choose Add to favorites." />
                    : filter === 'groups' ? <EmptyState icon={Users} title="No groups yet" sub="Tap ⋮ › New group to start one." />
                      : activeList ? <EmptyState icon={ListPlus} title={`No chats in “${activeList.name}”`} sub="Add people or groups to see their chats here." />
                      : <EmptyState icon={MessageCircle} title="No chats here yet" sub={archived.total ? 'Your other chats are in Archived.' : 'Tap the + button to start one.'} />
            ) : null}
            {filter === 'favorites' || activeList ? (
              <View style={{ borderTopWidth: list.length ? 1 : 0, borderTopColor: colors.border, alignItems: 'center', paddingTop: 18 }}>
                <Pressable onPress={() => nav.push({ pathname: '/list/[id]', params: { id: activeList ? activeList.id : 'favorites' } })} accessibilityRole="button" hitSlop={8}>
                  <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{activeList ? (activeList.chatIds.length ? `Manage ${activeList.name}` : 'Add people or groups') : 'Manage Favorites'}</AppText>
                </Pressable>
              </View>
            ) : null}
            <FooterNotice icon={Lock} text="Personal messages are end-to-end encrypted" style={{ paddingTop: 20, paddingBottom: 110 }} />
          </>
        }
        ListHeaderComponent={
          <View>
            <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
              {/* WhatsApp: tapping the box opens the full-screen search (filters, contacts, messages) */}
              <Pressable
                onPress={() => nav.push('/search')}
                disabled={sel.selecting}
                accessibilityRole="search"
                accessibilityLabel="Search chats, contacts and messages"
                style={({ pressed }) => ({ height: 46, borderRadius: radii.pill, backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, gap: 10 })}
              >
                <Search size={18} color={colors.textSecondary} />
                <AppText color={colors.textSecondary} style={{ fontSize: 15 }} numberOfLines={1}>Search chats, contacts and messages</AppText>
              </Pressable>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingBottom: 6 }}>
              <Chip label="All" active={filter === 'all'} onPress={() => setFilter('all')}
                onLongPress={(e) => setPillMenu({ key: 'all', x: e.nativeEvent.pageX, y: e.nativeEvent.pageY + 28 })} />
              {order.map((k) => {
                const l = listIdOf(k) ? lists.find((x) => `list:${x.id}` === k) : undefined;
                const label = l ? l.name : k === 'unread' && unreadCount ? `Unread ${unreadCount}` : PRESETS.find((p) => p.key === k)?.label ?? k;
                return (
                  <Chip
                    key={k}
                    label={label}
                    active={filter === k}
                    onPress={() => setFilter(k as Filter)}
                    onLongPress={(e) => setPillMenu({ key: k, x: e.nativeEvent.pageX, y: e.nativeEvent.pageY + 28 })}
                    accessibilityLabel={`${label}. Long-press for options`}
                  />
                );
              })}
              <Chip
                icon={<Plus size={18} color={colors.textSecondary} />}
                accessibilityLabel="Create a new list"
                onPress={() => nav.push('/new-list')}
              />
            </ScrollView>
          </View>
        }
        renderItem={({ item }) => {
          if (item.kind === 'label') return <SectionLabel icon={item.pin ? <Pin size={13} color={colors.textSecondary} /> : filter === 'favorites' ? <Heart size={13} color={colors.textSecondary} /> : undefined}>{item.text}</SectionLabel>;
          if (item.kind === 'locked')
            return (
              <Pressable
                onPress={() => nav.push({ pathname: '/chat-unlock', params: { then: 'locked' } })}
                disabled={sel.selecting}
                accessibilityRole="button"
                accessibilityLabel={`Locked chats, ${lockedCount}`}
                accessibilityHint="Asks for your fingerprint, screen lock or secret code"
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, opacity: sel.selecting ? 0.45 : 1, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}
              >
                <View style={{ width: 52, alignItems: 'center' }}><Lock size={20} color={colors.accentText} /></View>
                <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15 }}>Locked chats ({lockedCount})</AppText>
              </Pressable>
            );
          if (item.kind === 'archived')
            return (
              <Pressable
                onPress={() => nav.push('/archived')}
                disabled={sel.selecting}
                accessibilityRole="button"
                accessibilityLabel={`Archived, ${archived.total} chats${archived.unread ? `, ${archived.unread} unread` : ''}`}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, opacity: sel.selecting ? 0.45 : 1, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}
              >
                <View style={{ width: 52, alignItems: 'center' }}><Archive size={20} color={colors.accentText} /></View>
                <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15 }}>Archived</AppText>
                {archived.unread ? <Badge count={archived.unread} /> : <AppText variant="caption" color={colors.textSecondary}>{archived.total}</AppText>}
              </Pressable>
            );
          const c = item.chat;
          return (
            <ChatListItem
              chat={c}
              messages={state.messages[c.id]}
              selecting={sel.selecting}
              selected={sel.selected.includes(c.id)}
              onPress={() => sel.onPress(c.id, () => open(c))}
              onLongPress={() => sel.onLongPress(c.id)}
              onPhotoPress={() => openPeek(c.id)}
            />
          );
        }}
      />

      {/* FAB → Select contact, like WhatsApp; hidden during selection */}
      <View style={{ position: 'absolute', right: 16, bottom: 16, opacity: sel.selecting ? 0 : 1 }} pointerEvents={sel.selecting ? 'none' : 'box-none'}>
        <Fab icon={MessageCirclePlus} label="New chat" onPress={() => nav.push('/new-chat')} />
      </View>
      <PopupMenu visible={menuOpen} onClose={() => setMenuOpen(false)} items={menu} />
      <ListMenu anchor={pillMenu} items={pillMenu ? pillMenuItems(pillMenu.key) : []} onClose={() => setPillMenu(null)} />
      <ConfirmDialog
        visible={!!confirmDelete}
        title={`Delete “${lists.find((l) => `list:${l.id}` === confirmDelete)?.name ?? 'list'}”?`}
        message="The list is removed from your Chats tab. The chats in it aren’t deleted."
        confirmLabel="Delete"
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) chatListStore.removeFilter(confirmDelete);
          if (confirmDelete === filter) setFilter('all');
          setConfirmDelete(null);
          toast('List deleted');
        }}
      />
      {sel.overlays}
      {peek}
    </Screen>
  );
}
