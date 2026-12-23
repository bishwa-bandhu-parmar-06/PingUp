import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, BackHandler, FlatList, KeyboardAvoidingView, Pressable, TextInput, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { setViewingChat } from '@/lib/notifier';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import {
  Archive, ArchiveRestore, ArrowLeft, Ban, ChevronDown, ChevronUp, Copy, Flag, Pin, Reply, Search, Share2, StarOff, Bell, BellOff, EllipsisVertical, Eraser, Forward, Info, LogOut, MessageCircleOff, Palette, Phone, Send, Square, Star, Timer, Trash2, UserX, Users, Video, Wifi, WifiOff, X,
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
import { AttachSheet, ChoiceDialog, ConfirmDialog, PopupMenu, type MenuItem } from '@/components/Sheets';
import { LiveVoiceNote } from '@/components/VoiceNote';
import { MuteChatDialog } from '@/components/MuteChatDialog';
import { firstName, getPerson, savedNameOf } from '@/data/people';
import type { Message } from '@/data/types';
import { startCall } from '@/lib/calls';
import { callRowsFor, mergeByTime } from '@/lib/callEvents';
import { CallBubble } from '@/components/CallBubble';
import { useChatLock, useLockHold } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { useKeyboardVisible } from '@/lib/useKeyboardVisible';
import { useMediaComposer } from '@/lib/useMediaComposer';
import { groupAlbums, type Row as AlbumRow } from '@/lib/mediaLayout';
import { copyText, EDIT_WINDOW_MS, isSelectable, MAX_FORWARD, selectedInOrder, selectionActions, toggleSelection } from '@/lib/selection';
import { PIN_DURATIONS, pinnedMessages, type PinDuration } from '@/lib/pinnedMessage';
import { chatDrafts, chatFocus, firstUnreadId, isNearBottom, searchChat } from '@/lib/chatExtras';
import { useChatExport } from '@/lib/useChatExport';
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

/** 07 · 1-to-1 chat 08 · Attachment sheet 09 · Long-press actions 10 · Group chat Send flow: clock (queued) → ✓
 *  sent → ✓✓ delivered → ✓✓ read. Starts offline: tap "Reconnect". */
export default function ChatScreen() {
  const params = useLocalSearchParams<{ id: string; search?: string }>();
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
  // "N unread messages" divider: where the unread part started when the chat was opened (fixed until you leave)
  const [unreadAtOpen] = useState(() => (id ? state.chats.find((c) => c.id === id)?.unread ?? 0 : 0));
  const [dividerId] = useState(() => firstUnreadId(messages, unreadAtOpen));
  /** is the list scrolled to (near) the newest message? Only then do new messages pull it down */
  const atBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  /** messages from others that arrived while scrolled up (the ↓ button's badge) */
  const [newBelow, setNewBelow] = useState(0);
  const scrollToNewest = () => {
    listRef.current?.scrollToEnd({ animated: true });
    atBottom.current = true;
    setNewBelow(0);
    setShowJump(false);
  };
  /** Search in chat (⋮ › Search): the query, its hits (oldest first) and the one shown */
  // Contact / group info › Search opens the chat with its search bar
  const [searchQ, setSearchQ] = useState<string | null>(() => (params.search === '1' ? '' : null));
  const [hit, setHit] = useState(0);
  /** pin: which message is waiting for its duration (24 h / 7 d / 30 d) */
  const [pinFor, setPinFor] = useState<Message | null>(null);
  const [blockAsk, setBlockAsk] = useState(false);
  /** ⋮ › Mute notifications: 8 hours / 1 week / Always */
  const [muteAsk, setMuteAsk] = useState(false);
  /** "not in your contacts" safety card dismissed for this visit */
  const [strangerOk, setStrangerOk] = useState(false);
  /** hold-to-record: the finger's slide (for the hint) while the mic is held */
  const [holding, setHolding] = useState<{ dx: number; dy: number } | null>(null);
  const { exportChat, exporting } = useChatExport();

  // the unsent text is kept per chat (survives leaving the chat and a theme change re-creating the screen)
  const [text, setText] = useState(() => (id ? chatDrafts.get(id) : ''));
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
  useEffect(() => {
    // an edit in progress isn't a draft (its text is the old message's)
    if (id && !editing) chatDrafts.set(id, text);
  }, [id, text, editing]);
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
      // the 15-minute edit window is checked again on save (the edit bar may have been open a while);
      // other phones reject a late edit as well
      if (nowMs() - editing.createdAt >= EDIT_WINDOW_MS) {
        app.toast('This message can no longer be edited');
        setEditing(null);
        setText('');
        return;
      }
      // unchanged text: just close the edit bar (no "Edited" label, nothing sent)
      if (text.trim() !== (editing.text ?? '').trim()) app.editMessage(chat.id, editing.id, text);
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
      setTimeout(scrollToNewest, 80);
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
      setTimeout(scrollToNewest, 80);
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
  // a locked chat opened without unlocking: render nothing while the effect above redirects to the check
  if (isLockedChat && !lockState.unlocked) return <Screen>{null}</Screen>;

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
    endSelection();
    if (pinnedId === m.id) {
      pinnedMessages.set(chat.id, null);
      app.toast('Message unpinned');
    } else setPinFor(m); // → "Choose how long your pin lasts"
  };
  const pinWithDuration = (d: PinDuration) => {
    if (!pinFor) return;
    pinnedMessages.set(chat.id, pinFor.id, d);
    setPinFor(null);
    // pins aren't part of the encrypted protocol yet: say plainly that only this phone shows it
    app.toast(`Pinned on this phone for ${PIN_DURATIONS.find((x) => x.value === d)?.label ?? '7 days'} 📌`);
  };
  /** block / unblock needs the server: offline it would only look blocked on this phone */
  const doBlock = () => {
    setBlockAsk(false);
    if (!partnerId) return;
    if (!state.online) return app.toast('You’re offline. Try again when you’re connected');
    app.toggleBlock(partnerId);
    app.toast(blocked ? `${firstName(partnerId)} unblocked` : `${firstName(partnerId)} blocked`);
  };
  /* ---------------- search in chat ---------------- */
  const hits = searchQ ? searchChat(messages, searchQ) : [];
  /** `n` counts back from the newest match (0 = newest), wrapping around */
  const showHit = (n: number) => {
    if (!hits.length) return;
    const k = ((n % hits.length) + hits.length) % hits.length;
    setHit(k);
    jumpTo(hits[hits.length - 1 - k]);
  };
  const endSearch = () => { setSearchQ(null); setHit(0); };
  // a stranger's first messages: "not in your contacts" card with Block / Report (WhatsApp's safety tools)
  const stranger = !strangerOk && live && !!partnerId && !blocked && !savedNameOf(partnerId)
    && messages.some((m) => m.senderId === partnerId) && !messages.some((m) => m.senderId === 'me' && m.kind !== 'system');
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
    { label: chat.muted ? 'Unmute notifications' : 'Mute notifications', icon: chat.muted ? Bell : BellOff, onPress: () => (chat.muted ? app.muteChats([chat.id], false) : setMuteAsk(true)) },
    { label: 'Search', icon: Search, onPress: () => { setSearchQ(''); setHit(0); } },
    // this chat's starred messages (the list filters by chatId)
    { label: 'Starred messages', icon: Star, onPress: () => nav.push({ pathname: '/starred', params: { chatId: chat.id } }) },
    { label: 'Disappearing messages', icon: Timer, onPress: () => nav.push({ pathname: '/disappearing', params: { chatId: chat.id } }) },
    { label: 'Wallpaper', icon: Palette, onPress: () => nav.push({ pathname: '/wallpaper', params: { chatId: chat.id } }) },
    ...(wall.override ? [{ label: 'Reset wallpaper', icon: Eraser, onPress: () => { void wallpaperStore.setChat(chat.id, null); app.toast('This chat now uses your default wallpaper'); } }] : []),
    { label: 'Media, links and docs', icon: Info, onPress: () => nav.push({ pathname: '/chat-media', params: { chatId: chat.id } }) },
    ...(live ? [] : [{ label: state.online ? 'Simulate offline' : 'Go online', icon: state.online ? WifiOff : Wifi, onPress: () => app.setOnline(!state.online) }]),
    { label: chat.archived ? 'Unarchive chat' : 'Archive chat', icon: chat.archived ? ArchiveRestore : Archive, onPress: () => app.archiveChats([chat.id], !chat.archived) },
    { label: exporting ? 'Exporting…' : 'Export chat', icon: Share2, onPress: () => void exportChat(chat) },
    { label: 'Clear chat', icon: Eraser, onPress: () => setConfirm('clear') },
    // blocking asks first (WhatsApp); unblocking is immediate
    ...(partnerId ? [{ label: blocked ? `Unblock ${firstName(partnerId)}` : `Block ${firstName(partnerId)}`, icon: Ban, danger: !blocked, onPress: () => (blocked ? doBlock() : setBlockAsk(true)) }] : []),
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
        ) : searchQ !== null ? (
          <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
            <IconButton icon={ArrowLeft} label="Close search" onPress={endSearch} />
            <TextInput
              autoFocus
              value={searchQ}
              onChangeText={(q) => { setSearchQ(q); setHit(0); }}
              onSubmitEditing={() => showHit(hit)}
              placeholder="Search…"
              placeholderTextColor={colors.textSecondary}
              selectionColor={colors.accentText}
              returnKeyType="search"
              accessibilityLabel="Search in this chat"
              style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingHorizontal: 6 }}
            />
            {searchQ.trim() ? (
              <AppText variant="caption" color={colors.textSecondary} accessibilityLiveRegion="polite">
                {hits.length ? `${hit + 1} of ${hits.length}` : 'No results'}
              </AppText>
            ) : null}
            {/* hits run newest → oldest from the bottom, like WhatsApp: ↑ goes further back */}
            <IconButton icon={ChevronUp} label="Older match" onPress={() => showHit(hit + 1)} />
            <IconButton icon={ChevronDown} label="Newer match" onPress={() => showHit(hit - 1)} />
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
              const newestMsg = messages.at(-1);
              const newest = newestMsg?.id;
              if (newest === scrolledTo.current) return;
              const first = scrolledTo.current === undefined;
              scrolledTo.current = newest;
              if (first) {
                // opened with unread messages: start at the "N unread messages" divider, not the very end
                const at = dividerId ? rows.findIndex((r) => r.message.id === dividerId || r.album?.some((x) => x.id === dividerId)) : -1;
                if (at > 0) setTimeout(() => listRef.current?.scrollToIndex({ index: at, viewPosition: 0.15, animated: false }), 0);
                else listRef.current?.scrollToEnd({ animated: false });
                return;
              }
              // reading older messages: a new one doesn't yank the list down — the ↓ button counts it instead
              if (atBottom.current || newestMsg?.senderId === 'me') {
                listRef.current?.scrollToEnd({ animated: true });
                return;
              }
              if (newestMsg && newestMsg.kind !== 'system') setNewBelow((n) => n + 1);
            }}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            onScroll={(e) => {
              const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
              if (contentOffset.y < 120 && history?.hasMore) app.loadOlder(chat.id);
              const near = isNearBottom(contentOffset.y, layoutMeasurement.height, contentSize.height);
              atBottom.current = near;
              // the ↓ button shows a screen or so above the end
              const far = contentSize.height - (contentOffset.y + layoutMeasurement.height) > layoutMeasurement.height * 0.6;
              if (far !== showJump) setShowJump(far);
              if (near && newBelow) setNewBelow(0);
            }}
            scrollEventThrottle={120}
            onScrollBeginDrag={() => setAnchor(null)}
            onScrollToIndexFailed={(info) => {
              listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
              setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.4, animated: true }), 250);
            }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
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
              const unreadHere = !!dividerId && (item.id === dividerId || !!row.album?.some((x) => x.id === dividerId));
              return (
                <View>
                  {item.dayLabel ? <DayDivider label={item.dayLabel} /> : null}
                  {unreadHere ? (
                    <View style={{ alignItems: 'center', marginVertical: 8, marginHorizontal: -12, paddingVertical: 5, backgroundColor: colors.surface }} accessibilityRole="text">
                      <AppText variant="caption" color={colors.accentText} style={{ fontFamily: fonts.semibold }}>
                        {unreadAtOpen === 1 ? '1 unread message' : `${unreadAtOpen} unread messages`}
                      </AppText>
                    </View>
                  ) : null}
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
                    onSwipeReply={chat.left || blocked || (isGroup && chat.adminOnlyMessages && !chat.adminIds?.includes('me')) ? undefined : (m) => { setEditing(null); setReplyTo(m); }}
                    onQuotePress={(qid) => { if (!jumpTo(qid)) app.toast('That message isn’t loaded here'); }}
                    onOpenMedia={(m, uri) => nav.push({ pathname: '/media-viewer', params: { uri, mime: m.media?.mimeType ?? 'image/jpeg', title: m.senderId === 'me' ? 'You' : firstName(m.senderId), chatId: m.chatId, id: m.id } })}
                  />
                </View>
              );
            }}
          />
          {showJump || newBelow ? (
            <Pressable
              onPress={scrollToNewest}
              accessibilityRole="button"
              accessibilityLabel={newBelow ? `${newBelow} new ${newBelow === 1 ? 'message' : 'messages'}. Scroll to the newest` : 'Scroll to the newest message'}
              style={({ pressed }) => ({ position: 'absolute', right: 12, bottom: 12, width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border, elevation: 4 })}
            >
              <ChevronDown size={22} color={colors.textSecondary} />
              {newBelow ? (
                <View style={{ position: 'absolute', top: -6, right: -4, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent }}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 11 }} color={colors.white}>{newBelow > 99 ? '99+' : String(newBelow)}</AppText>
                </View>
              ) : null}
            </Pressable>
          ) : null}
        </View>

        {stranger ? (
          <View style={{ marginHorizontal: 12, marginTop: 6, padding: 12, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <UserX size={16} color={colors.textSecondary} />
              <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1 }}>
                {firstName(partnerId!)} isn’t in your contacts. Only reply if you know them — PingUp will never ask for your code or password.
              </AppText>
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 18 }}>
              <Pressable onPress={() => setBlockAsk(true)} accessibilityRole="button" hitSlop={8}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.danger}>Block</AppText>
              </Pressable>
              <Pressable onPress={() => setReport({ type: 'user', chatId: chat.id, userId: partnerId, name: firstName(partnerId!), messages })} accessibilityRole="button" hitSlop={8}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.danger}>Report</AppText>
              </Pressable>
              <Pressable onPress={() => setStrangerOk(true)} accessibilityRole="button" hitSlop={8}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.accentText}>OK</AppText>
              </Pressable>
            </View>
          </View>
        ) : null}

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
            <AppText style={{ flex: 1, fontFamily: fonts.medium }} numberOfLines={1}>
              {Math.floor(composer.recordingSec / 60)}:{String(composer.recordingSec % 60).padStart(2, '0')}
              {holding
                ? (holding.dx <= -60 ? '  · release to cancel' : holding.dy <= -50 ? '  · release to lock' : '  ‹ slide to cancel · ↑ lock')
                : '  · tap the mic to send'}
            </AppText>
            {holding ? null : (
              <>
                <IconButton icon={Trash2} label="Delete recording" color={colors.danger} onPress={() => void composer.cancelRecording()} />
                <IconButton icon={Square} label="Stop and listen" color={colors.textSecondary} onPress={() => void composer.stopForReview()} />
              </>
            )}
          </View>
        ) : composer.draft ? (
          // stopped to listen first: play it back, then send or delete
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 8, paddingBottom: (kbVisible ? 0 : insets.bottom) + 8, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>
            <IconButton icon={Trash2} label="Delete voice message" color={colors.danger} onPress={composer.discardDraft} />
            <View style={{ flex: 1 }}>
              <LiveVoiceNote id={`draft-${composer.draft.uri}`} senderId="me" bubbleColor={colors.surface} uri={composer.draft.uri} durationSec={composer.draft.ms / 1000} />
            </View>
            <Pressable onPress={composer.sendDraft} accessibilityRole="button" accessibilityLabel="Send voice message"
              style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
              <Send size={20} color={colors.white} />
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
        ) : composer.draft ? null : (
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
          onUnblock={doBlock}
          onQuickSend={quickSend}
          onMicHoldStart={() => { setHolding({ dx: 0, dy: 0 }); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); void composer.startRecording(); }}
          onMicHoldMove={(dx, dy) => setHolding({ dx, dy })}
          onMicHoldEnd={(action) => {
            setHolding(null);
            if (action === 'cancel') void composer.cancelRecording();
            else if (action === 'send') void composer.stopAndSend();
            // 'lock': keeps recording; the bar's 🗑 / ■ and the mic (send) take over
          }}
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
        onPick={(k) => {
          setAttachOpen(false);
          if (k === 'gallery' || k === 'camera') void composer.pickImage(k);
          else if (k === 'document') void composer.pickDocument();
          else if (k === 'poll') nav.push({ pathname: '/create-poll', params: { chatId: chat.id } });
        }}
      />
      <MuteChatDialog visible={muteAsk} onPick={(until) => { setMuteAsk(false); app.muteChat(chat.id, until); }} onCancel={() => setMuteAsk(false)} />
      <ChoiceDialog
        visible={!!pinFor}
        title="Choose how long your pin lasts"
        message="You can unpin at any time. Pins show on this phone only."
        choices={PIN_DURATIONS.map((d) => ({ label: d.label, onPress: () => pinWithDuration(d.value) }))}
        onCancel={() => setPinFor(null)}
      />
      <ConfirmDialog
        visible={blockAsk}
        title={partnerId ? `Block ${firstName(partnerId)}?` : 'Block?'}
        message="Blocked contacts can’t call you or send you messages. They won’t be told you blocked them."
        confirmLabel="Block"
        onCancel={() => setBlockAsk(false)}
        onConfirm={doBlock}
      />
      <ReportSheet target={report} onClose={() => setReport(null)} />
    </View>
  );
}
