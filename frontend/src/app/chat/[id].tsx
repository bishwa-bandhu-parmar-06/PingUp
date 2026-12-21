import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, BackHandler, FlatList, KeyboardAvoidingView, Pressable, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { setViewingChat } from '@/lib/notifier';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import {
  Archive, ArchiveRestore, ArrowLeft, Ban, Copy, Flag, Pin, Reply, StarOff, Bell, BellOff, EllipsisVertical, Eraser, Forward, Info, LogOut, MessageCircleOff, Palette, Phone, Star, Timer, Trash2, Users, Video, Wifi, WifiOff, X,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState } from '@/components/Controls';
import { TypingText } from '@/components/Feedback';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { InputBar } from '@/components/InputBar';
import { DayDivider, EncryptionNotice, FLASH_MS, MessageBubble, type BubbleAnchor } from '@/components/MessageBubble';
import { GroupIntro } from '@/components/GroupIntro';
import { EmojiPickerSheet, ReactionBar } from '@/components/ReactionBar';
import { ReportSheet, type ReportTarget } from '@/components/ReportSheet';
import { Screen } from '@/components/Screen';
import { AttachSheet, ChoiceDialog, ConfirmDialog, MessageActionSheet, PopupMenu, type MenuItem, type MessageAction } from '@/components/Sheets';
import { firstName, getPerson } from '@/data/people';
import type { Message, MessageStatus } from '@/data/types';
import { startCall } from '@/lib/calls';
import { callRowsFor, mergeByTime } from '@/lib/callEvents';
import { CallBubble } from '@/components/CallBubble';
import { useChatLock, useLockHold } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useKeyboardVisible } from '@/lib/useKeyboardVisible';
import { useMediaComposer } from '@/lib/useMediaComposer';
import { groupAlbums, type Row as AlbumRow } from '@/lib/mediaLayout';
import { copyText, isSelectable, MAX_FORWARD, selectedInOrder, selectionActions, toggleSelection } from '@/lib/selection';
import { pinnedMessages } from '@/lib/pinnedMessage';
import { chatFocus } from '@/lib/chatExtras';
import { useChatWallpaper } from '@/lib/useChatWallpaper';
import { wallpaperStore } from '@/lib/wallpaperStore';
import { ChatWallpaper } from '@/components/Wallpaper';
import { shareMessages } from '@/lib/shareMessages';
import { nowMs } from '@/lib/time';
import { formatStamp, labelDays } from '@/services/api/mappers';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { timerLabel } from '@/lib/disappearing';
import { setPendingPhotos, setPendingVideo } from '@/lib/pendingMedia';
import type { RecentAsset } from '@/lib/gallery';

const STATUS_TEXT: Record<MessageStatus, string> = {
  pending: '🕓 Waiting for network — queued on this phone',
  sent: '✓ Sent to server',
  delivered: '✓✓ Delivered',
  read: '✓✓ Read',
};

/**
 * 07 · 1-to-1 chat   08 · Attachment sheet   09 · Long-press actions   10 · Group chat
 * Send flow: clock (queued) → ✓ sent → ✓✓ delivered → ✓✓ read. Starts offline: tap "Reconnect".
 */
export default function ChatScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = safeId(params.id);
  const app = useApp();
  const { state } = app;
  const insets = useSafeAreaInsets();
  const kbVisible = useKeyboardVisible();
  const chat = state.chats.find((c) => c.id === id);
  const messages = useMemo(() => (id ? state.messages[id] ?? [] : []), [state.messages, id]);
  // this chat's calls sit between the messages (WhatsApp's call bubbles), in time order
  const callLogs = state.callLogs;
  const withCalls = useMemo(() => {
    if (!chat) return messages;
    const calls = callRowsFor(chat, callLogs);
    return calls.length ? labelDays(mergeByTime(messages, calls), nowMs()) : messages;
  }, [messages, chat, callLogs]);
  // consecutive photos from one person show as a WhatsApp-style album
  const rows = useMemo(() => groupAlbums(withCalls), [withCalls]);
  const listRef = useRef<FlatList<AlbumRow>>(null);
  /** newest message we last scrolled to — older pages loading above must not yank the list down */
  const scrolledTo = useRef<string | undefined>(undefined);
  // ids present when the screen opened → only newer bubbles get the entry animation
  const [openedWith] = useState(() => new Set(messages.map((m) => m.id)));

  const [text, setText] = useState('');
  const [attachOpen, setAttachOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Chat lock: a locked chat opened any other way (a link, a notification…) asks first; while it's
  // open it keeps locked chats unlocked, and leaving it (or the app going to the background) locks again
  const lockState = useChatLock();
  const isLockedChat = !!id && lockState.locked.has(id);
  useEffect(() => {
    if (id && isLockedChat && !lockState.unlocked) router.replace({ pathname: '/chat-unlock', params: { then: id } });
  }, [id, isLockedChat, lockState.unlocked]);
  // (when it locks again while open, the effect above sends the user to the check)
  useLockHold(isLockedChat && lockState.unlocked, () => {});
  const [selected, setSelected] = useState<Message | null>(null);
  /** Report person / group / selected messages (ReportSheet) */
  const [report, setReport] = useState<ReportTarget | null>(null);
  /** multi-select (null = off) — WhatsApp: long-press starts it, taps add / remove, none left ends it */
  const [picked, setPicked] = useState<string[] | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [selMenuOpen, setSelMenuOpen] = useState(false);
  /** the long-pressed bubble's place on screen → the floating reaction bar (one message only) */
  const [anchor, setAnchor] = useState<(BubbleAnchor & { id: string }) | null>(null);
  const [pickerFor, setPickerFor] = useState<Message | null>(null);
  const pinnedId = useSyncExternalStore(pinnedMessages.subscribe, () => (id ? pinnedMessages.get(id) : null));
  /** this chat's wallpaper (its own override, else the global choice, else the doodle) */
  const wall = useChatWallpaper(id);
  /** "Show in chat" from the photo viewer: scroll there and flash the row */
  const focusId = useSyncExternalStore(chatFocus.subscribe, () => (id ? chatFocus.peek(id) : null));
  /** the message tinted after a jump; n restarts the flash when the same one is jumped to again */
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null);
  const jumpTo = useCallback((msgId: string) => {
    const index = rows.findIndex((r) => r.message.id === msgId || r.album?.some((x) => x.id === msgId));
    if (index < 0) return false;
    listRef.current?.scrollToIndex({ index, viewPosition: 0.4, animated: true });
    setFlash((f) => ({ id: msgId, n: (f?.n ?? 0) + 1 }));
    return true;
  }, [rows]);
  // one timer at a time: a new jump (or leaving the chat) cancels the previous one
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [flash]);
  // "Show in chat" / a search hit: an older message may not be loaded yet → page back until it is
  const focusHasMore = id ? !!state.history[id]?.hasMore : false;
  const focusLoading = id ? !!state.history[id]?.loading : false;
  useEffect(() => {
    if (!focusId || !id) return;
    // let the viewer / search page close first, then scroll
    const t = setTimeout(() => {
      if (jumpTo(focusId)) return void chatFocus.take(id);
      if (focusHasMore) {
        if (!focusLoading) app.loadOlder(id);
        return;
      }
      chatFocus.take(id);
      app.toast('That message isn’t on this phone any more');
    }, 350);
    return () => clearTimeout(t);
    // app is stable enough; re-running on it would only re-arm the same timer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, id, jumpTo, focusHasMore, focusLoading]);
  const idsOf = (m: Message, album?: Message[]) => (album ? album.map((x) => x.id) : [m.id]);
  const togglePick = (m: Message, album?: Message[]) => setPicked((p) => (p ? toggleSelection(p, idsOf(m, album)) : p));
  // messages that vanished meanwhile (deleted for everyone…) drop out; nothing left = selection over
  const pickedMsgs = useMemo(() => (picked ? selectedInOrder(messages, picked) : []), [messages, picked]);
  const selecting = pickedMsgs.length > 0;
  const endSelection = () => { setPicked(null); setDeleteOpen(false); setSelMenuOpen(false); setAnchor(null); };
  // Android back: clear the selection first instead of leaving the chat
  useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setPicked(null); setAnchor(null); setSelMenuOpen(false); return true; });
    return () => sub.remove();
  }, [selecting]);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [typingPhase, setTypingPhase] = useState(false);
  const [confirm, setConfirm] = useState<'clear' | 'delete' | 'exit' | null>(null);
  const [keepStarred, setKeepStarred] = useState(true);
  const composer = useMediaComposer(id);

  useEffect(() => { if (id) app.openChat(id); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // read receipts: on open and whenever a new message lands while the chat is on screen
  const lastId = messages.at(-1)?.id;
  useEffect(() => { if (id) app.markRead(id); }, [id, lastId]); // eslint-disable-line react-hooks/exhaustive-deps
  // this chat is on screen: its new messages play the conversation tone, no notification / banner
  useFocusEffect(useCallback(() => {
    if (!id) return;
    setViewingChat(id);
    return () => setViewingChat(null);
  }, [id]));
  useEffect(() => {
    if (state.live) return; // demo only: fake "typing…" so the indicator can be seen
    const t = setInterval(() => setTypingPhase((p) => !p), 3500);
    return () => clearInterval(t);
  }, [state.live]);
  const onChangeText = (v: string) => {
    setText(v);
    if (id && v && !editing) app.typing(id);
  };

  const isGroup = chat?.type === 'group';
  const history = id ? state.history[id] : undefined;
  const isSelf = !!chat?.isSelf;
  const partnerId = chat && !isGroup && !isSelf ? chat.avatarId : undefined;
  const blocked = !!partnerId && state.blocked.includes(partnerId);

  const send = () => {
    if (!chat) return;
    if (editing) {
      app.editMessage(chat.id, editing.id, text);
      setEditing(null);
      setText('');
      return;
    }
    const quote = replyTo
      ? { id: replyTo.id, senderId: replyTo.senderId, text: replyTo.text ?? replyTo.caption ?? (replyTo.kind === 'voice' ? 'Voice message' : replyTo.kind === 'poll' ? replyTo.poll?.question ?? 'Poll' : 'Photo'), kind: replyTo.kind }
      : undefined;
    if (app.sendMessage(chat.id, text, quote)) {
      setReplyTo(null);
      setText('');
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
    }
  };

  /** sticker suggestion tapped: send that emoji straight away (as a reply, if one is open) */
  const quickSend = (emoji: string) => {
    if (!chat || editing) return;
    const quote = replyTo
      ? { id: replyTo.id, senderId: replyTo.senderId, text: replyTo.text ?? replyTo.caption ?? (replyTo.kind === 'voice' ? 'Voice message' : replyTo.kind === 'poll' ? replyTo.poll?.question ?? 'Poll' : 'Photo'), kind: replyTo.kind }
      : undefined;
    if (app.sendMessage(chat.id, emoji, quote)) {
      setReplyTo(null);
      setText('');
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
    }
  };
  /** recent media suggestion tapped: the usual preview (caption, HD, send) */
  const pickRecent = (a: RecentAsset) => {
    if (!chat) return;
    if (a.video) {
      setPendingVideo(chat.id, { uri: a.uri, durationSec: a.durationSec, width: a.width, height: a.height });
      nav.push({ pathname: '/video-preview', params: { chatId: chat.id } });
    } else {
      setPendingPhotos(chat.id, [{ uri: a.uri, width: a.width, height: a.height }]);
      nav.push({ pathname: '/media-preview', params: { chatId: chat.id } });
    }
  };

  if (!chat) {
    return (
      <Screen>
        <Header title="Chat" />
        <EmptyState icon={MessageCircleOff} title="This chat isn't available" sub="It may have been deleted, or the link you opened is invalid." />
      </Screen>
    );
  }

  const other = getPerson(chat.avatarId);
  const pending = messages.filter((m) => m.senderId === 'me' && m.status === 'pending').length;
  const call = (media: 'voice' | 'video') => (blocked ? app.toast(`Unblock ${firstName(chat.avatarId)} to call`) : startCall(chat.avatarId, media));

  // live: real typing / presence events; demo: simulated
  const live = state.live;
  const seen = live && partnerId ? state.presence[partnerId] : undefined;
  const online = live ? !!seen?.online : !!other.online;
  const lastSeen = online ? 'online' : !live ? 'last seen today at 9:12' : seen?.lastSeenAt ? `last seen ${formatStamp(seen.lastSeenAt, nowMs())}` : '';
  const groupTyping = live ? (chat.typing && chat.typingUserId ? `${firstName(chat.typingUserId)} is typing` : null) : typingPhase ? 'Rohan is typing' : null;
  const members = chat.memberIds.filter((m) => m !== 'me');
  const sel = selectionActions(pickedMsgs, nowMs(), { canSend: !chat.left && !blocked });
  const presence = blocked || chat.left ? null : isGroup
    ? groupTyping
      ? <TypingText prefix={groupTyping} variant="caption" />
      : <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{members.length ? `${members.slice(0, 4).map(firstName).join(', ')}, You` : 'tap here for group info'}</AppText>
    : chat.typing && (live || typingPhase)
      ? <TypingText variant="caption" />
      : lastSeen ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{lastSeen}</AppText> : null;

  const onAction = async (a: MessageAction, m: Message) => {
    setSelected(null);
    switch (a) {
      case 'reply': setEditing(null); setReplyTo(m); break;
      case 'edit': setReplyTo(null); setEditing(m); setText(m.text ?? ''); break;
      case 'copy':
        await Clipboard.setStringAsync(m.text ?? m.caption ?? '');
        app.toast('Message copied');
        break;
      case 'star': app.toggleStar(chat.id, m.id); app.toast(m.starred ? 'Removed from starred' : 'Added to starred ⭐'); break;
      case 'forward': nav.push({ pathname: '/forward', params: { from: chat.id, ids: m.id } }); break;
      case 'select': setPicked([m.id]); break;
      case 'pin': app.toast('Message pinned 📌'); break;
      case 'info': app.toast(STATUS_TEXT[m.status ?? 'sent']); break;
      case 'deleteMe': app.deleteMessage(chat.id, m.id, false); app.toast('Deleted for you'); break;
      case 'deleteAll': app.deleteMessage(chat.id, m.id, true); app.toast('Deleted for everyone'); break;
    }
  };

  const onLongPress = (m: Message, album?: Message[], at?: BubbleAnchor) => {
    if (!isSelectable(m)) return;
    if (selecting) return togglePick(m, album);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    setPicked(idsOf(m, album));
    setAnchor(at && !album ? { ...at, id: m.id } : null);
  };

  /* ---------------- selection action bar ---------------- */
  const selReply = () => { const m = pickedMsgs[0]; endSelection(); setEditing(null); setReplyTo(m); };
  const selStar = () => {
    const star = sel.star === 'star';
    for (const m of pickedMsgs) if (!m.deleted && !!m.starred !== star) app.toggleStar(chat.id, m.id);
    app.toast(star ? 'Added to starred ⭐' : 'Removed from starred');
    endSelection();
  };
  const selCopy = async () => {
    const text = copyText(pickedMsgs, (id) => (id === 'me' ? state.profile.name || 'You' : getPerson(id).name));
    await Clipboard.setStringAsync(text);
    app.toast(pickedMsgs.length > 1 ? `${pickedMsgs.length} messages copied` : 'Copied');
    endSelection();
  };
  /** the one forward path: selection bar and the quick ↪ beside media (encrypted again for each chat) */
  const forwardIds = (ids: string[]) => {
    if (ids.length > MAX_FORWARD) return app.toast(`Forward up to ${MAX_FORWARD} messages at a time`);
    nav.push({ pathname: '/forward', params: { from: chat.id, ids: ids.join(',') } });
  };
  const selForward = () => { forwardIds(pickedMsgs.map((m) => m.id)); endSelection(); };
  const selDelete = (everyone: boolean) => {
    const n = pickedMsgs.length;
    for (const m of pickedMsgs) app.deleteMessage(chat.id, m.id, everyone);
    app.toast(everyone ? (n > 1 ? `Deleted ${n} messages for everyone` : 'Deleted for everyone') : (n > 1 ? `Deleted ${n} messages for you` : 'Deleted for you'));
    endSelection();
  };
  const nameOf = (uid: string) => (uid === 'me' ? state.profile.name || 'You' : getPerson(uid).name);
  const selReact = (m: Message, emoji: string) => { app.react(chat.id, m.id, emoji); endSelection(); };
  const selInfo = () => { const m = pickedMsgs[0]; endSelection(); nav.push({ pathname: '/message-info', params: { chatId: chat.id, id: m.id } }); };
  const selShare = async () => {
    const list = pickedMsgs;
    endSelection();
    try {
      const r = await shareMessages(list, nameOf);
      if (r === 'not_downloaded') app.toast('Download it first, then share');
      else if (r === 'unavailable') app.toast('Sharing isn’t available on this phone');
    } catch {
      app.toast('Couldn’t share');
    }
  };
  const selPin = () => {
    const m = pickedMsgs[0];
    const unpin = pinnedId === m.id;
    pinnedMessages.set(chat.id, unpin ? null : m.id);
    app.toast(unpin ? 'Message unpinned' : 'Message pinned 📌');
    endSelection();
  };
  const selEdit = () => { const m = pickedMsgs[0]; endSelection(); setReplyTo(null); setEditing(m); setText(m.text ?? ''); };
  const selMenu: MenuItem[] = [
    ...(sel.info ? [{ label: 'Info', onPress: selInfo }] : []),
    ...(sel.edit ? [{ label: 'Edit', onPress: selEdit }] : []),
    ...(sel.share ? [{ label: 'Share', onPress: () => void selShare() }] : []),
    ...(sel.pin ? [{ label: pinnedId === pickedMsgs[0]?.id ? 'Unpin' : 'Pin', onPress: selPin }] : []),
    // report what someone else sent (the selected messages are attached from this phone)
    ...(!isSelf && pickedMsgs.some((m) => m.senderId !== 'me') ? [{ label: 'Report', onPress: () => {
      const sender = pickedMsgs.find((m) => m.senderId !== 'me')!.senderId;
      setReport({ type: 'message', chatId: chat.id, userId: isGroup ? sender : partnerId, name: firstName(sender), messages: pickedMsgs });
      endSelection();
    } }] : []),
  ];
  // the pinned message's banner (hidden when it's not loaded here, or was deleted)
  const pinnedMsg = pinnedId ? messages.find((m) => m.id === pinnedId && !m.deleted) : undefined;
  const jumpToPinned = () => {
    if (pinnedMsg) jumpTo(pinnedMsg.id);
  };
  const reactTarget = sel.react && anchor && pickedMsgs.length === 1 && anchor.id === pickedMsgs[0].id ? pickedMsgs[0] : null;

  const menu: MenuItem[] = [
    ...([isGroup
      ? { label: 'Group info', icon: Users, onPress: () => nav.push({ pathname: '/group-info/[id]', params: { id: chat.id } }) }
      : { label: 'View contact', icon: Info, onPress: () => nav.push({ pathname: '/contact-info/[id]', params: { id: chat.id } }) }]),
    { label: chat.muted ? 'Unmute notifications' : 'Mute notifications', icon: chat.muted ? Bell : BellOff, onPress: () => app.toggleMuteChat(chat.id) },
    { label: 'Starred messages', icon: Star, onPress: () => nav.push('/starred') },
    { label: 'Disappearing messages', icon: Timer, onPress: () => nav.push({ pathname: '/disappearing', params: { chatId: chat.id } }) },
    { label: 'Wallpaper', icon: Palette, onPress: () => nav.push({ pathname: '/wallpaper', params: { chatId: chat.id } }) },
    ...(wall.override ? [{ label: 'Reset wallpaper', icon: Eraser, onPress: () => { void wallpaperStore.setChat(chat.id, null); app.toast('This chat now uses your default wallpaper'); } }] : []),
    { label: 'Media, links and docs', icon: Info, onPress: () => nav.push({ pathname: '/chat-media', params: { chatId: chat.id } }) },
    ...(live ? [] : [{ label: state.online ? 'Simulate offline' : 'Go online', icon: state.online ? WifiOff : Wifi, onPress: () => app.setOnline(!state.online) }]),
    { label: chat.archived ? 'Unarchive chat' : 'Archive chat', icon: chat.archived ? ArchiveRestore : Archive, onPress: () => app.archiveChats([chat.id], !chat.archived) },
    { label: 'Clear chat', icon: Eraser, onPress: () => setConfirm('clear') },
    ...(partnerId ? [{ label: blocked ? `Unblock ${firstName(partnerId)}` : `Block ${firstName(partnerId)}`, icon: Ban, danger: !blocked, onPress: () => app.toggleBlock(partnerId) }] : []),
    ...(isSelf ? [] : [{
      label: isGroup ? 'Report group' : `Report ${firstName(partnerId!)}`,
      icon: Flag,
      danger: true,
      onPress: () => setReport({ type: isGroup ? 'group' : 'user', chatId: chat.id, userId: partnerId, name: isGroup ? chat.title : firstName(partnerId!), messages }),
    }]),
    isGroup && !chat.left
      ? { label: 'Exit group', icon: LogOut, danger: true, onPress: () => setConfirm('exit') }
      : { label: isGroup ? 'Delete group' : 'Delete chat', icon: Trash2, danger: true, onPress: () => setConfirm('delete') },
  ];
  const deleteAndLeave = () => {
    const chatId = chat.id;
    setConfirm(null);
    nav.back();
    // delete after the pop animation starts, so this screen never flashes "Chat not found"
    setTimeout(() => app.deleteChats([chatId]), 250);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {/* Header */}
      <View style={{ paddingTop: insets.top, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        {selecting ? (
          <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
            <IconButton icon={ArrowLeft} label="Clear selection" onPress={endSelection} />
            <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 19, marginLeft: 6 }} accessibilityLiveRegion="polite" accessibilityLabel={`${sel.count} selected`}>
              {String(sel.count)}
            </AppText>
            {sel.reply ? <IconButton icon={Reply} label="Reply" onPress={selReply} /> : null}
            {sel.star ? <IconButton icon={sel.star === 'star' ? Star : StarOff} label={sel.star === 'star' ? 'Star' : 'Unstar'} onPress={selStar} /> : null}
            {sel.copy ? <IconButton icon={Copy} label="Copy" onPress={() => void selCopy()} /> : null}
            <IconButton icon={Trash2} label="Delete" onPress={() => setDeleteOpen(true)} />
            {sel.forward ? <IconButton icon={Forward} label="Forward" onPress={selForward} /> : null}
            {sel.count === 1 && selMenu.length ? <IconButton icon={EllipsisVertical} label="More options" onPress={() => setSelMenuOpen(true)} /> : null}
          </View>
        ) : (
        <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
          <IconButton icon={ArrowLeft} label="Back" onPress={nav.back} />
          <Pressable
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 }}
            accessibilityRole="button"
            accessibilityLabel={isGroup ? `${chat.title}, group info` : `${chat.title}, contact info`}
            onPress={() => nav.push(isGroup ? { pathname: '/group-info/[id]', params: { id: chat.id } } : { pathname: '/contact-info/[id]', params: { id: chat.id } })}
          >
            <View>
              <Avatar id={chat.avatarId} size={40} online={!isGroup && online && !blocked} bg={colors.surface} />
              {/* disappearing messages on: a small timer badge on the photo, like WhatsApp */}
              {chat.disappearingSeconds ? (
                <View accessibilityLabel={`Disappearing messages: ${timerLabel(chat.disappearingSeconds)}`} style={{ position: 'absolute', left: -2, bottom: -2, width: 18, height: 18, borderRadius: 9, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}>
                  <Timer size={10} color="#fff" strokeWidth={2.4} />
                </View>
              ) : null}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16, flexShrink: 1 }} numberOfLines={1}>{isSelf ? `${state.profile.name} (You)` : chat.title}</AppText>
                {chat.muted ? <BellOff size={14} color={colors.textSecondary} accessibilityLabel="Muted" /> : null}
              </View>
              {isSelf ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>Message yourself</AppText> : presence}
            </View>
          </Pressable>
          {isSelf ? null : <IconButton icon={Video} label="Video call" onPress={() => call('video')} />}
          {isSelf ? null : <IconButton icon={Phone} label="Voice call" onPress={() => call('voice')} />}
          <IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenuOpen(true)} />
        </View>
        )}
      </View>

      {pinnedMsg ? (
        <Pressable onPress={jumpToPinned} accessibilityRole="button" accessibilityLabel={`Pinned message: ${pinnedMsg.text || pinnedMsg.caption || pinnedMsg.media?.fileName || 'photo'}. Go to message`}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 16, paddingRight: 4, paddingVertical: 6, backgroundColor: pressed ? colors.raised : colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border })}>
          <Pin size={16} color={colors.accentText} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5 }} color={colors.accentText}>{pinnedMsg.senderId === 'me' ? 'You' : firstName(pinnedMsg.senderId)}</AppText>
            <AppText numberOfLines={1} style={{ fontSize: 14 }} color={colors.textSecondary}>
              {pinnedMsg.text || pinnedMsg.caption || (pinnedMsg.kind === 'image' ? '📷 Photo' : pinnedMsg.kind === 'video' ? '🎥 Video' : pinnedMsg.kind === 'document' ? `📄 ${pinnedMsg.media?.fileName ?? 'Document'}` : pinnedMsg.kind === 'voice' ? '🎤 Voice message' : pinnedMsg.kind === 'poll' ? '📊 Poll' : 'Message')}
            </AppText>
          </View>
          <IconButton icon={X} label="Unpin" onPress={() => { pinnedMessages.set(chat.id, null); app.toast('Message unpinned'); }} />
        </Pressable>
      ) : null}

      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <View style={{ flex: 1 }}>
          <ChatWallpaper setting={wall.setting} scheme={wall.scheme} />
          <FlatList
            ref={listRef}
            data={rows}
            keyExtractor={(r) => r.key}
            contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 12, flexGrow: 1 }}
            onContentSizeChange={() => {
              const newest = messages.at(-1)?.id;
              if (newest === scrolledTo.current) return;
              const first = scrolledTo.current === undefined;
              scrolledTo.current = newest;
              listRef.current?.scrollToEnd({ animated: !first });
            }}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            onScroll={(e) => { if (e.nativeEvent.contentOffset.y < 120 && history?.hasMore) app.loadOlder(chat.id); }}
            scrollEventThrottle={120}
            onScrollBeginDrag={() => setAnchor(null)}
            onScrollToIndexFailed={(info) => {
              listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
              setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.4, animated: true }), 250);
            }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            ListHeaderComponent={
              <View style={{ paddingTop: 4 }}>
                {history?.loading ? (
                  <View style={{ alignItems: 'center', paddingVertical: 10 }} accessibilityLabel="Loading earlier messages">
                    <ActivityIndicator color={colors.accentText} />
                  </View>
                ) : null}
                {chat.e2ee && !history?.hasMore ? <EncryptionNotice peerId={partnerId} /> : null}
                {chat.type === 'group' && !history?.hasMore ? <GroupIntro chat={chat} /> : null}
              </View>
            }
            ListEmptyComponent={
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingTop: 80 }}>
                <Avatar id={chat.avatarId} size={72} />
                <AppText variant="bodyStrong">Say hi to {firstName(chat.avatarId)} 👋</AppText>
                <AppText variant="caption" color={colors.textSecondary}>Messages you send appear here</AppText>
              </View>
            }
            renderItem={({ item: row, index }) => {
              const item = row.message;
              const prev = rows[index - 1]?.album?.at(-1) ?? rows[index - 1]?.message;
              const first = !prev || prev.senderId !== item.senderId || prev.kind === 'system' || prev.kind === 'call' || item.kind === 'call' || !!item.dayLabel;
              if (item.kind === 'call') {
                return (
                  <View>
                    {item.dayLabel ? <DayDivider label={item.dayLabel} /> : null}
                    <CallBubble m={item} first={first} onCall={(pid, media) => (blocked ? app.toast(`Unblock ${firstName(chat.avatarId)} to call`) : startCall(pid, media))} />
                  </View>
                );
              }
              return (
                <View>
                  {item.dayLabel ? <DayDivider label={item.dayLabel} /> : null}
                  <MessageBubble
                    message={item}
                    album={row.album}
                    isGroup={isGroup}
                    first={first}
                    onLongPress={onLongPress}
                    onVote={app.vote}
                    animateIn={!openedWith.has(item.id)}
                    selecting={selecting}
                    selected={selecting && (row.album ? row.album.every((x) => picked!.includes(x.id)) : picked!.includes(item.id))}
                    selectedIds={row.album && selecting ? picked! : undefined}
                    onPress={togglePick}
                    onQuickForward={(m, album) => forwardIds(idsOf(m, album))}
                    highlight={flash && (item.id === flash.id || row.album?.some((x) => x.id === flash.id)) ? flash.n : 0}
                    onReact={(m, e) => app.react(m.chatId, m.id, e)}
                    onQuotePress={(qid) => { if (!jumpTo(qid)) app.toast('That message isn’t loaded here'); }}
                    onOpenMedia={(m, uri) => nav.push({ pathname: '/media-viewer', params: { uri, mime: m.media?.mimeType ?? 'image/jpeg', title: m.senderId === 'me' ? 'You' : firstName(m.senderId), chatId: m.chatId, id: m.id } })}
                  />
                </View>
              );
            }}
          />
        </View>

        {/* Offline queue banner */}
        {!state.online ? (
          <View style={{ alignItems: 'center', paddingTop: 6, backgroundColor: colors.bg }}>
            <Pressable
              onPress={() => { app.setOnline(true); if (!live) app.toast('Reconnected — sending queued messages'); }}
              accessibilityRole="button"
              accessibilityLabel="You're offline. Reconnect"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 })}
            >
              <WifiOff size={14} color={colors.accentText} />
              <AppText variant="caption" color={colors.textSecondary}>
                You’re offline{pending ? ` · ${pending} queued` : ''} ·{' '}
                <AppText variant="caption" color={colors.accentText} style={{ fontFamily: fonts.semibold }}>Reconnect</AppText>
              </AppText>
            </Pressable>
          </View>
        ) : pending ? (
          <View style={{ alignItems: 'center', paddingTop: 6, backgroundColor: colors.bg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Wifi size={13} color={colors.success} />
              <AppText variant="caption" color={colors.textSecondary}>Sending {pending} queued…</AppText>
            </View>
          </View>
        ) : null}

        {composer.recording ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }} accessibilityLiveRegion="polite">
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger }} />
            <AppText style={{ flex: 1, fontFamily: fonts.medium }}>
              Recording {Math.floor(composer.recordingSec / 60)}:{String(composer.recordingSec % 60).padStart(2, '0')} · tap the mic to send
            </AppText>
            <Pressable onPress={() => void composer.cancelRecording()} accessibilityRole="button" hitSlop={8}>
              <AppText style={{ fontFamily: fonts.semibold }} color={colors.danger}>Cancel</AppText>
            </Pressable>
          </View>
        ) : null}
        {chat.left ? (
          <View style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: (kbVisible ? 0 : insets.bottom) + 14, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, alignItems: 'center', gap: 10 }}>
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>
              You can’t send messages to this group because you’re no longer a participant.
            </AppText>
            <Pressable onPress={() => setConfirm('delete')} accessibilityRole="button" hitSlop={8}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.danger}>Delete group</AppText>
            </Pressable>
          </View>
        ) : isGroup && chat.adminOnlyMessages && !chat.adminIds?.includes('me') ? (
          // Group permissions › Send new messages: Only admins
          <View style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: (kbVisible ? 0 : insets.bottom) + 14, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, alignItems: 'center', gap: 6 }}>
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>
              Only <AppText variant="caption" color={colors.accentText} style={{ fontFamily: fonts.semibold }} onPress={() => nav.push({ pathname: '/group-info/[id]', params: { id: chat.id } })}>admins</AppText> can send messages
            </AppText>
          </View>
        ) : (
        <InputBar
          value={text}
          onChangeText={onChangeText}
          onSend={send}
          onAttach={() => setAttachOpen((o) => !o)}
          onCamera={() => void composer.pickImage('camera')}
          onMic={() => void (composer.recording ? composer.stopAndSend() : composer.startRecording())}
          attachOpen={attachOpen}
          replyTo={replyTo}
          editing={editing}
          onCancelContext={() => { setReplyTo(null); if (editing) { setEditing(null); setText(''); } }}
          bottomInset={kbVisible ? 0 : insets.bottom}
          blockedName={blocked ? firstName(chat.avatarId) : undefined}
          onUnblock={() => partnerId && app.toggleBlock(partnerId)}
          onQuickSend={quickSend}
          onPickRecent={pickRecent}
        />
        )}
      </KeyboardAvoidingView>

      <PopupMenu visible={menuOpen} onClose={() => setMenuOpen(false)} items={menu} />
      <PopupMenu visible={selMenuOpen && selecting} onClose={() => setSelMenuOpen(false)} items={selMenu} />
      {reactTarget && anchor ? (
        <ReactionBar
          anchor={anchor}
          current={reactTarget.reactions?.find((r) => r.mine)?.emoji}
          topLimit={insets.top + 62 + (pinnedMsg ? 52 : 0)}
          onReact={(e) => selReact(reactTarget, e)}
          onMore={() => { setPickerFor(reactTarget); setAnchor(null); }}
        />
      ) : null}
      <EmojiPickerSheet
        visible={!!pickerFor}
        current={pickerFor?.reactions?.find((r) => r.mine)?.emoji}
        onPick={(e) => { if (pickerFor) selReact(pickerFor, e); setPickerFor(null); }}
        onClose={() => setPickerFor(null)}
      />
      <ChoiceDialog
        visible={deleteOpen && selecting}
        title={sel.count > 1 ? `Delete ${sel.count} messages?` : 'Delete message?'}
        message={sel.deleteForEveryone ? undefined : 'They’ll be removed from this phone only.'}
        choices={[
          ...(sel.deleteForEveryone ? [{ label: 'Delete for everyone', onPress: () => selDelete(true), danger: true }] : []),
          { label: 'Delete for me', onPress: () => selDelete(false), danger: !sel.deleteForEveryone },
        ]}
        onCancel={() => setDeleteOpen(false)}
      />
      <ConfirmDialog
        visible={confirm === 'clear'}
        title="Clear this chat?"
        message="All messages in this chat will be removed from this device."
        option={{ label: 'Keep starred messages', value: keepStarred, onChange: setKeepStarred }}
        confirmLabel="Clear chat"
        onCancel={() => setConfirm(null)}
        onConfirm={() => { app.clearChat(chat.id, keepStarred); setReplyTo(null); setConfirm(null); }}
      />
      <ConfirmDialog
        visible={confirm === 'delete'}
        title={isGroup ? `Delete “${chat.title}”?` : `Delete chat with ${chat.title}?`}
        message="Messages will be removed from this device. Anything still waiting to send is cancelled."
        confirmLabel={isGroup ? 'Delete group' : 'Delete chat'}
        onCancel={() => setConfirm(null)}
        onConfirm={deleteAndLeave}
      />
      <ConfirmDialog
        visible={confirm === 'exit'}
        title={`Exit “${chat.title}”?`}
        message="Only group admins will be notified that you left the group."
        confirmLabel="Exit group"
        onCancel={() => setConfirm(null)}
        onConfirm={() => { app.exitGroup(chat.id); setConfirm(null); }}
      />
      <AttachSheet
        visible={attachOpen}
        onClose={() => setAttachOpen(false)}
        onPick={(k, label) => {
          setAttachOpen(false);
          if (k === 'gallery' || k === 'camera') void composer.pickImage(k);
          else if (k === 'document') void composer.pickDocument();
          else app.toast(`${label} sharing is coming soon`);
        }}
      />
      <MessageActionSheet
        message={selected}
        isGroup={isGroup}
        onClose={() => setSelected(null)}
        onAction={onAction}
        onReact={(emoji, m) => { app.react(chat.id, m.id, emoji); setSelected(null); }}
      />

      <ReportSheet target={report} onClose={() => setReport(null)} />
    </View>
  );
}
