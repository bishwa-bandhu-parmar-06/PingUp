import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, FlatList, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Archive, Bell, BellOff, Camera, CheckCheck, Contact, EllipsisVertical, Equal, Heart, ListChecks, ListPlus, Lock, MailQuestion, Megaphone, Pencil, Trash2, MessageCircle, MessageCirclePlus, Pin, Plus, QrCode, Search, Settings, Star, Users, UsersRound } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Badge } from '@/components/Badge';
import { ChatListItem } from '@/components/ChatListItem';
import { useCallDeletions } from '@/lib/callDeletions';
import { hiddenAfterClear, useClearedChats } from '@/lib/clearedChats';
import { callActivity, latestCallByChat, withCallActivity } from '@/lib/chatCallCore';
import { CommunityAvatar } from '@/components/CommunityBits';
import { communityRows, rowAnnouncementIds, type CommunityRow } from '@/lib/communityCore';
import { useCommunities } from '@/lib/communityStore';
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
import { chatPreview, useApp } from '@/store/AppStore';
import { archivedSummary, filterChats, isUnread, sortChats, type ChatFilter } from '@/store/reducer';
import { chatListStore, useListPrefs } from '@/lib/chatListStore';
import { filterOrder, listIdOf, orderFavorites, PRESETS } from '@/lib/chatLists';
import { ListMenu, type ListMenuItem } from '@/components/ListMenu';
import { ConfirmDialog } from '@/components/Sheets';
import { colors, fonts, radii, rgba } from '@/theme';
import { withSystemUi } from '@/lib/appLock';
import { savedNameOf } from '@/data/people';
import { autoAcceptable, requestChats, requestsLabel } from '@/lib/messageRequests';
import { t, type TKey } from '@/i18n';
import { EmptyChatPane } from '@/components/SplitPane';
import { ChatScreen } from '@/app/chat/[id]';
import { splitChat, useSplitChat, useWideLayout } from '@/lib/splitChat';
import { backClosesChat, listPaneWidth, onWidthChange } from '@/lib/splitLayoutCore';

type Filter = ChatFilter | `list:${string}`;
const FILTERS: { key: Filter; label: TKey }[] = [
  { key: 'all', label: 'tabs.filterAll' },
  { key: 'unread', label: 'tabs.filterUnread' },
  { key: 'favorites', label: 'tabs.filterFavorites' },
  { key: 'groups', label: 'tabs.filterGroups' },
];
type Item =
  | { kind: 'label'; key: string; text: string; pin?: boolean }
  | { kind: 'chat'; key: string; chat: Chat }
  | { kind: 'community'; key: string; row: CommunityRow }
  | { kind: 'archived'; key: string }
  | { kind: 'requests'; key: string }
  | { kind: 'locked'; key: string };

/** Chats tab: the list on phones; on wide windows (tablet, unfolded) the list left and the open chat right. */
export default function ChatsTab() {
  const wide = useWideLayout();
  const { width } = useWindowDimensions();
  const open = useSplitChat();
  const focused = useIsFocused();
  const wasWide = useRef(wide);
  // folded with a chat open: it carries on as its own screen
  useEffect(() => {
    if (onWidthChange(wasWide.current, wide, open?.id ?? null) === 'pushChat' && open) {
      splitChat.clear();
      nav.push({ pathname: '/chat/[id]', params: { id: open.id } });
    }
    wasWide.current = wide;
  }, [wide, open]);
  // back closes the open chat first (the chat's own selection / search take back before this)
  useEffect(() => {
    if (!backClosesChat(wide, open?.id ?? null, focused)) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { splitChat.clear(); return true; });
    return () => sub.remove();
  }, [wide, open, focused]);
  if (!wide) return <Chats />;
  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: colors.bg }}>
      <View style={{ width: listPaneWidth(width), borderRightWidth: 1, borderRightColor: colors.border }}>
        <Chats split openId={open?.id} />
      </View>
      <View style={{ flex: 1 }}>
        {open ? <ChatScreen key={`${open.id}.${open.n}`} embedded={{ id: open.id, search: open.search, reminder: open.reminder, onClose: splitChat.clear }} /> : <EmptyChatPane />}
      </View>
    </View>
  );
}

/** 05 · Chats home  ·  FAB → Select contact  ·  long-press multi-select with a contextual action bar */
function Chats({ openId, split }: { openId?: string; split?: boolean }) {
  const { state, toast, markAllRead, muteChats, acceptRequest } = useApp();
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
  // message requests sit behind their own row, not in the list
  const requests = useMemo(() => requestChats(withoutLocked(state.chats, locked), (id) => !!savedNameOf(id), state.blocked), [state.chats, locked, state.blocked]);
  // someone saved in my contacts since: their chat is accepted for me
  const triedAccept = useRef(new Set<string>());
  useEffect(() => {
    if (!state.live) return;
    for (const id of autoAcceptable(state.chats, (u) => !!savedNameOf(u)).filter((x) => !triedAccept.current.has(x)).slice(0, 10)) {
      triedAccept.current.add(id);
      void acceptRequest(id);
    }
  }, [state.chats, state.live]); // eslint-disable-line react-hooks/exhaustive-deps
  // the newest call of each chat, and deleted-call notes: shown as its last line, and they move it up
  const lastCalls = useMemo(() => latestCallByChat(state.callLogs, state.chats), [state.callLogs, state.chats]);
  const callsDeleted = useCallDeletions();
  const cleared = useClearedChats();
  const visibleChats = useMemo(() => {
    const req = new Set(requests.map((c) => c.id));
    // a cleared chat leaves the list until a new message or call
    return withCallActivity(withoutLocked(state.chats, locked).filter((c) => !req.has(c.id)), callActivity(lastCalls, callsDeleted))
      .filter((c) => !hiddenAfterClear(c, cleared[c.id], state.messages[c.id]));
  }, [state.chats, state.messages, locked, requests, lastCalls, callsDeleted, cleared]);
  // communities: one row each; their announcement chats are reached through it
  const myCommunities = useCommunities();
  const commRows = useMemo(() => communityRows(visibleChats, myCommunities), [visibleChats, myCommunities]);
  const unreadCount = visibleChats.filter((c) => isUnread(c) && !c.archived).length;
  const archived = archivedSummary(visibleChats);

  const open = (c: Chat) => (split ? splitChat.select(c.id) : nav.push({ pathname: '/chat/[id]', params: { id: c.id } }));

  const list = useMemo(() => {
    if (activeList) {
      // a list holds its chats wherever they are (archived ones too), in the order set in its Edit (drag ≡)
      const ids = new Set(activeList.chatIds);
      return orderFavorites(sortChats(visibleChats.filter((c) => ids.has(c.id))), activeList.chatIds);
    }
    const viaRow = rowAnnouncementIds(myCommunities);
    const base = filterChats(visibleChats.filter((c) => !viaRow.has(c.id)), { filter: filter as ChatFilter });
    // Favorites › Edit's order
    return filter === 'favorites' ? orderFavorites(base, prefs.favOrder) : base;
  }, [visibleChats, filter, activeList, prefs.favOrder, myCommunities]);
  // (message requests are missing from the list too, but they aren't locked)
  const lockedCount = state.chats.length - withoutLocked(state.chats, locked).length;
  // a secret code can hide this row: typing the code in search opens Locked chats instead
  const showLockedRow = lockedRowVisible(lockedCount, { hasSecretCode: hasSecret, hideRow });
  // Unread: a community shows while its announcements are unread (its chat isn't in the list itself)
  const shownRows = useMemo(() => (filter === 'all' || filter === 'groups' ? commRows
    : filter === 'unread' ? commRows.filter((r) => r.announcement && isUnread(r.announcement) && !r.announcement.archived) : []), [commRows, filter]);
  const nothingFound = !list.length && !shownRows.length;
  const visibleIds = useMemo(() => list.map((c) => c.id), [list]);
  const sel = useChatSelection({ visibleIds });

  const items = useMemo<Item[]>(() => {
    const pinned = list.filter((c) => c.pinned);
    const rest = list.filter((c) => !c.pinned);
    const out: Item[] = [];
    if (filter === 'all' && showLockedRow) out.push({ kind: 'locked', key: 'locked' });
    if (filter === 'all' && requests.length) out.push({ kind: 'requests', key: 'requests' });
    if (filter === 'all' && archived.total > 0) out.push({ kind: 'archived', key: 'archived' });
    shownRows.forEach((r) => out.push({ kind: 'community', key: `community-${r.community.id}`, row: r }));
    if (pinned.length) {
      out.push({ kind: 'label', key: 'l-pinned', text: t('tabs.pinned'), pin: true });
      pinned.forEach((c) => out.push({ kind: 'chat', key: c.id, chat: c }));
    }
    if (rest.length) {
      out.push({ kind: 'label', key: 'l-all', text: pinned.length || filter === 'all' ? t('tabs.allChats') : activeList ? activeList.name : t(FILTERS.find((f) => f.key === filter)?.label ?? 'tabs.filterAll') });
      rest.forEach((c) => out.push({ kind: 'chat', key: c.id, chat: c }));
    }
    return out;
  }, [list, filter, archived.total, activeList, showLockedRow, requests.length, shownRows]);

  /** chats a pill stands for (Favorites / a custom list) — what Mute acts on */
  const chatsOf = (key: string) => {
    if (key === 'favorites') return state.chats.filter((c) => c.favorite).map((c) => c.id);
    const l = lists.find((x) => `list:${x.id}` === key);
    return l ? l.chatIds.filter((id) => state.chats.some((c) => c.id === id)) : [];
  };
  const reorder: ListMenuItem = { key: 'reorder', label: t('tabs.reorderLists'), icon: Equal, dividerBefore: true, onPress: () => nav.push('/reorder-lists') };
  function pillMenuItems(key: string): ListMenuItem[] {
    if (key === 'all') return [{ key: 'manage', label: t('tabs.manageLists'), icon: Contact, onPress: () => nav.push('/manage-lists') }, reorder];
    if (key === 'unread' || key === 'groups') {
      return [{
        key: 'delete', label: t('common.delete'), icon: Trash2, danger: true,
        onPress: () => {
          chatListStore.removeFilter(key);
          if (filter === key) setFilter('all');
          toast(t('tabs.filterRemoved', { name: t(key === 'unread' ? 'tabs.filterUnread' : 'tabs.filterGroups') }));
        },
      }, reorder];
    }
    const ids = chatsOf(key);
    const allMuted = ids.length > 0 && ids.every((id) => state.chats.find((c) => c.id === id)?.muted);
    const mute: ListMenuItem = {
      key: 'mute', label: allMuted ? t('common.unmute') : t('common.mute'), icon: allMuted ? Bell : BellOff,
      onPress: () => (ids.length ? muteChats(ids, !allMuted) : toast(t('tabs.addChatsFirst'))),
    };
    if (key === 'favorites') return [mute, { key: 'edit', label: t('common.edit'), icon: Pencil, onPress: () => nav.push({ pathname: '/new-list', params: { id: 'favorites' } }) }, reorder];
    const id = listIdOf(key)!;
    return [
      mute,
      { key: 'manage', label: t('tabs.manage'), icon: Pencil, onPress: () => nav.push({ pathname: '/list/[id]', params: { id } }) },
      { key: 'delete', label: t('common.delete'), icon: Trash2, danger: true, onPress: () => setConfirmDelete(key) },
      reorder,
    ];
  }

  /** the in-app camera (photo + video); an older build uses the phone's camera app. Then "Send to…". */
  async function openCamera() {
    if (canUseVideo()) return nav.push('/camera');
    const perm = await withSystemUi(() => ImagePicker.requestCameraPermissionsAsync());
    if (!perm.granted) return toast(t('tabs.allowCamera'));
    const r = await withSystemUi(() => ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (!a) return;
    setPendingPhotos(PICK_CHAT, [{ uri: a.uri, width: a.width, height: a.height, mimeType: photoMime(a.mimeType) }]);
    nav.push({ pathname: '/media-preview', params: { chatId: PICK_CHAT } });
  }

  const menu: MenuItem[] = [
    { label: t('tabs.newGroup'), icon: Users, onPress: () => nav.push('/create-group') },
    { label: t('communities.newCommunity'), icon: UsersRound, onPress: () => nav.push('/new-community') },
    { label: t('tabs.newBroadcast'), icon: Megaphone, onPress: () => nav.push('/new-broadcast') },
    { label: t('tabs.broadcastLists'), icon: Megaphone, onPress: () => nav.push('/broadcasts') },
    { label: t('tabs.starredMessages'), icon: Star, onPress: () => nav.push('/starred') },
    { label: t('tabs.selectChats'), icon: ListChecks, onPress: sel.begin },
    { label: t('tabs.markAllRead'), icon: CheckCheck, onPress: () => { markAllRead(); toast(t('tabs.allMarkedRead')); } },
    { label: t('common.settings'), icon: Settings, onPress: () => nav.push('/settings') },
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
            <IconButton icon={QrCode} label={t('tabs.myQr')} onPress={() => nav.push('/profile-qr')} />
            <IconButton icon={Camera} label={t('tabs.camera')} onPress={() => void openCamera()} />
            <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenuOpen(true)} />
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
                  <EmptyState icon={CheckCheck} title={t('tabs.noUnreadTitle')} sub={t('tabs.noUnreadSub')} />
                  <Pressable onPress={() => setFilter('all')} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'center', marginTop: -24, padding: 8 }}>
                    <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('tabs.viewAllChats')}</AppText>
                  </Pressable>
                </View>
              )
                  : filter === 'favorites' ? <EmptyState icon={Heart} title={t('tabs.noFavTitle')} sub={t('tabs.noFavSub')} />
                    : filter === 'groups' ? <EmptyState icon={Users} title={t('tabs.noGroupsTitle')} sub={t('tabs.noGroupsSub')} />
                      : activeList ? <EmptyState icon={ListPlus} title={t('tabs.noChatsInList', { name: activeList.name })} sub={t('tabs.noChatsInListSub')} />
                      : state.live && !state.chatsReady ? null
                      : <EmptyState icon={MessageCircle} title={t('tabs.noChatsTitle')} sub={archived.total ? t('tabs.noChatsArchivedSub') : t('tabs.noChatsStartSub')} />
            ) : null}
            {filter === 'favorites' || activeList ? (
              <View style={{ borderTopWidth: list.length ? 1 : 0, borderTopColor: colors.border, alignItems: 'center', paddingTop: 18 }}>
                <Pressable onPress={() => nav.push({ pathname: '/list/[id]', params: { id: activeList ? activeList.id : 'favorites' } })} accessibilityRole="button" hitSlop={8}>
                  <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{activeList ? (activeList.chatIds.length ? t('tabs.manageList', { name: activeList.name }) : t('tabs.addPeopleOrGroups')) : t('tabs.manageFavorites')}</AppText>
                </Pressable>
              </View>
            ) : null}
            <FooterNotice icon={Lock} text={t('tabs.e2eeFooter')} style={{ paddingTop: 20, paddingBottom: 110 }} />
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
                accessibilityLabel={t('tabs.searchPlaceholder')}
                style={({ pressed }) => ({ height: 46, borderRadius: radii.pill, backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, gap: 10 })}
              >
                <Search size={18} color={colors.textSecondary} />
                <AppText color={colors.textSecondary} style={{ fontSize: 15 }} numberOfLines={1}>{t('tabs.searchPlaceholder')}</AppText>
              </Pressable>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingBottom: 6 }}>
              <Chip label={t('tabs.filterAll')} active={filter === 'all'} onPress={() => setFilter('all')}
                onLongPress={(e) => setPillMenu({ key: 'all', x: e.nativeEvent.pageX, y: e.nativeEvent.pageY + 28 })} />
              {order.map((k) => {
                const l = listIdOf(k) ? lists.find((x) => `list:${x.id}` === k) : undefined;
                const label = l ? l.name : k === 'unread' && unreadCount ? t('tabs.unreadChip', { count: unreadCount }) : PRESETS.find((p) => p.key === k)?.label ?? k;
                return (
                  <Chip
                    key={k}
                    label={label}
                    active={filter === k}
                    onPress={() => setFilter(k as Filter)}
                    onLongPress={(e) => setPillMenu({ key: k, x: e.nativeEvent.pageX, y: e.nativeEvent.pageY + 28 })}
                    accessibilityLabel={t('tabs.chipHint', { label })}
                  />
                );
              })}
              <Chip
                icon={<Plus size={18} color={colors.textSecondary} />}
                accessibilityLabel={t('tabs.createList')}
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
                accessibilityLabel={t('tabs.lockedA11y', { count: lockedCount })}
                accessibilityHint={t('tabs.lockedHint')}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, opacity: sel.selecting ? 0.45 : 1, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}
              >
                <View style={{ width: 52, alignItems: 'center' }}><Lock size={20} color={colors.accentText} /></View>
                <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15 }}>{t('tabs.lockedRow', { count: lockedCount })}</AppText>
              </Pressable>
            );
          if (item.kind === 'requests')
            return (
              <Pressable
                onPress={() => nav.push('/message-requests')}
                disabled={sel.selecting}
                accessibilityRole="button"
                accessibilityLabel={requestsLabel(requests.length)}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, opacity: sel.selecting ? 0.45 : 1, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}
              >
                <View style={{ width: 52, alignItems: 'center' }}><MailQuestion size={20} color={colors.accentText} /></View>
                <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15 }}>{t('tabs.messageRequests')}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>{requests.length}</AppText>
              </Pressable>
            );
          if (item.kind === 'archived')
            return (
              <Pressable
                onPress={() => nav.push('/archived')}
                disabled={sel.selecting}
                accessibilityRole="button"
                accessibilityLabel={archived.unread ? t('tabs.archivedA11yUnread', { count: archived.total, unread: archived.unread }) : t('tabs.archivedA11y', { count: archived.total })}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, opacity: sel.selecting ? 0.45 : 1, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}
              >
                <View style={{ width: 52, alignItems: 'center' }}><Archive size={20} color={colors.accentText} /></View>
                <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15 }}>{t('tabs.archived')}</AppText>
                {archived.unread ? <Badge count={archived.unread} /> : <AppText variant="caption" color={colors.textSecondary}>{archived.total}</AppText>}
              </Pressable>
            );
          if (item.kind === 'community') {
            const { community: cm, announcement: ann, unread } = item.row;
            const said = ann ? chatPreview(ann, state.messages[ann.id]).text : '';
            return (
              <Pressable
                onPress={() => nav.push({ pathname: '/community/[id]', params: { id: cm.id } })}
                disabled={sel.selecting}
                accessibilityRole="button"
                accessibilityLabel={t('communities.rowA11y', { name: cm.name })}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 10, opacity: sel.selecting ? 0.45 : 1, backgroundColor: pressed ? rgba(colors.text, 0.03) : 'transparent' })}
              >
                <CommunityAvatar id={cm.id} name={cm.name} avatarUrl={cm.avatarUrl} size={52} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} numberOfLines={1}>{cm.name}</AppText>
                  <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{said ? `${t('communities.announcements')}: ${said}` : t('communities.groupsCount', { count: cm.groupCount })}</AppText>
                </View>
                {unread ? <Badge count={unread} /> : null}
              </Pressable>
            );
          }
          const c = item.chat;
          return (
            <View style={c.id === openId && !sel.selecting ? { backgroundColor: colors.raised } : undefined}>
            <ChatListItem
              chat={c}
              messages={state.messages[c.id]}
              lastCall={lastCalls.get(c.id)}
              callsDeletedAt={callsDeleted[c.id]}
              selecting={sel.selecting}
              selected={sel.selected.includes(c.id)}
              onPress={() => sel.onPress(c.id, () => open(c))}
              onLongPress={() => sel.onLongPress(c.id)}
              onPhotoPress={() => openPeek(c.id)}
            />
            </View>
          );
        }}
      />

      {/* FAB → Select contact, like WhatsApp; hidden during selection */}
      <View style={{ position: 'absolute', right: 16, bottom: 16, opacity: sel.selecting ? 0 : 1 }} pointerEvents={sel.selecting ? 'none' : 'box-none'}>
        <Fab icon={MessageCirclePlus} label={t('tabs.newChat')} onPress={() => nav.push('/new-chat')} />
      </View>
      <PopupMenu visible={menuOpen} onClose={() => setMenuOpen(false)} items={menu} />
      <ListMenu anchor={pillMenu} items={pillMenu ? pillMenuItems(pillMenu.key) : []} onClose={() => setPillMenu(null)} />
      <ConfirmDialog
        visible={!!confirmDelete}
        title={t('tabs.deleteListTitle', { name: lists.find((l) => `list:${l.id}` === confirmDelete)?.name ?? t('tabs.listFallback') })}
        message={t('tabs.deleteListMsg')}
        confirmLabel={t('common.delete')}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) chatListStore.removeFilter(confirmDelete);
          if (confirmDelete === filter) setFilter('all');
          setConfirmDelete(null);
          toast(t('tabs.listDeleted'));
        }}
      />
      {sel.overlays}
      {peek}
    </Screen>
  );
}
