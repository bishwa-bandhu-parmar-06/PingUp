import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import {
  Ban, Bell, BellOff, BookUser, CircleMinus, Contact, EllipsisVertical, Flag, Heart, HeartOff, ListPlus, Lock, LogOut, Pencil,
  QrCode, Search, Settings, Share2, Timer, UserCheck, UserPlus, Users, UsersRound, Video, Phone, Camera, Image as GalleryIcon, Trash2, X, type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { MediaVisibilitySheet, useMediaVisibilityLabel } from '@/components/MediaVisibilitySheet';
import { ReportSheet, type ReportTarget } from '@/components/ReportSheet';
import { BottomInset, Screen } from '@/components/Screen';
import { groupSizeText, membersHidden } from '@/components/screenLogic';
import { BottomSheet, ConfirmDialog, PopupMenu } from '@/components/Sheets';
import { MuteChatDialog } from '@/components/MuteChatDialog';
import { mutedLabel } from '@/lib/muteUntil';
import { nowMs } from '@/lib/time';
import { getPerson } from '@/data/people';
import { startCall } from '@/lib/calls';
import { chatLock, useChatLock, useLockHold } from '@/lib/chatLock';
import { chatListStore, useChatLists } from '@/lib/chatListStore';
import { allowed, disappearingLabel, MEMBER_CHANGE } from '@/lib/groupDraft';
import { canLabel, canRemove, isStaff, roleBadge, roleOf } from '@/lib/groupRoles';
import { nav } from '@/lib/nav';
import { useChatExport } from '@/lib/useChatExport';
import { useContacts } from '@/lib/useContacts';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { colors, fonts } from '@/theme';
import { clockTime, compareText, mediumDate, t } from '@/i18n';

const fmtCreated = (ms?: number) => {
  if (!ms) return '';
  const d = new Date(ms);
  const time = clockTime(ms);
  const today = new Date();
  const y = new Date(today.getTime() - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  return same(d, today) ? t('groups.atToday', { time }) : same(d, y) ? t('groups.atYesterday', { time }) : t('groups.atDate', { date: mediumDate(ms), time });
};

/** WhatsApp group info: header, actions, Members / Settings tabs, and every group control. */
export default function GroupInfo() {
  const id = safeId(useLocalSearchParams<{ id: string }>().id) ?? '';
  const app = useApp();
  const { state, toast, muteChat, muteChats, openChatWith, exitGroup, groupAction, favoriteChats, clearChat, setGroupIcon } = app;
  const contacts = useContacts();
  const { exportChat, exporting } = useChatExport();
  const lists = useChatLists();
  const [tab, setTab] = useState<'members' | 'settings'>('members');
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | 'exit' | 'clear' | { remove: string }>(null);
  /** Notifications off → 8 hours / 1 week / Always */
  const [muteAsk, setMuteAsk] = useState(false);
  const [keepStarred, setKeepStarred] = useState(true);
  const [member, setMember] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | 'icon' | 'changes' | 'contacts' | 'requests' | 'lists' | 'encryption' | 'media'>(null);
  const [report, setReport] = useState<ReportTarget | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [find, setFind] = useState('');
  const chat = state.chats.find((c) => c.id === id);
  const mediaLabel = useMediaVisibilityLabel(chat?.id ?? '');
  const lockState = useChatLock();
  const groupLocked = !!chat && lockState.locked.has(chat.id);
  // same gate as the chat: a link to a locked group's info asks first (and waits for the locked list)
  const lockKnown = chatLock.known(app.callControls.myId, app.state.live);
  const mustUnlock = groupLocked && !lockState.unlocked;
  useEffect(() => {
    if (chat && mustUnlock) nav.replace({ pathname: '/chat-unlock', params: { then: chat.id } });
  }, [chat, mustUnlock]);
  useLockHold(groupLocked && lockState.unlocked, () => {});
  // turning Chat lock on or off asks for the phone's lock (or the secret code) first
  const toggleGroupLock = (on: boolean) => { if (chat) nav.push({ pathname: '/chat-unlock', params: on ? { lock: chat.id } : { unlock: chat.id } }); };

  const saved = useMemo(() => new Set((contacts.book?.onPingUp ?? []).map((r) => r.user.id)), [contacts.book]);
  if (!lockKnown || mustUnlock) return <Screen>{null}</Screen>;
  if (!chat) return <Screen><Header title={t('common.group')} /><EmptyState title={t('groups.notFound')} sub={t('groups.notFoundSub')} /></Screen>;

  const iAmAdmin = !!chat.adminIds?.includes('me') && !chat.left;
  const active = !chat.left;
  const noList = membersHidden(chat);
  // a community's announcement group is run from Community info
  const ann = !!chat.announcement;
  const canEdit = active && !ann && allowed(chat.adminOnlyEdit, iAmAdmin);
  const canAdd = active && !ann && allowed(chat.adminOnlyAdd, iAmAdmin);
  const canShare = active && !!chat.inviteLink && allowed(chat.adminOnlyInvite, iAmAdmin);
  const isAdmin = (m: string) => !!chat.adminIds?.includes(m);
  const roleIn = (m: string) => roleOf(chat, m);
  const myRole = active ? roleIn('me') : 'member';
  const iAmStaff = isStaff(myRole);
  const rank = (m: string) => ({ admin: 2, moderator: 1, member: 0 })[roleIn(m)];
  const tags = chat.memberTags ?? {};
  const requests = chat.joinRequests ?? [];
  const messages = state.messages[chat.id] ?? [];
  const changes = messages.filter((m) => m.kind === 'system' && MEMBER_CHANGE.test(m.text ?? '')).slice().reverse();
  const notSaved = chat.memberIds.filter((m) => m !== 'me' && !saved.has(m));

  // You first, then admins, then everyone else by name
  const members = [...chat.memberIds]
    .sort((a, b) => (a === 'me' ? -1 : b === 'me' ? 1 : rank(b) - rank(a) || compareText(getPerson(a).name, getPerson(b).name)))
    .filter((m) => {
      const term = find.trim().toLowerCase();
      if (!term) return true;
      const p = getPerson(m);
      return (m === 'me' ? t('common.you').toLowerCase() : p.name.toLowerCase()).includes(term) || (tags[m] ?? '').toLowerCase().includes(term);
    });

  const run = async <T,>(fn: Parameters<typeof groupAction<T>>[0], ok?: string) => {
    const r = await groupAction(fn);
    if (r !== null && ok) toast(ok);
    return r;
  };
  const editField = (field: 'name' | 'description' | 'tag', user = 'me') => {
    if (field !== 'tag' && !canEdit) return toast(t('groups.onlyAdminsEditInfo'));
    if (field === 'tag' && !(active && canLabel(chat, user))) return toast(active ? t('groups.labelsAdminOnly') : t('groups.noLongerIn'));
    nav.push({ pathname: '/group-edit', params: { id: chat.id, field, ...(user !== 'me' ? { user } : {}) } });
  };
  const pickIcon = async (from: 'camera' | 'gallery') => {
    setSheet(null);
    if (from === 'camera' && !(await withSystemUi(() => ImagePicker.requestCameraPermissionsAsync())).granted) return toast(t('groups.allowCameraIcon'));
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 };
    const r = await withSystemUi(() => (from === 'camera' ? ImagePicker.launchCameraAsync(opts) : ImagePicker.launchImageLibraryAsync(opts))).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (a && (await setGroupIcon(chat.id, a.uri, { width: a.width, height: a.height }))) toast(t('groups.iconUpdated'));
  };
  const openChat = (m: string) => void openChatWith(m).then((cid) => { if (cid) nav.push({ pathname: '/chat/[id]', params: { id: cid } }); });
  const share = () => (canShare ? nav.push({ pathname: '/group-qr', params: { id: chat.id } }) : toast(chat.left ? t('groups.noLongerIn') : t('groups.onlyAdminsShare')));

  // a group I left can't be called; Search looks inside this group's chat (not the global search)
  const notMember = () => toast(t('groups.noLongerIn'));
  const actions: { label: string; icon: LucideIcon; onPress: () => void; disabled?: boolean }[] = [
    { label: t('groups.audio'), icon: Phone, onPress: () => (chat.left ? notMember() : startCall(chat.avatarId, 'voice')), disabled: !!chat.left },
    { label: t('common.video'), icon: Video, onPress: () => (chat.left ? notMember() : startCall(chat.avatarId, 'video')), disabled: !!chat.left },
    { label: t('common.share'), icon: Share2, onPress: share, disabled: !canShare },
    { label: t('common.search'), icon: Search, onPress: () => nav.push({ pathname: '/chat/[id]', params: { id: chat.id, search: '1' } }) },
  ];

  const pm = member ? getPerson(member) : null;
  const memberActions = member
    ? [
        { label: t('groups.messageName', { name: pm!.name }), onPress: () => openChat(member) },
        ...(iAmAdmin && !ann
          ? [
              isAdmin(member)
                ? { label: t('groups.dismissAdmin'), onPress: () => void run((l) => l.setGroupAdmin(chat.id, member, false), t('groups.noLongerAdmin', { name: pm!.name })) }
                : { label: t('groups.makeAdmin'), onPress: () => void run((l) => l.setGroupAdmin(chat.id, member, true), t('groups.nowAdmin', { name: pm!.name })) },
              ...(isAdmin(member) ? [] : roleIn(member) === 'moderator'
                ? [{ label: t('groups.dismissMod'), onPress: () => void run((l) => l.setGroupRole(chat.id, member, 'member'), t('groups.noLongerMod', { name: pm!.name })) }]
                : [{ label: t('groups.makeMod'), onPress: () => void run((l) => l.setGroupRole(chat.id, member, 'moderator'), t('groups.nowMod', { name: pm!.name })) }]),
              { label: tags[member] ? t('groups.editLabel') : t('groups.addLabel'), onPress: () => editField('tag', member) },
            ]
          : []),
        ...(!ann && canRemove(myRole, roleIn(member)) ? [{ label: t('groups.removeName', { name: pm!.name }), danger: true, onPress: () => setConfirm({ remove: member }) }] : []),
        ...(!saved.has(member) ? [{ label: t('groups.addToContacts'), onPress: () => nav.push({ pathname: '/new-contact', params: { name: pm!.name } }) }] : []),
      ]
    : [];

  const memberRow = (m: string) => {
      const p = getPerson(m);
      const me = m === 'me';
      return (
        <Pressable
          onPress={me ? () => editField('tag') : () => setMember(m)}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? colors.pressed : 'transparent' })}
          accessibilityRole="button"
        >
          <Avatar id={m} size={50} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontSize: 16.5 }} numberOfLines={1}>{me ? t('common.you') : p.name}</AppText>
            {me ? (
              tags.me ? <AppText variant="caption" color={colors.textSecondary}>{active && canLabel(chat, 'me') ? t('groups.tagTapToChange', { tag: tags.me }) : tags.me}</AppText>
                : active && canLabel(chat, 'me') ? <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold, fontSize: 14 }}>{t('groups.addLabel')}</AppText> : null
            ) : p.about ? (
              <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{p.about}</AppText>
            ) : null}
          </View>
          <View style={{ alignItems: 'flex-end', gap: 4 }}>
            {roleBadge(roleIn(m)) ? (
              <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.accentTint }}>
                <AppText style={{ fontSize: 12 }} color={colors.accentText}>{roleIn(m) === 'admin' ? t('groups.groupAdmin') : t('groups.moderator')}</AppText>
              </View>
            ) : null}
            {!me && tags[m] ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} style={{ maxWidth: 110 }}>{tags[m]}</AppText> : null}
          </View>
        </Pressable>
      );
  };

  return (
    <Screen>
      <Header
        flat
        right={
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={QrCode} label={t('groups.groupQr')} onPress={share} />
            <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenuOpen(true)} />
          </View>
        }
      />
      <PopupMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={[
          ...(canAdd ? [{ label: t('groups.addMembers'), icon: UserPlus, onPress: () => nav.push({ pathname: '/create-group', params: { add: chat.id } }) }] : []),
          ...(canEdit ? [{ label: t('groups.changeName'), icon: Pencil, onPress: () => editField('name') }] : []),
          { label: t('groups.permissions'), icon: Settings, onPress: () => nav.push({ pathname: '/group-permissions', params: { id: chat.id } }) },
          ...(canShare ? [{ label: t('groups.inviteViaLink'), icon: QrCode, onPress: share }] : []),
        ]}
      />

      {/* only the members near the screen are drawn (big groups on small phones) */}
      <FlatList
        data={tab === 'members' && !noList ? members : NO_MEMBERS}
        keyExtractor={(m) => m}
        renderItem={({ item }) => memberRow(item)}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={(
        <>
        <View style={{ alignItems: 'center', paddingHorizontal: 24 }}>
          <Pressable onPress={() => (canEdit ? setSheet('icon') : undefined)} accessibilityRole={canEdit ? 'button' : undefined} accessibilityLabel={canEdit ? t('groups.changeIcon') : undefined}>
            <Avatar id={chat.avatarId} size={128} />
          </Pressable>
          <Pressable onPress={() => editField('name')} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16 }} accessibilityRole="button" accessibilityLabel={t('groups.groupNameA11y', { name: chat.title })}>
            <AppText variant="h2" style={{ textAlign: 'center', flexShrink: 1 }} numberOfLines={2}>{chat.title}</AppText>
            {canEdit ? <Pencil size={20} color={colors.textSecondary} /> : null}
          </Pressable>
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 4, fontSize: 14 }}>{groupSizeText(chat)}</AppText>
          {chat.description ? (
            <Pressable accessibilityRole="button" onPress={() => editField('description')} style={{ marginTop: 10 }}>
              <AppText style={{ textAlign: 'center', fontSize: 15 }} numberOfLines={4}>{chat.description}</AppText>
            </Pressable>
          ) : canEdit ? (
            <Pressable onPress={() => editField('description')} style={{ marginTop: 10 }} accessibilityRole="button">
              <AppText color={colors.accentText} style={{ fontSize: 16 }}>{t('groups.addDescription')}</AppText>
            </Pressable>
          ) : null}
        </View>

        {chat.communityId && active ? (
          <Pressable
            onPress={() => nav.push({ pathname: '/community/[id]', params: { id: chat.communityId! } })}
            accessibilityRole="button"
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 16, marginHorizontal: 16, padding: 12, borderRadius: 14, backgroundColor: pressed ? colors.raised : colors.surface })}
          >
            <UsersRound size={20} color={colors.accentText} />
            <AppText style={{ flex: 1, fontSize: 15 }} numberOfLines={2}>
              {ann ? t('communities.announcementsOf', { name: chat.communityName ?? chat.title }) : t('communities.partOf', { name: chat.communityName ?? t('communities.community') })}
            </AppText>
          </Pressable>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, marginTop: 20 }}>
          {actions.map((a) => (
            <Pressable key={a.label} onPress={a.onPress} accessibilityRole="button" accessibilityLabel={a.label} accessibilityState={{ disabled: !!a.disabled }} style={{ flex: 1, alignItems: 'center', gap: 6, opacity: a.disabled ? 0.45 : 1 }}>
              {({ pressed }) => (
                <>
                  <View style={{ width: '100%', height: 56, borderRadius: 28, backgroundColor: pressed ? colors.raised : colors.surface, alignItems: 'center', justifyContent: 'center' }}>
                    <a.icon size={22} color={colors.text} />
                  </View>
                  <AppText style={{ fontSize: 13 }}>{a.label}</AppText>
                </>
              )}
            </Pressable>
          ))}
        </View>

        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 40, marginTop: 22, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          {(['members', 'settings'] as const).map((k) => (
            <Pressable key={k} onPress={() => setTab(k)} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} style={{ paddingVertical: 12, alignItems: 'center' }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={tab === k ? colors.text : colors.textSecondary}>{k === 'members' ? t('groups.members') : t('common.settings')}</AppText>
              <View style={{ position: 'absolute', bottom: -1, left: -6, right: -6, height: 3, borderRadius: 2, backgroundColor: tab === k ? colors.accentText : 'transparent' }} />
            </Pressable>
          ))}
        </View>

        {tab === 'members' && noList ? (
          <AppText color={colors.textSecondary} style={{ textAlign: 'center', paddingHorizontal: 32, paddingTop: 24, paddingBottom: 8 }}>{t('groups.membersHiddenLeft')}</AppText>
        ) : tab === 'members' ? (
          <View style={{ paddingTop: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 6 }}>
              {findOpen ? (
                <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, borderRadius: 21, backgroundColor: colors.surface, paddingHorizontal: 14 }}>
                  <Search size={18} color={colors.textSecondary} />
                  <TextInput value={find} onChangeText={setFind} autoFocus placeholder={t('groups.searchMembers')} placeholderTextColor={colors.textTertiary} style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15 }} />
                  <Pressable accessibilityRole="button" onPress={() => { setFind(''); setFindOpen(false); }} hitSlop={8} accessibilityLabel={t('misc.closeSearch')}><X size={18} color={colors.textSecondary} /></Pressable>
                </View>
              ) : (
                <>
                  <AppText color={colors.textSecondary} style={{ flex: 1, fontFamily: fonts.medium }}>{t('groups.memberCount', { count: chat.memberIds.length })}</AppText>
                  <IconButton icon={Search} label={t('groups.searchMembers')} size={20} color={colors.textSecondary} onPress={() => setFindOpen(true)} />
                </>
              )}
            </View>

            {canAdd ? <ActionRow icon={UserPlus} label={t('groups.addMembers')} onPress={() => nav.push({ pathname: '/create-group', params: { add: chat.id } })} /> : null}
            {active && notSaved.length ? <ActionRow icon={BookUser} label={t('groups.addMembersToContacts')} onPress={() => setSheet('contacts')} /> : null}
            {iAmStaff && (chat.approvalRequired || requests.length) ? (
              <ActionRow icon={UserCheck} label={requests.length ? t('groups.pendingRequestsN', { count: requests.length }) : t('groups.pendingRequests')} onPress={() => setSheet('requests')} />
            ) : null}

          </View>
        ) : null}
        </>
        )}
        ListFooterComponent={(
        <>
        {tab === 'members' ? (
          <View>
            <Pressable onPress={() => setSheet('changes')} style={{ alignItems: 'center', paddingVertical: 16 }} accessibilityRole="button">
              <AppText color={colors.accentText} style={{ fontSize: 16 }}>{t('groups.viewMemberChanges')}</AppText>
            </Pressable>
          </View>
        ) : null}

        {tab === 'settings' ? (
        <>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4, fontSize: 14 }}>{t('common.settings')}</AppText>
        <SetRow icon={Settings} title={t('groups.permissions')} onPress={() => nav.push({ pathname: '/group-permissions', params: { id: chat.id } })} />
        <SetRow icon={chat.muted ? BellOff : Bell} title={t('groups.notifications')} sub={mutedLabel(chat, nowMs()) ?? t('groups.notifAll')}
          right={<Toggle value={!chat.muted} onChange={() => (chat.muted ? muteChats([chat.id], false) : setMuteAsk(true))} label={t('groups.notifications')} />}
          onPress={() => (chat.muted ? muteChats([chat.id], false) : setMuteAsk(true))} />
        <SetRow icon={Contact} title={t('groups.mediaVisibility')} sub={mediaLabel} onPress={() => setSheet('media')} />
        <Divider />
        <SetRow icon={Lock} title={t('groups.encryption')} sub={t('groups.encryptionSub')} onPress={() => setSheet('encryption')} />
        <SetRow icon={Timer} title={t('groups.disappearing')} sub={disappearingLabel(chat.disappearingSeconds)} onPress={() => nav.push({ pathname: '/disappearing', params: { chatId: chat.id } })} />
        <SetRow icon={Lock} title={t('groups.chatLock')} sub={t('groups.chatLockSub')}
          right={<Toggle value={groupLocked} onChange={toggleGroupLock} label={t('groups.chatLock')} />} onPress={() => toggleGroupLock(!groupLocked)} />
        <Divider />
        {noList ? null : <ActionRow icon={Users} label={t('groups.similarGroup')} sub={t('groups.similarGroupSub')} onPress={() => nav.push({ pathname: '/create-group', params: { similar: chat.id } })} />}
        <Divider />
        <SetRow icon={chat.favorite ? HeartOff : Heart} title={chat.favorite ? t('groups.removeFav') : t('groups.addFav')} onPress={() => { favoriteChats([chat.id], !chat.favorite); toast(chat.favorite ? t('groups.removedFav') : t('groups.addedFav')); }} />
        <SetRow icon={ListPlus} title={t('groups.addToList')} onPress={() => (lists.length ? setSheet('lists') : nav.push({ pathname: '/new-list', params: { add: chat.id } }))} />
        <SetRow icon={Share2} title={t('groups.exportChat')} sub={exporting ? t('groups.preparing') : t('groups.exportSub')} onPress={() => void exportChat(chat)} />
        <SetRow icon={CircleMinus} title={t('groups.clearChat')} danger onPress={() => setConfirm('clear')} />
        </>
        ) : null}
        <Divider />
        {active && ann && chat.communityId ? <SetRow icon={LogOut} title={t('communities.exit')} danger onPress={() => nav.push({ pathname: '/community-info/[id]', params: { id: chat.communityId! } })} />
          : active ? <SetRow icon={LogOut} title={t('groups.exitGroup')} danger onPress={() => setConfirm('exit')} /> : <SetRow icon={Ban} title={t('groups.noLongerMember')} sub={t('groups.noLongerMemberSub')} />}
        <SetRow icon={Flag} title={t('groups.reportGroup')} danger onPress={() => setReport({ type: 'group', chatId: chat.id, name: chat.title, messages })} />
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingVertical: 14, fontSize: 13.5 }}>
          {(() => {
            const name = chat.createdBy === 'me' ? t('common.you') : getPerson(chat.createdBy ?? '').name;
            const when = chat.createdAtMs ? fmtCreated(chat.createdAtMs) : chat.createdOn;
            return when ? t('groups.createdByAt', { name, when }) : t('groups.createdBy', { name });
          })()}
        </AppText>
        <BottomInset extra={24} />
        </>
        )}
      />

      <PopupMenu visible={!!member} onClose={() => setMember(null)} items={memberActions} />

      <MuteChatDialog visible={muteAsk} onPick={(until) => { setMuteAsk(false); muteChat(chat.id, until); }} onCancel={() => setMuteAsk(false)} />
      <ConfirmDialog
        visible={confirm === 'exit'}
        title={t('groups.exitTitle', { name: chat.title })}
        message={t('groups.exitMsg')}
        confirmLabel={t('groups.exitGroup')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { exitGroup(chat.id); setConfirm(null); }}
      />
      <ConfirmDialog
        visible={confirm === 'clear'}
        title={t('groups.clearTitle')}
        confirmLabel={t('groups.clearChat')}
        option={{ label: t('groups.keepStarred'), value: keepStarred, onChange: setKeepStarred }}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { clearChat(chat.id, keepStarred); setConfirm(null); }}
      />
      <ConfirmDialog
        visible={typeof confirm === 'object' && !!confirm}
        title={confirm && typeof confirm === 'object' ? t('groups.removeTitle', { name: getPerson(confirm.remove).name, group: chat.title }) : ''}
        confirmLabel={t('common.remove')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const who = confirm && typeof confirm === 'object' ? confirm.remove : '';
          setConfirm(null);
          if (who) void run((l) => l.removeGroupMember(chat.id, who), t('groups.removedName', { name: getPerson(who).name }));
        }}
      />

      <BottomSheet visible={sheet === 'icon'} onClose={() => setSheet(null)} title={t('groups.groupIcon')}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 12 }}>
          <SheetChoice label={t('groups.camera')} icon={Camera} onPress={() => void pickIcon('camera')} />
          <SheetChoice label={t('groups.gallery')} icon={GalleryIcon} onPress={() => void pickIcon('gallery')} />
          {getPerson(chat.avatarId).avatarUrl ? (
            <SheetChoice label={t('common.remove')} icon={Trash2} danger onPress={() => { setSheet(null); void run((l) => l.updateGroup(chat.id, { avatarUrl: null }), t('groups.iconRemoved')); }} />
          ) : null}
        </View>
      </BottomSheet>


      <MediaVisibilitySheet chatId={chat.id} visible={sheet === 'media'} onClose={() => setSheet(null)} />
      <BottomSheet visible={sheet === 'encryption'} onClose={() => setSheet(null)} title={t('groups.encryption')}>
        <AppText style={{ paddingHorizontal: 20, paddingBottom: 16, lineHeight: 21 }}>
          {t('groups.encryptionBody')}
        </AppText>
      </BottomSheet>

      <BottomSheet visible={sheet === 'changes'} onClose={() => setSheet(null)} title={t('groups.memberChanges')}>
        <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 12, gap: 12 }}>
          {changes.length ? changes.map((m) => (
            <View key={m.id}>
              <AppText>{m.senderId === 'me' ? t('common.you') : m.senderId && m.senderId !== 'system' ? getPerson(m.senderId).name : ''} {m.text}</AppText>
              {m.dayLabel ? <AppText variant="caption" color={colors.textSecondary}>{m.dayLabel}</AppText> : null}
            </View>
          )) : <AppText color={colors.textSecondary}>{t('groups.noMemberChanges')}</AppText>}
        </ScrollView>
      </BottomSheet>

      <BottomSheet visible={sheet === 'contacts'} onClose={() => setSheet(null)} title={t('groups.addMembersToContacts')}>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingBottom: 8 }}>
          {notSaved.map((m) => (
            <Pressable accessibilityRole="button" key={m} onPress={() => { setSheet(null); nav.push({ pathname: '/new-contact', params: { name: getPerson(m).name } }); }} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? colors.raised : 'transparent' })}>
              <Avatar id={m} size={42} />
              <AppText style={{ flex: 1 }} numberOfLines={1}>{getPerson(m).name}</AppText>
              <UserPlus size={20} color={colors.accentText} />
            </Pressable>
          ))}
        </ScrollView>
      </BottomSheet>

      <BottomSheet visible={sheet === 'requests'} onClose={() => setSheet(null)} title={t('groups.pendingRequests')}>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingBottom: 8 }}>
          {requests.length ? requests.map((r) => (
            <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 10 }}>
              <Avatar id={r.id} size={42} />
              <AppText style={{ flex: 1 }} numberOfLines={1}>{getPerson(r.id).name}</AppText>
              <Pressable accessibilityRole="button" onPress={() => void run((l) => l.answerJoinRequest(chat.id, r.id, false), t('groups.requestDeclined'))} hitSlop={6} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
                <AppText color={colors.textSecondary}>{t('groups.decline')}</AppText>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => void run((l) => l.answerJoinRequest(chat.id, r.id, true), t('groups.joinedName', { name: getPerson(r.id).name }))} style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, backgroundColor: colors.accent }}>
                <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>{t('groups.approve')}</AppText>
              </Pressable>
            </View>
          )) : <AppText color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingBottom: 12 }}>{t('groups.noOneWaiting')}</AppText>}
        </ScrollView>
      </BottomSheet>

      <BottomSheet visible={sheet === 'lists'} onClose={() => setSheet(null)} title={t('groups.addToList')}>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingBottom: 8 }}>
          {lists.map((l) => {
            const inList = l.chatIds.includes(chat.id);
            return (
              <Pressable accessibilityRole="button" key={l.id} onPress={() => { void chatListStore.save({ ...l, chatIds: inList ? l.chatIds.filter((c) => c !== chat.id) : [...l.chatIds, chat.id] }); toast(inList ? t('groups.removedFromList', { name: l.name }) : t('groups.addedToList', { name: l.name })); }}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}>
                <ListPlus size={20} color={colors.textSecondary} />
                <AppText style={{ flex: 1 }}>{l.name}</AppText>
                {inList ? <AppText color={colors.accentText}>{t('groups.added')}</AppText> : null}
              </Pressable>
            );
          })}
          <Pressable accessibilityRole="button" onPress={() => { setSheet(null); nav.push({ pathname: '/new-list', params: { add: chat.id } }); }} style={{ paddingHorizontal: 20, paddingVertical: 12 }}>
            <AppText color={colors.accentText}>{t('groups.newListPlus')}</AppText>
          </Pressable>
        </ScrollView>
      </BottomSheet>

      <ReportSheet target={report} onClose={() => setReport(null)} />
    </Screen>
  );
}

const NO_MEMBERS: string[] = [];

function ActionRow({ icon: Icon, label, sub, onPress }: { icon: LucideIcon; label: string; sub?: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
      <View style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={22} color={colors.white} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText style={{ fontSize: 16.5 }}>{label}</AppText>
        {sub ? <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>{sub}</AppText> : null}
      </View>
    </Pressable>
  );
}

function SetRow({ icon: Icon, title, sub, right, onPress, danger }: { icon: LucideIcon; title: string; sub?: string; right?: React.ReactNode; onPress?: () => void; danger?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 22, paddingHorizontal: 22, paddingVertical: 13, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
      <Icon size={22} color={danger ? colors.danger : colors.textSecondary} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontSize: 16.5 }} color={danger ? colors.danger : colors.text}>{title}</AppText>
        {sub ? <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>{sub}</AppText> : null}
      </View>
      {right}
    </Pressable>
  );
}

function SheetChoice({ label, icon: Icon, onPress, danger }: { label: string; icon: LucideIcon; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={{ alignItems: 'center', gap: 8 }}>
      <View style={{ width: 56, height: 56, borderRadius: 28, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={24} color={danger ? colors.danger : colors.accentText} />
      </View>
      <AppText variant="caption">{label}</AppText>
    </Pressable>
  );
}

const Divider = () => <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 6 }} />;
