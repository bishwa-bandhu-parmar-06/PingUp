import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import {
  Ban, Bell, BellOff, BookUser, CircleMinus, Contact, EllipsisVertical, Flag, Heart, HeartOff, ListPlus, Lock, LogOut, Pencil,
  QrCode, Search, Settings, Share2, Timer, UserCheck, UserPlus, Users, Video, Phone, Camera, Image as GalleryIcon, Trash2, X, type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { MediaVisibilitySheet, useMediaVisibilityLabel } from '@/components/MediaVisibilitySheet';
import { ReportSheet, type ReportTarget } from '@/components/ReportSheet';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog, PopupMenu } from '@/components/Sheets';
import { MuteChatDialog } from '@/components/MuteChatDialog';
import { mutedLabel } from '@/lib/muteUntil';
import { nowMs } from '@/lib/time';
import { getPerson } from '@/data/people';
import { startCall } from '@/lib/calls';
import { useChatLock } from '@/lib/chatLock';
import { chatListStore, useChatLists } from '@/lib/chatListStore';
import { allowed, disappearingLabel, MEMBER_CHANGE } from '@/lib/groupDraft';
import { nav } from '@/lib/nav';
import { useChatExport } from '@/lib/useChatExport';
import { useContacts } from '@/lib/useContacts';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const fmtCreated = (ms?: number) => {
  if (!ms) return '';
  const d = new Date(ms);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  const today = new Date();
  const y = new Date(today.getTime() - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const day = same(d, today) ? 'today' : same(d, y) ? 'yesterday' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${day} at ${time}`;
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
  // turning Chat lock on or off asks for the phone's lock (or the secret code) first
  const toggleGroupLock = (on: boolean) => { if (chat) nav.push({ pathname: '/chat-unlock', params: on ? { lock: chat.id } : { unlock: chat.id } }); };

  const saved = useMemo(() => new Set((contacts.book?.onPingUp ?? []).map((r) => r.user.id)), [contacts.book]);
  if (!chat) return <Screen><Header title="Group" /><EmptyState title="Group not found" sub="It may have been deleted or the link is invalid." /></Screen>;

  const iAmAdmin = !!chat.adminIds?.includes('me') && !chat.left;
  const active = !chat.left;
  const canEdit = active && allowed(chat.adminOnlyEdit, iAmAdmin);
  const canAdd = active && allowed(chat.adminOnlyAdd, iAmAdmin);
  const canShare = active && !!chat.inviteLink && allowed(chat.adminOnlyInvite, iAmAdmin);
  const isAdmin = (m: string) => !!chat.adminIds?.includes(m);
  const tags = chat.memberTags ?? {};
  const requests = chat.joinRequests ?? [];
  const messages = state.messages[chat.id] ?? [];
  const changes = messages.filter((m) => m.kind === 'system' && MEMBER_CHANGE.test(m.text ?? '')).slice().reverse();
  const notSaved = chat.memberIds.filter((m) => m !== 'me' && !saved.has(m));

  // You first, then admins, then everyone else by name
  const members = [...chat.memberIds]
    .sort((a, b) => (a === 'me' ? -1 : b === 'me' ? 1 : Number(isAdmin(b)) - Number(isAdmin(a)) || getPerson(a).name.localeCompare(getPerson(b).name)))
    .filter((m) => {
      const t = find.trim().toLowerCase();
      if (!t) return true;
      const p = getPerson(m);
      return (m === 'me' ? 'you' : p.name.toLowerCase()).includes(t) || (tags[m] ?? '').toLowerCase().includes(t);
    });

  const run = async <T,>(fn: Parameters<typeof groupAction<T>>[0], ok?: string) => {
    const r = await groupAction(fn);
    if (r !== null && ok) toast(ok);
    return r;
  };
  const editField = (field: 'name' | 'description' | 'tag') => {
    if (field !== 'tag' && !canEdit) return toast('Only admins can edit this group’s info');
    nav.push({ pathname: '/group-edit', params: { id: chat.id, field } });
  };
  const pickIcon = async (from: 'camera' | 'gallery') => {
    setSheet(null);
    if (from === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return toast('Allow camera access to take a group icon');
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 };
    const r = await (from === 'camera' ? ImagePicker.launchCameraAsync(opts) : ImagePicker.launchImageLibraryAsync(opts)).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (a && (await setGroupIcon(chat.id, a.uri, { width: a.width, height: a.height }))) toast('Group icon updated');
  };
  const openChat = (m: string) => void openChatWith(m).then((cid) => { if (cid) nav.push({ pathname: '/chat/[id]', params: { id: cid } }); });
  const share = () => (canShare ? nav.push({ pathname: '/group-qr', params: { id: chat.id } }) : toast(chat.left ? 'You’re no longer in this group' : 'Only admins can share this group’s invite'));

  // a group I left can't be called; Search looks inside this group's chat (not the global search)
  const notMember = () => toast('You’re no longer in this group');
  const actions: { label: string; icon: LucideIcon; onPress: () => void; disabled?: boolean }[] = [
    { label: 'Audio', icon: Phone, onPress: () => (chat.left ? notMember() : startCall(chat.avatarId, 'voice')), disabled: !!chat.left },
    { label: 'Video', icon: Video, onPress: () => (chat.left ? notMember() : startCall(chat.avatarId, 'video')), disabled: !!chat.left },
    { label: 'Share', icon: Share2, onPress: share, disabled: !canShare },
    { label: 'Search', icon: Search, onPress: () => nav.push({ pathname: '/chat/[id]', params: { id: chat.id, search: '1' } }) },
  ];

  const pm = member ? getPerson(member) : null;
  const memberActions = member
    ? [
        { label: `Message ${pm!.name}`, onPress: () => openChat(member) },
        ...(iAmAdmin
          ? [
              isAdmin(member)
                ? { label: 'Dismiss as admin', onPress: () => void run((l) => l.setGroupAdmin(chat.id, member, false), `${pm!.name} is no longer an admin`) }
                : { label: 'Make group admin', onPress: () => void run((l) => l.setGroupAdmin(chat.id, member, true), `${pm!.name} is now an admin`) },
              { label: `Remove ${pm!.name}`, danger: true, onPress: () => setConfirm({ remove: member }) },
            ]
          : []),
        ...(!saved.has(member) ? [{ label: 'Add to contacts', onPress: () => nav.push({ pathname: '/new-contact', params: { name: pm!.name } }) }] : []),
      ]
    : [];

  return (
    <Screen>
      <Header
        flat
        right={
          <View style={{ flexDirection: 'row' }}>
            <IconButton icon={QrCode} label="Group QR code" onPress={share} />
            <IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenuOpen(true)} />
          </View>
        }
      />
      <PopupMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        items={[
          ...(canAdd ? [{ label: 'Add members', icon: UserPlus, onPress: () => nav.push({ pathname: '/create-group', params: { add: chat.id } }) }] : []),
          ...(canEdit ? [{ label: 'Change group name', icon: Pencil, onPress: () => editField('name') }] : []),
          { label: 'Group permissions', icon: Settings, onPress: () => nav.push({ pathname: '/group-permissions', params: { id: chat.id } }) },
          ...(canShare ? [{ label: 'Invite via link or QR code', icon: QrCode, onPress: share }] : []),
        ]}
      />

      <ScrollView keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: 'center', paddingHorizontal: 24 }}>
          <Pressable onPress={() => (canEdit ? setSheet('icon') : undefined)} accessibilityRole={canEdit ? 'button' : undefined} accessibilityLabel={canEdit ? 'Change group icon' : undefined}>
            <Avatar id={chat.avatarId} size={128} />
          </Pressable>
          <Pressable onPress={() => editField('name')} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16 }} accessibilityRole="button" accessibilityLabel={`Group name ${chat.title}`}>
            <AppText variant="h2" style={{ textAlign: 'center', flexShrink: 1 }} numberOfLines={2}>{chat.title}</AppText>
            {canEdit ? <Pencil size={20} color={colors.textSecondary} /> : null}
          </Pressable>
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 4, fontSize: 14 }}>Group · {chat.memberIds.length} member{chat.memberIds.length === 1 ? '' : 's'}</AppText>
          {chat.description ? (
            <Pressable onPress={() => editField('description')} style={{ marginTop: 10 }}>
              <AppText style={{ textAlign: 'center', fontSize: 15 }} numberOfLines={4}>{chat.description}</AppText>
            </Pressable>
          ) : canEdit ? (
            <Pressable onPress={() => editField('description')} style={{ marginTop: 10 }} accessibilityRole="button">
              <AppText color={colors.accentText} style={{ fontSize: 16 }}>Add group description</AppText>
            </Pressable>
          ) : null}
        </View>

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
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={tab === k ? colors.text : colors.textSecondary}>{k === 'members' ? 'Members' : 'Settings'}</AppText>
              <View style={{ position: 'absolute', bottom: -1, left: -6, right: -6, height: 3, borderRadius: 2, backgroundColor: tab === k ? colors.accentText : 'transparent' }} />
            </Pressable>
          ))}
        </View>

        {tab === 'members' ? (
          <View style={{ paddingTop: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 6 }}>
              {findOpen ? (
                <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, borderRadius: 21, backgroundColor: colors.surface, paddingHorizontal: 14 }}>
                  <Search size={18} color={colors.textSecondary} />
                  <TextInput value={find} onChangeText={setFind} autoFocus placeholder="Search members" placeholderTextColor={colors.textTertiary} style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15 }} />
                  <Pressable onPress={() => { setFind(''); setFindOpen(false); }} hitSlop={8} accessibilityLabel="Close search"><X size={18} color={colors.textSecondary} /></Pressable>
                </View>
              ) : (
                <>
                  <AppText color={colors.textSecondary} style={{ flex: 1, fontFamily: fonts.medium }}>{chat.memberIds.length} member{chat.memberIds.length === 1 ? '' : 's'}</AppText>
                  <IconButton icon={Search} label="Search members" size={20} color={colors.textSecondary} onPress={() => setFindOpen(true)} />
                </>
              )}
            </View>

            {canAdd ? <ActionRow icon={UserPlus} label="Add members" onPress={() => nav.push({ pathname: '/create-group', params: { add: chat.id } })} /> : null}
            {active && notSaved.length ? <ActionRow icon={BookUser} label="Add members to contacts" onPress={() => setSheet('contacts')} /> : null}
            {iAmAdmin && (chat.approvalRequired || requests.length) ? (
              <ActionRow icon={UserCheck} label={`Pending requests${requests.length ? ` (${requests.length})` : ''}`} onPress={() => setSheet('requests')} />
            ) : null}

            {members.map((m) => {
              const p = getPerson(m);
              const me = m === 'me';
              return (
                <Pressable
                  key={m}
                  onPress={me ? () => editField('tag') : () => setMember(m)}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? colors.pressed : 'transparent' })}
                  accessibilityRole="button"
                >
                  <Avatar id={m} size={50} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AppText style={{ fontSize: 16.5 }} numberOfLines={1}>{me ? 'You' : p.name}</AppText>
                    {me ? (
                      tags.me ? <AppText variant="caption" color={colors.textSecondary}>{tags.me} · tap to change</AppText>
                        : active ? <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold, fontSize: 14 }}>Add member tag</AppText> : null
                    ) : p.about ? (
                      <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{p.about}</AppText>
                    ) : null}
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    {isAdmin(m) ? (
                      <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.accentTint }}>
                        <AppText style={{ fontSize: 12 }} color={colors.accentText}>Group Admin</AppText>
                      </View>
                    ) : null}
                    {!me && tags[m] ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} style={{ maxWidth: 110 }}>{tags[m]}</AppText> : null}
                  </View>
                </Pressable>
              );
            })}
            <Pressable onPress={() => setSheet('changes')} style={{ alignItems: 'center', paddingVertical: 16 }} accessibilityRole="button">
              <AppText color={colors.accentText} style={{ fontSize: 16 }}>View member changes</AppText>
            </Pressable>
          </View>
        ) : null}

        {tab === 'settings' ? (
        <>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4, fontSize: 14 }}>Settings</AppText>
        <SetRow icon={Settings} title="Group permissions" onPress={() => nav.push({ pathname: '/group-permissions', params: { id: chat.id } })} />
        <SetRow icon={chat.muted ? BellOff : Bell} title="Notifications" sub={mutedLabel(chat, nowMs()) ?? 'All'}
          right={<Toggle value={!chat.muted} onChange={() => (chat.muted ? muteChats([chat.id], false) : setMuteAsk(true))} label="Notifications" />}
          onPress={() => (chat.muted ? muteChats([chat.id], false) : setMuteAsk(true))} />
        <SetRow icon={Contact} title="Media visibility" sub={mediaLabel} onPress={() => setSheet('media')} />
        <Divider />
        <SetRow icon={Lock} title="Encryption" sub="Messages are end-to-end encrypted. Learn more" onPress={() => setSheet('encryption')} />
        <SetRow icon={Timer} title="Disappearing messages" sub={disappearingLabel(chat.disappearingSeconds)} onPress={() => nav.push({ pathname: '/disappearing', params: { chatId: chat.id } })} />
        <SetRow icon={Lock} title="Chat lock" sub="Lock and hide this chat on this device. Use your phone’s lock (fingerprint / PIN) or your secret code to open it."
          right={<Toggle value={groupLocked} onChange={toggleGroupLock} label="Chat lock" />} onPress={() => toggleGroupLock(!groupLocked)} />
        <Divider />
        <ActionRow icon={Users} label="Create a similar group" sub="Start with the same members that you can add or remove." onPress={() => nav.push({ pathname: '/create-group', params: { similar: chat.id } })} />
        <Divider />
        <SetRow icon={chat.favorite ? HeartOff : Heart} title={chat.favorite ? 'Remove from Favourites' : 'Add to Favourites'} onPress={() => { favoriteChats([chat.id], !chat.favorite); toast(chat.favorite ? 'Removed from Favourites' : 'Added to Favourites'); }} />
        <SetRow icon={ListPlus} title="Add to list" onPress={() => (lists.length ? setSheet('lists') : nav.push({ pathname: '/new-list', params: { add: chat.id } }))} />
        <SetRow icon={Share2} title="Export chat" sub={exporting ? 'Preparing…' : 'Save the messages as a text file (media not included)'} onPress={() => void exportChat(chat)} />
        <SetRow icon={CircleMinus} title="Clear chat" danger onPress={() => setConfirm('clear')} />
        </>
        ) : null}
        <Divider />
        {active ? <SetRow icon={LogOut} title="Exit group" danger onPress={() => setConfirm('exit')} /> : <SetRow icon={Ban} title="You’re no longer a member" sub="Delete this group from the chat’s ⋮ menu" />}
        <SetRow icon={Flag} title="Report group" danger onPress={() => setReport({ type: 'group', chatId: chat.id, name: chat.title, messages })} />
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingVertical: 14, fontSize: 13.5 }}>
          Created by {chat.createdBy === 'me' ? 'You' : getPerson(chat.createdBy ?? '').name}{chat.createdAtMs ? `, ${fmtCreated(chat.createdAtMs)}` : chat.createdOn ? `, ${chat.createdOn}` : ''}
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>

      <PopupMenu visible={!!member} onClose={() => setMember(null)} items={memberActions} />

      <MuteChatDialog visible={muteAsk} onPick={(until) => { setMuteAsk(false); muteChat(chat.id, until); }} onCancel={() => setMuteAsk(false)} />
      <ConfirmDialog
        visible={confirm === 'exit'}
        title={`Exit “${chat.title}”?`}
        message="Only group admins will be notified that you left the group."
        confirmLabel="Exit group"
        onCancel={() => setConfirm(null)}
        onConfirm={() => { exitGroup(chat.id); setConfirm(null); }}
      />
      <ConfirmDialog
        visible={confirm === 'clear'}
        title="Clear this chat?"
        confirmLabel="Clear chat"
        option={{ label: 'Keep starred messages', value: keepStarred, onChange: setKeepStarred }}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { clearChat(chat.id, keepStarred); setConfirm(null); }}
      />
      <ConfirmDialog
        visible={typeof confirm === 'object' && !!confirm}
        title={confirm && typeof confirm === 'object' ? `Remove ${getPerson(confirm.remove).name} from “${chat.title}”?` : ''}
        confirmLabel="Remove"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const who = confirm && typeof confirm === 'object' ? confirm.remove : '';
          setConfirm(null);
          if (who) void run((l) => l.removeGroupMember(chat.id, who), `Removed ${getPerson(who).name}`);
        }}
      />

      <BottomSheet visible={sheet === 'icon'} onClose={() => setSheet(null)} title="Group icon">
        <View style={{ flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 12 }}>
          <SheetChoice label="Camera" icon={Camera} onPress={() => void pickIcon('camera')} />
          <SheetChoice label="Gallery" icon={GalleryIcon} onPress={() => void pickIcon('gallery')} />
          {getPerson(chat.avatarId).avatarUrl ? (
            <SheetChoice label="Remove" icon={Trash2} danger onPress={() => { setSheet(null); void run((l) => l.updateGroup(chat.id, { avatarUrl: null }), 'Group icon removed'); }} />
          ) : null}
        </View>
      </BottomSheet>


      <MediaVisibilitySheet chatId={chat.id} visible={sheet === 'media'} onClose={() => setSheet(null)} />
      <BottomSheet visible={sheet === 'encryption'} onClose={() => setSheet(null)} title="Encryption">
        <AppText style={{ paddingHorizontal: 20, paddingBottom: 16, lineHeight: 21 }}>
          Messages in this group are end-to-end encrypted. Only people in the group can read them — not even PingUp. Group calls are encrypted between the phones in the call. Each member’s phone holds the keys, and when someone leaves or is removed, the keys change so they can’t read new messages.
        </AppText>
      </BottomSheet>

      <BottomSheet visible={sheet === 'changes'} onClose={() => setSheet(null)} title="Member changes">
        <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 12, gap: 12 }}>
          {changes.length ? changes.map((m) => (
            <View key={m.id}>
              <AppText>{m.senderId === 'me' ? 'You' : m.senderId && m.senderId !== 'system' ? getPerson(m.senderId).name : ''} {m.text}</AppText>
              {m.dayLabel ? <AppText variant="caption" color={colors.textSecondary}>{m.dayLabel}</AppText> : null}
            </View>
          )) : <AppText color={colors.textSecondary}>No member changes on this phone yet.</AppText>}
        </ScrollView>
      </BottomSheet>

      <BottomSheet visible={sheet === 'contacts'} onClose={() => setSheet(null)} title="Add members to contacts">
        <View style={{ paddingBottom: 8 }}>
          {notSaved.map((m) => (
            <Pressable key={m} onPress={() => { setSheet(null); nav.push({ pathname: '/new-contact', params: { name: getPerson(m).name } }); }} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: pressed ? colors.raised : 'transparent' })}>
              <Avatar id={m} size={42} />
              <AppText style={{ flex: 1 }} numberOfLines={1}>{getPerson(m).name}</AppText>
              <UserPlus size={20} color={colors.accentText} />
            </Pressable>
          ))}
        </View>
      </BottomSheet>

      <BottomSheet visible={sheet === 'requests'} onClose={() => setSheet(null)} title="Pending requests">
        <View style={{ paddingBottom: 8 }}>
          {requests.length ? requests.map((r) => (
            <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 10 }}>
              <Avatar id={r.id} size={42} />
              <AppText style={{ flex: 1 }} numberOfLines={1}>{getPerson(r.id).name}</AppText>
              <Pressable onPress={() => void run((l) => l.answerJoinRequest(chat.id, r.id, false), 'Request declined')} hitSlop={6} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
                <AppText color={colors.textSecondary}>Decline</AppText>
              </Pressable>
              <Pressable onPress={() => void run((l) => l.answerJoinRequest(chat.id, r.id, true), `${getPerson(r.id).name} joined`)} style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, backgroundColor: colors.accent }}>
                <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>Approve</AppText>
              </Pressable>
            </View>
          )) : <AppText color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingBottom: 12 }}>No one is waiting to join.</AppText>}
        </View>
      </BottomSheet>

      <BottomSheet visible={sheet === 'lists'} onClose={() => setSheet(null)} title="Add to list">
        <View style={{ paddingBottom: 8 }}>
          {lists.map((l) => {
            const inList = l.chatIds.includes(chat.id);
            return (
              <Pressable key={l.id} onPress={() => { void chatListStore.save({ ...l, chatIds: inList ? l.chatIds.filter((c) => c !== chat.id) : [...l.chatIds, chat.id] }); toast(inList ? `Removed from ${l.name}` : `Added to ${l.name}`); }}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}>
                <ListPlus size={20} color={colors.textSecondary} />
                <AppText style={{ flex: 1 }}>{l.name}</AppText>
                {inList ? <AppText color={colors.accentText}>Added</AppText> : null}
              </Pressable>
            );
          })}
          <Pressable onPress={() => { setSheet(null); nav.push('/new-list'); }} style={{ paddingHorizontal: 20, paddingVertical: 12 }}>
            <AppText color={colors.accentText}>+ New list</AppText>
          </Pressable>
        </View>
      </BottomSheet>

      <ReportSheet target={report} onClose={() => setReport(null)} />
    </Screen>
  );
}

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
