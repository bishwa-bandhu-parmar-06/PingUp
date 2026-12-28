import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Animated, Image, Pressable, Share, View, useAnimatedValue, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, Ban, Bell, BellOff, ChevronRight, CircleMinus, EllipsisVertical, Flag, Heart, HeartOff, Image as ImageIcon, Lock, MessageSquareLock,
  Phone, Play, Search, Star, Timer, Video, FolderOpen, Palette, Users, type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, Toggle } from '@/components/Controls';
import { MediaVisibilitySheet, useMediaVisibilityLabel } from '@/components/MediaVisibilitySheet';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { useLocalMedia } from '@/components/MediaBits';
import { ReportSheet, type ReportTarget } from '@/components/ReportSheet';
import { BottomInset, Screen } from '@/components/Screen';
import { useChatMediaMessages } from '@/components/useChatMediaMessages';
import { ConfirmDialog, PopupMenu } from '@/components/Sheets';
import { MuteChatDialog } from '@/components/MuteChatDialog';
import { mutedLabel } from '@/lib/muteUntil';
import { firstName, getPerson } from '@/data/people';
import type { Message } from '@/data/types';
import { withSystemUi } from '@/lib/appLock';
import { startCall } from '@/lib/calls';
import { chatLock, useChatLock, useLockHold } from '@/lib/chatLock';
import { chatMediaOf, fmtBytes } from '@/lib/chatMedia';
import { nav } from '@/lib/nav';
import { contactsStore } from '@/lib/contactsStore';
import { savedNumberOf } from '@/lib/contactSync';
import { nowMs } from '@/lib/time';
import { formatStamp } from '@/services/api/mappers';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { timerLabel } from '@/lib/disappearing';
import { t } from '@/i18n';

const BIG = 200;

function Thumb({ m, size }: { m: Message; size: number }) {
  const { uri } = useLocalMedia(m);
  const src = uri ?? m.media?.thumb;
  return (
    <Pressable
      onPress={() => nav.push({ pathname: '/media-viewer', params: { chatId: m.chatId, id: m.id, uri: uri ?? '', mime: m.media?.mimeType ?? 'image/jpeg' } })}
      accessibilityRole="imagebutton" accessibilityLabel={m.kind === 'video' ? t('common.video') : t('common.photo')}
      style={{ width: size, height: size, borderRadius: 12, overflow: 'hidden', backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}
    >
      {src ? <Image source={{ uri: src }} style={{ width: size, height: size }} resizeMode="cover" /> : <ImageIcon size={22} color={colors.textTertiary} />}
      {m.kind === 'video' ? (
        <View style={{ position: 'absolute', left: 6, bottom: 6, flexDirection: 'row', alignItems: 'center', gap: 3 }}>
          <Play size={12} color={colors.white} fill={colors.white} />
          {m.media?.durationSec ? <AppText style={{ fontSize: 11 }} color={colors.white}>{`${Math.floor(m.media.durationSec / 60)}:${String(Math.round(m.media.durationSec % 60)).padStart(2, '0')}`}</AppText> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

function InfoRow({ icon: Icon, title, sub, right, danger, onPress }: { icon: LucideIcon; title: string; sub?: string; right?: React.ReactNode; danger?: boolean; onPress?: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 24, paddingVertical: 16, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      <Icon size={24} color={danger ? colors.danger : colors.textSecondary} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontSize: 17 }} color={danger ? colors.danger : colors.text}>{title}</AppText>
        {sub ? <AppText style={{ fontSize: 14.5, marginTop: 2 }} color={colors.textSecondary} numberOfLines={2}>{sub}</AppText> : null}
      </View>
      {right}
    </Pressable>
  );
}

/** Contact info: photo, name, calls, About, media, this chat's settings, and block / report. */
export default function ContactInfo() {
  const id = safeId(useLocalSearchParams<{ id: string }>().id) ?? '';
  const app = useApp();
  const contacts = useSyncExternalStore(contactsStore.subscribe, contactsStore.get, contactsStore.get);
  const { state, toast } = app;
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const scrollY = useAnimatedValue(0);
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState<null | 'media'>(null);
  const lockState = useChatLock();
  const [confirm, setConfirm] = useState<null | 'clear' | 'block'>(null);
  const [muteAsk, setMuteAsk] = useState(false);
  const [keepStarred, setKeepStarred] = useState(true);
  const [report, setReport] = useState<ReportTarget | null>(null);
  const chat = state.chats.find((c) => c.id === id);
  const mediaLabel = useMediaVisibilityLabel(chat?.id ?? '');
  const messages = useMemo(() => (chat ? state.messages[chat.id] ?? [] : []), [state.messages, chat]);
  const allMedia = useChatMediaMessages(chat?.id);
  const media = useMemo(() => chatMediaOf(allMedia), [allMedia]);
  // same gate as the chat: a locked chat's info asks first, and closes when it locks again
  const chatLocked = !!chat && lockState.locked.has(chat.id);
  const lockKnown = chatLock.known(app.callControls.myId, state.live);
  const mustUnlock = chatLocked && !lockState.unlocked;
  useEffect(() => {
    if (chat && mustUnlock) nav.replace({ pathname: '/chat-unlock', params: { then: chat.id } });
  }, [chat, mustUnlock]);
  useLockHold(chatLocked && lockState.unlocked, () => {});
  if (!lockKnown || mustUnlock) return <Screen>{null}</Screen>;

  if (!chat) return <Screen><Header title={t('contacts.contactInfo')} /><EmptyState title={t('contacts.chatNotFound')} sub={t('contacts.chatNotFoundSub')} /></Screen>;

  const isSelf = !!chat.isSelf;
  const personId = isSelf ? 'me' : chat.avatarId;
  const person = getPerson(personId);
  const name = isSelf ? t('contacts.nameYou', { name: state.profile.name }) : chat.title;
  const about = isSelf ? state.profile.about : person.about;
  // their number as saved in my phonebook (Vaanio never stores or shares numbers)
  const savedNumber = isSelf ? undefined : savedNumberOf(contacts.book, personId);
  const blocked = !isSelf && state.blocked.includes(personId);
  const live = state.live;
  const seen = live ? state.presence[personId] : undefined;
  const presence = isSelf || blocked ? '' : (live ? seen?.online : person.online) ? t('common.online') : seen?.lastSeenAt ? t('contacts.lastSeen', { when: formatStamp(seen.lastSeenAt, nowMs()) }) : '';
  const locked = lockState.locked.has(chat.id);
  const call = (m: 'voice' | 'video') => (blocked ? toast(t('contacts.unblockToCall', { name: firstName(personId) })) : startCall(personId, m));
  const openPhoto = () => nav.push({ pathname: '/profile-photo', params: { id: personId } });
  // block / unblock is a server change: offline it would only look done on this phone
  const block = () => {
    setConfirm(null);
    if (!state.online) return toast(t('common.offline'));
    app.toggleBlock(personId);
    toast(blocked ? t('contacts.unblockedName', { name: firstName(personId) }) : t('contacts.blockedName', { name: firstName(personId) }));
  };
  const groupsInCommon = isSelf ? [] : state.chats.filter((c) => c.type === 'group' && !c.left && c.memberIds.includes(personId) && !lockState.locked.has(c.id));

  // big photo → small one in the top bar
  const fade = scrollY.interpolate({ inputRange: [0, BIG * 0.7], outputRange: [1, 0], extrapolate: 'clamp' });
  const shrink = scrollY.interpolate({ inputRange: [-80, 0, BIG], outputRange: [1.15, 1, 0.35], extrapolate: 'clamp' });
  const barIn = scrollY.interpolate({ inputRange: [BIG * 0.6, BIG + 40], outputRange: [0, 1], extrapolate: 'clamp' });
  const thumb = Math.round((width - 32 - 16) / 3.4);

  const shareContact = () => void withSystemUi(() => Share.share({ message: t('misc.shareProfileText', { name: person.name, username: person.username }) })).catch(() => undefined);
  // turning Chat lock on or off asks for the phone's lock (or the secret code) first
  const toggleLock = (on: boolean) => nav.push({ pathname: '/chat-unlock', params: on ? { lock: chat.id } : { unlock: chat.id } });

  return (
    <Screen>
      {/* top bar: back · (small photo + name once scrolled) · ⋮ */}
      <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 4, borderBottomWidth: 1, borderBottomColor: colors.border, zIndex: 2, backgroundColor: colors.bg }}>
        <IconButton icon={ArrowLeft} label={t('common.back')} onPress={() => nav.back()} />
        <Animated.View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: barIn }} pointerEvents="box-none">
          <Pressable accessibilityRole="button" onPress={openPhoto} accessibilityLabel={t('contacts.profilePicture')}><Avatar id={personId} size={40} /></Pressable>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 17, flexShrink: 1 }} numberOfLines={1}>{name}</AppText>
        </Animated.View>
        <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenu(true)} />
      </View>

      <Animated.ScrollView
        scrollEventThrottle={16}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true })}
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
      >
        <View style={{ alignItems: 'center', paddingTop: 16, paddingHorizontal: 24 }}>
          <Animated.View style={{ opacity: fade, transform: [{ scale: shrink }] }}>
            <Pressable onPress={openPhoto} accessibilityRole="imagebutton" accessibilityLabel={t('contacts.namePicture', { name })}>
              <Avatar id={personId} size={BIG} />
            </Pressable>
          </Animated.View>
          <AppText variant="h1" style={{ marginTop: 18, fontSize: 27, textAlign: 'center' }} numberOfLines={2}>{name}</AppText>
          {savedNumber ? <AppText selectable color={colors.textSecondary} style={{ marginTop: 4, fontSize: 16 }}>{savedNumber}</AppText> : null}
          {!isSelf ? <AppText color={colors.textSecondary} style={{ marginTop: 4, fontSize: 15 }}>@{person.username}{presence ? ` · ${presence}` : ''}</AppText> : null}
        </View>

        {!isSelf ? (
          <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 20 }}>
            {([
              [t('groups.audio'), Phone, () => call('voice')],
              [t('common.video'), Video, () => call('video')],
              // search inside this chat (the chat opens with its search bar)
              [t('common.search'), Search, () => nav.push({ pathname: '/chat/[id]', params: { id: chat.id, search: '1' } })],
            ] as const).map(([label, Icon, onPress]) => (
              <Pressable key={label} onPress={onPress} accessibilityRole="button"
                style={({ pressed }) => ({ flex: 1, alignItems: 'center', gap: 6, paddingVertical: 14, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.raised : colors.surface })}>
                <Icon size={22} color={colors.accentText} />
                <AppText style={{ fontFamily: fonts.medium, fontSize: 13.5 }}>{label}</AppText>
              </Pressable>
            ))}
          </View>
        ) : null}

        {about ? (
          <View style={{ paddingHorizontal: 24, paddingTop: 22 }}>
            <AppText color={colors.textSecondary} style={{ fontSize: 14 }}>{t('contacts.about')}</AppText>
            <AppText style={{ fontSize: 16.5, marginTop: 4 }}>{about}</AppText>
          </View>
        ) : null}

        {/* Media, links and docs */}
        <Pressable onPress={() => nav.push({ pathname: '/chat-media', params: { chatId: chat.id } })} accessibilityRole="button"
          style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 24, paddingTop: 26, paddingBottom: 12 }}>
          <AppText style={{ flex: 1, fontSize: 16 }} color={colors.textSecondary}>{t('contacts.mediaLinksDocs')}</AppText>
          <AppText color={colors.textSecondary} style={{ fontSize: 16 }}>{media.total || t('contacts.none')}</AppText>
          <ChevronRight size={20} color={colors.textSecondary} style={{ marginLeft: 6 }} />
        </Pressable>
        {media.visual.length ? (
          <Animated.ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}>
            {media.visual.slice(0, 15).map((m) => <Thumb key={m.id} m={m} size={thumb} />)}
          </Animated.ScrollView>
        ) : null}

        <InfoRow icon={Star} title={t('contacts.starred')} onPress={() => nav.push({ pathname: '/starred', params: { chatId: chat.id } })} />
        <View style={{ height: 1, backgroundColor: colors.border, marginTop: 8, marginBottom: 6 }} />
        {/* Manage storage is for your own chat; other chats use Media, links and docs above */}
        {isSelf ? <InfoRow icon={FolderOpen} title={t('contacts.manageStorage')} sub={fmtBytes(media.bytes)} onPress={() => nav.push({ pathname: '/chat-storage', params: { chatId: chat.id } })} /> : null}
        <InfoRow icon={ImageIcon} title={t('groups.mediaVisibility')} sub={mediaLabel} onPress={() => setSheet('media')} />
        <InfoRow icon={Timer} title={t('groups.disappearing')} sub={timerLabel(chat.disappearingSeconds)} onPress={() => nav.push({ pathname: '/disappearing', params: { chatId: chat.id } })} />
        <InfoRow icon={MessageSquareLock} title={t('groups.chatLock')} sub={t('groups.chatLockSub')} onPress={() => toggleLock(!locked)}
          right={<Toggle value={locked} onChange={toggleLock} label={t('groups.chatLock')} />} />
        {!isSelf ? (
          <InfoRow icon={chat.muted ? Bell : BellOff} title={chat.muted ? t('contacts.unmuteNotifs') : t('contacts.muteNotifs')} sub={mutedLabel(chat, nowMs()) ?? undefined}
            onPress={() => (chat.muted ? app.muteChats([chat.id], false) : setMuteAsk(true))} />
        ) : null}
        <InfoRow icon={Palette} title={t('contacts.wallpaper')} sub={t('contacts.wallpaperSub')} onPress={() => nav.push({ pathname: '/wallpaper', params: { chatId: chat.id } })} />
        {chat.e2ee && !isSelf ? <InfoRow icon={Lock} title={t('groups.encryption')} sub={t('contacts.encryptionTapVerify')} onPress={() => nav.push({ pathname: '/security/[id]', params: { id: personId } })} /> : null}

        {groupsInCommon.length ? (
          <>
            <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 6 }} />
            <AppText color={colors.textSecondary} style={{ fontSize: 14, paddingHorizontal: 24, paddingTop: 10, paddingBottom: 4 }}>
              {t('contacts.groupsInCommon', { count: groupsInCommon.length })}
            </AppText>
            {groupsInCommon.slice(0, 20).map((g) => (
              <InfoRow key={g.id} icon={Users} title={g.title} sub={t('groups.memberCount', { count: g.memberIds.length })} onPress={() => nav.push({ pathname: '/chat/[id]', params: { id: g.id } })} />
            ))}
          </>
        ) : null}
        <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 6 }} />
        <InfoRow icon={chat.favorite ? HeartOff : Heart} title={chat.favorite ? t('groups.removeFav') : t('groups.addFav')}
          onPress={() => { app.favoriteChats([chat.id], !chat.favorite); toast(chat.favorite ? t('groups.removedFav') : t('groups.addedFav')); }} />
        <InfoRow icon={CircleMinus} title={t('groups.clearChat')} danger onPress={() => setConfirm('clear')} />
        {!isSelf ? (
          <>
            <InfoRow icon={Ban} title={blocked ? t('contacts.unblockName', { name: firstName(personId) }) : t('contacts.blockName', { name: firstName(personId) })} danger onPress={() => (blocked ? block() : setConfirm('block'))} />
            <InfoRow icon={Flag} title={t('contacts.reportName', { name: firstName(personId) })} danger onPress={() => setReport({ type: 'user', chatId: chat.id, userId: personId, name: firstName(personId), messages })} />
          </>
        ) : null}
        <BottomInset />
      </Animated.ScrollView>

      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[
        ...(!isSelf ? [{ label: t('contacts.shareContact'), onPress: shareContact }] : [{ label: t('contacts.editProfile'), onPress: () => nav.push('/edit-profile') }]),
        { label: t('contacts.mediaLinksDocs'), onPress: () => nav.push({ pathname: '/chat-media', params: { chatId: chat.id } }) },
        ...(chat.e2ee && !isSelf ? [{ label: t('contacts.verifyCode'), onPress: () => nav.push({ pathname: '/security/[id]', params: { id: personId } }) }] : []),
      ]} />

      <MediaVisibilitySheet chatId={chat.id} visible={sheet === 'media'} onClose={() => setSheet(null)} />

      <MuteChatDialog visible={muteAsk} onPick={(until) => { setMuteAsk(false); app.muteChat(chat.id, until); }} onCancel={() => setMuteAsk(false)} />
      <ConfirmDialog
        visible={confirm === 'clear'}
        title={t('groups.clearTitle')}
        message={t('contacts.clearMsg')}
        confirmLabel={t('groups.clearChat')}
        option={{ label: t('groups.keepStarred'), value: keepStarred, onChange: setKeepStarred }}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { app.clearChat(chat.id, keepStarred); setConfirm(null); toast(t('contacts.chatCleared')); }}
      />
      <ConfirmDialog
        visible={confirm === 'block'}
        title={t('contacts.blockTitle', { name: firstName(personId) })}
        message={t('contacts.blockMsg')}
        confirmLabel={t('common.block')}
        onCancel={() => setConfirm(null)}
        onConfirm={block}
      />
      <ReportSheet target={report} onClose={() => setReport(null)} />
    </Screen>
  );
}
