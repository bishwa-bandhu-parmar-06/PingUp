import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Image, Pressable, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { ArrowLeft, Check, FileText, ImageOff, ListFilter, Mic, Pin, Play, Star, StarOff, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Checkbox, EmptyState } from '@/components/Controls';
import { Radio } from '@/components/GroupBits';
import { IconButton } from '@/components/IconButton';
import { useLocalMedia } from '@/components/MediaBits';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import type { Message } from '@/data/types';
import { chatMediaOf, fmtBytes } from '@/lib/chatMedia';
import { t, type TKey } from '@/i18n';
import { chatLock, useChatLock, useLockHold } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useChatMediaMessages } from '@/components/useChatMediaMessages';
import { openWithDefaultApp } from '@/lib/openFile';
import { pinnedMessages } from '@/lib/pinnedMessage';
import { getMediaStore } from '@/lib/storage/expo';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { useLeaveGuard } from '@/components/leaveGuard';
import { colors, fonts } from '@/theme';

type Sort = 'largest' | 'newest' | 'oldest';
const SORT_LABEL: Record<Sort, TKey> = { largest: 'storage.sortLargest', newest: 'storage.sortNewest', oldest: 'storage.sortOldest' };
const COLS = 3;
const GAP = 2;

/** bytes of a photo / video: what the message says, else the copy on this phone */
function sizeOf(m: Message): number {
  if (m.media?.size) return m.media.size;
  const uri = getMediaStore()?.localUri({ id: m.server ? m.id : undefined, clientId: m.clientId, url: m.media?.url }) ?? m.media?.localUri;
  if (!uri) return 0;
  try { return new File(uri).size ?? 0; } catch { return 0; }
}

function Tile({ m, size, bytes, picked, selecting, onPress, onLongPress }: {
  m: Message; size: number; bytes: number; picked: boolean; selecting: boolean; onPress: (uri?: string) => void; onLongPress: () => void;
}) {
  const { uri } = useLocalMedia(m);
  const visual = m.kind === 'image' || m.kind === 'video';
  const src = visual ? uri ?? m.media?.thumb : undefined;
  const label = m.kind === 'video' ? t('common.video') : m.kind === 'image' ? t('common.photo') : m.kind === 'voice' ? t('common.voiceMessage')
    : m.media?.fileName ? t('storage.docNamed', { name: m.media.fileName }) : t('common.document');
  const FileIcon = m.kind === 'voice' ? Mic : FileText;
  return (
    <Pressable onPress={() => onPress(uri)} onLongPress={onLongPress} delayLongPress={280}
      accessibilityRole={selecting ? 'checkbox' : 'imagebutton'} accessibilityState={selecting ? { checked: picked } : undefined}
      accessibilityLabel={`${label}, ${fmtBytes(bytes)}`} accessibilityHint={selecting ? undefined : t('storage.tileHint')}
      style={{ width: size, height: size, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
      {src ? <Image source={{ uri: src }} style={{ width: size, height: size }} resizeMode="cover" />
        : visual ? <ImageOff size={20} color={colors.textTertiary} />
        : (
          // documents and voice notes count towards the chat's storage too (Free up storage): show them
          <View style={{ alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingTop: 18 }}>
            <FileIcon size={26} color={colors.textSecondary} />
            <AppText variant="caption" color={colors.textSecondary} numberOfLines={2} style={{ textAlign: 'center' }}>
              {m.kind === 'voice' ? t('common.voiceMessage') : m.media?.fileName ?? t('common.document')}
            </AppText>
          </View>
        )}
      <AppText style={{ position: 'absolute', top: 6, right: 8, fontSize: 15, fontFamily: fonts.semibold, textShadowColor: visual ? 'rgba(0,0,0,0.8)' : 'transparent', textShadowRadius: 4 }} color={visual ? colors.white : colors.text}>{fmtBytes(bytes)}</AppText>
      {m.kind === 'video' ? <View style={{ position: 'absolute', left: 6, bottom: 6 }}><Play size={14} color={colors.white} fill={colors.white} /></View> : null}
      {m.starred ? <View style={{ position: 'absolute', left: 6, top: 6 }}><Star size={14} color={visual ? colors.white : colors.textSecondary} fill={visual ? colors.white : colors.textSecondary} /></View> : null}
      {picked ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', borderWidth: 3, borderColor: colors.accentText, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
            <Check size={18} color={colors.white} strokeWidth={3} />
          </View>
        </View>
      ) : null}
    </Pressable>
  );
}

/** Manage storage (a chat's Contact info, or Free up storage): every photo, video, document and voice note in the
 *  chat with its size — largest first by default (≡ sorts Newest / Oldest). */
export default function ChatStorage() {
  const id = safeId(useLocalSearchParams<{ chatId: string }>().chatId) ?? '';
  const app = useApp();
  const { state, toast } = app;
  const { width } = useWindowDimensions();
  const [sort, setSort] = useState<Sort>('largest');
  const [sortOpen, setSortOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const chat = state.chats.find((c) => c.id === id);
  // also what isn't loaded: a chat that hasn't been opened yet has only its latest messages in memory
  const shared = useChatMediaMessages(id);
  /** changes made here to those, until the list is read again */
  const [changed, setChanged] = useState<Record<string, { gone?: boolean; starred?: boolean }>>({});
  const messages = useMemo(() => shared.filter((m) => !changed[m.id]?.gone).map((m) => (changed[m.id] ? { ...m, starred: changed[m.id].starred } : m)), [shared, changed]);
  const noteChange = (list: { m: Message }[], what: { gone?: boolean; starred?: boolean }) => {
    const loaded = new Set(state.messages[id]?.map((m) => m.id));
    const rest = list.filter((x) => !loaded.has(x.m.id));
    if (rest.length) setChanged((c) => ({ ...c, ...Object.fromEntries(rest.map((x) => [x.m.id, what])) }));
  };
  // same gate as the chat itself: a locked chat's files ask first (and wait for the locked list)
  const lockState = useChatLock();
  const chatLocked = !!chat && lockState.locked.has(chat.id);
  const lockKnown = chatLock.known(app.callControls.myId, state.live);
  const mustUnlock = chatLocked && !lockState.unlocked;
  useEffect(() => {
    if (chat && mustUnlock) nav.replace({ pathname: '/chat-unlock', params: { then: chat.id } });
  }, [chat, mustUnlock]);
  useLockHold(chatLocked && lockState.unlocked, () => {});

  const items = useMemo(() => {
    // photos, videos, documents and voice notes — everything Free up storage counts for this chat
    const media = chatMediaOf(messages);
    const voice = messages.filter((m) => m.kind === 'voice' && !m.deleted && !!m.media && !m.media.expired);
    const visual = [...media.visual, ...media.docs, ...voice].map((m) => ({ m, bytes: sizeOf(m) }));
    if (sort === 'largest') return visual.sort((a, b) => b.bytes - a.bytes || b.m.createdAt - a.m.createdAt);
    return visual.sort((a, b) => (sort === 'newest' ? b.m.createdAt - a.m.createdAt : a.m.createdAt - b.m.createdAt));
  }, [messages, sort]);
  const total = items.reduce((n, x) => n + x.bytes, 0);
  const pickedSet = new Set(picked);
  const chosen = items.filter((x) => pickedSet.has(x.m.id));
  const chosenBytes = chosen.reduce((n, x) => n + x.bytes, 0);
  const selecting = picked.length > 0;
  const allPicked = items.length > 0 && chosen.length === items.length;

  // back while selecting clears the selection first
  useLeaveGuard(selecting, () => setPicked([]));

  const toggle = (mid: string) => setPicked((p) => (p.includes(mid) ? p.filter((x) => x !== mid) : [...p, mid]));
  const tileSize = Math.floor((width - GAP * (COLS - 1)) / COLS);

  if (!lockKnown || mustUnlock) return <Screen>{null}</Screen>;
  if (!chat) return <Screen><EmptyState title={t('storage.chatNotFound')} sub={t('storage.chatNotFoundSub')} /></Screen>;
  const me = getPerson('me');
  const allStarred = chosen.length > 0 && chosen.every((x) => x.m.starred);

  const star = () => {
    for (const x of chosen) if (!!x.m.starred === allStarred) app.toggleStar(chat.id, x.m.id);
    noteChange(chosen, { starred: !allStarred });
    toast(allStarred ? t('storage.unstarred') : t('storage.starredItems', { count: chosen.length }));
    setPicked([]);
  };
  const pin = () => {
    const m = chosen[0]?.m;
    if (!m) return;
    pinnedMessages.set(chat.id, m.id);
    toast(t('storage.pinned'));
    setPicked([]);
  };
  const remove = () => {
    for (const x of chosen) app.deleteMessage(chat.id, x.m.id, false);
    noteChange(chosen, { gone: true });
    toast(t('storage.deletedItems', { count: chosen.length, size: fmtBytes(chosenBytes) }));
    setConfirm(false);
    setPicked([]);
  };

  return (
    <Screen>
      <View style={{ height: 66, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <IconButton icon={ArrowLeft} label={selecting ? t('storage.clearSelection') : t('common.back')} onPress={() => (selecting ? setPicked([]) : nav.back())} />
        {selecting ? (
          <>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 19 }}>{chosen.length}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{fmtBytes(chosenBytes)}</AppText>
            </View>
            <IconButton icon={allStarred ? StarOff : Star} label={allStarred ? t('common.unstar') : t('common.star')} onPress={star} />
            {chosen.length === 1 ? <IconButton icon={Pin} label={t('storage.pinInChat')} onPress={pin} /> : null}
            <IconButton icon={Trash2} label={t('common.delete')} onPress={() => setConfirm(true)} />
          </>
        ) : (
          <>
            <Avatar id={chat.isSelf ? 'me' : chat.avatarId} size={44} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 18 }} numberOfLines={1}>{chat.isSelf ? `@${me.username}` : chat.title}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{fmtBytes(total)}</AppText>
            </View>
            <IconButton icon={ListFilter} label={t('storage.sortA11y', { sort: t(SORT_LABEL[sort]) })} onPress={() => setSortOpen(true)} />
          </>
        )}
      </View>

      <FlatList
        data={items}
        numColumns={COLS}
        keyExtractor={(x) => x.m.id}
        ListFooterComponent={<BottomInset extra={16} />}
        columnWrapperStyle={{ gap: GAP }}
        contentContainerStyle={{ gap: GAP, flexGrow: 1 }}
        extraData={picked}
        ListHeaderComponent={items.length ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 16 }}>
            <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 16, letterSpacing: 0.6 }}>{t(SORT_LABEL[sort]).toUpperCase()}</AppText>
            <Pressable onPress={() => setPicked(allPicked ? [] : items.map((x) => x.m.id))} accessibilityRole="checkbox" accessibilityState={{ checked: allPicked }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <AppText color={colors.textSecondary} style={{ fontSize: 16 }}>{t('storage.selectAll')}</AppText>
              <Checkbox label={t('storage.selectAll')} value={allPicked} onChange={() => setPicked(allPicked ? [] : items.map((x) => x.m.id))} />
            </Pressable>
          </View>
        ) : undefined}
        renderItem={({ item }) => (
          <Tile
            m={item.m}
            bytes={item.bytes}
            size={tileSize}
            picked={pickedSet.has(item.m.id)}
            selecting={selecting}
            onPress={(uri) => {
              if (selecting) return toggle(item.m.id);
              const mime = item.m.media?.mimeType ?? 'image/jpeg';
              if (item.m.kind === 'image' || item.m.kind === 'video') {
                return nav.push({ pathname: '/media-viewer', params: { chatId: chat.id, id: item.m.id, uri: uri ?? '', mime } });
              }
              // documents / voice notes: the phone's own app opens them (only a downloaded copy can be opened)
              if (!uri) return toast(t('storage.downloadFirst'));
              void openWithDefaultApp(uri, mime).then((r) => { if (r !== 'opened') toast(r === 'no_app' ? t('storage.noApp') : t('storage.openFailed')); });
            }}
            onLongPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); toggle(item.m.id); }}
          />
        )}
        ListEmptyComponent={<EmptyState icon={ImageOff} title={t('storage.nothingStored')} sub={chat.isSelf ? t('storage.nothingSelf') : t('storage.nothingChat')} />}
      />

      <BottomSheet visible={sortOpen} onClose={() => setSortOpen(false)} title={t('storage.sortBy')}>
        {(['newest', 'oldest', 'largest'] as const).map((s) => (
          <Radio key={s} label={t(SORT_LABEL[s])} on={sort === s} onPress={() => { setSort(s); setSortOpen(false); }} />
        ))}
      </BottomSheet>
      <ConfirmDialog
        visible={confirm}
        title={t('storage.deleteItemsTitle', { count: chosen.length })}
        message={t('storage.deleteItemsMsg', { count: chosen.length, size: fmtBytes(chosenBytes) })}
        confirmLabel={t('common.delete')}
        onCancel={() => setConfirm(false)}
        onConfirm={remove}
      />
    </Screen>
  );
}
