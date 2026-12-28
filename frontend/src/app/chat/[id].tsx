import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useShareComposer } from '@/components/ShareCards';
import { contactLabel } from '@/lib/shareCards';
import { ActivityIndicator, BackHandler, FlatList, KeyboardAvoidingView, Pressable, TextInput, View, type TextInputInstance } from 'react-native';
import { router, useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router';
import { setViewingChat } from '@/lib/notifier';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import {
  Archive, ArchiveRestore, ArrowLeft, Ban, Bookmark, ChevronDown, ChevronUp, Copy, Flag, Pin, Reply, Search, Share2, StarOff, Bell, BellOff, EllipsisVertical, Eraser, Forward, Info, LogOut, MessageCircleOff, Palette, Phone, Send, Square, Star, Timer, Trash2, UserX, Users, Video, Wifi, WifiOff, X,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState } from '@/components/Controls';
import { TypingText } from '@/components/Feedback';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { InputBar } from '@/components/InputBar';
import { RequestBar, useComposerExtras } from '@/components/ChatExtras';
import { isMessageRequest } from '@/lib/messageRequests';
import { useScheduled } from '@/lib/scheduledStore';
import { DayDivider, EncryptionNotice, FLASH_MS, MessageBubble, type BubbleAnchor } from '@/components/MessageBubble';
import { GroupIntro } from '@/components/GroupIntro';
import { EmojiPickerSheet, ReactionBar } from '@/components/ReactionBar';
import { ReportSheet, type ReportTarget } from '@/components/ReportSheet';
import { Screen } from '@/components/Screen';
import { AttachSheet, ChoiceDialog, ConfirmDialog, PopupMenu, type MenuItem } from '@/components/Sheets';
import { LiveVoiceNote } from '@/components/VoiceNote';
import { MuteChatDialog } from '@/components/MuteChatDialog';
import { canMarkRead, mergeHits, micHoldAction, queuedCount, quoteOf, quoteText } from '@/components/screenLogic';
import { useAppActive } from '@/components/useAppActive';
import { firstName, getPerson, savedNameOf } from '@/data/people';
import type { Message } from '@/data/types';
import { startCall } from '@/lib/calls';
import { callRowsFor, mergeByTime } from '@/lib/callEvents';
import { useCallDeletions } from '@/lib/callDeletions';
import { callsDeletedRow } from '@/lib/chatCallCore';
import { CallBubble } from '@/components/CallBubble';
import { useAppLock } from '@/lib/appLock';
import { chatLock, useChatLock, useLockHold } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { reminderChatGone } from '@/lib/reminderHooks';
import { useKeyboardVisible } from '@/lib/useKeyboardVisible';
import { useMediaComposer } from '@/lib/useMediaComposer';
import { groupAlbums, type Row as AlbumRow } from '@/lib/mediaLayout';
import { copyText, EDIT_WINDOW_MS, isSelectable, MAX_FORWARD, selectedInOrder, selectionActions, toggleSelection } from '@/lib/selection';
import { canModerate, memberTag, roleOf } from '@/lib/groupRoles';
import { PIN_DURATIONS, pinnedMessages, type PinDuration } from '@/lib/pinnedMessage';
import { nativeNotify } from '@/lib/nativeNotify';
import { chatDrafts, chatFocus, composerSchedule, firstUnreadId, isNearBottom, searchChat } from '@/lib/chatExtras';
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
import { privateReply } from '@/lib/privateReply';
import { scheduleMessageReminder } from '@/lib/messageReminders';
import { mayUnkeep, reminderChoices, validReminderTime } from '@/lib/messageExtras';
import { openNativePicker } from '@/lib/datePicker';
import { useSlowModeWait } from '@/lib/slowModeStore';
import { useIncognitoInput } from '@/lib/incognitoKeyboard';
import { plainPreview } from '@/lib/textFormat';
import { fmtDate, t } from '@/i18n';
import { LockedPane } from '@/components/SplitPane';
import { useLanguageActions } from '@/components/LanguageBits';
import { splitChat, useWideLayout } from '@/lib/splitChat';

const HOLD_HINT = { cancel: ['  · ', 'composer.releaseToCancel'], lock: ['  · ', 'composer.releaseToLock'], send: ['  ‹ ', 'composer.slideToCancel'] } as const;

/** 07 · 1-to-1 chat 08 · Attachment sheet 09 · Long-press actions 10 · Group chat Send flow: clock (queued) → ✓
 *  sent → ✓✓ delivered → ✓✓ read. Starts offline: tap "Reconnect". */
export default function ChatRoute() {
  // another chat opened in the same place ("Show in chat") starts fresh, never with this one's draft or edit
  const { id, search, reminder } = useLocalSearchParams<{ id: string; search?: string; reminder?: string }>();
  const wide = useWideLayout();
  // tablet / unfolded: chats open in the Chats tab's right pane instead (links and notifications land here first)
  useEffect(() => {
    if (!wide || !safeId(id)) return;
    splitChat.select(safeId(id)!, search === '1', reminder === '1');
    router.dismissTo('/chats');
  }, [wide, id, search, reminder]);
  if (wide) return <Screen>{null}</Screen>;
  return <ChatScreen key={id} />;
}

/** The chat itself: its own route on phones, or embedded in the Chats tab's right pane on wide windows. */
export function ChatScreen({ embedded }: { embedded?: { id: string; search?: boolean; reminder?: boolean; onClose: () => void } } = {}) {
  const routeParams = useLocalSearchParams<{ id: string; search?: string; reminder?: string }>();
  const params = embedded ? { id: embedded.id, search: embedded.search ? '1' : undefined } : routeParams;
  const id = safeId(params.id);
  const app = useApp();
  const { state } = app;
  const realInsets = useSafeAreaInsets();
  // the pane reaches the top of the screen but sits above the bottom bar
  const insets = embedded ? { ...realInsets, bottom: 0 } : realInsets;
  const leave = embedded ? embedded.onClose : nav.back;
  const kbVisible = useKeyboardVisible();
  const chat = state.chats.find((c) => c.id === id);
  // a reminder tapped for a chat that's gone: a short note and back, not an empty screen
  const fromReminder = embedded ? !!embedded.reminder : routeParams.reminder === '1';
  const chatFound = !!chat;
  const [reminderWaited, setReminderWaited] = useState(false);
  useEffect(() => {
    if (!fromReminder || chatFound) return;
    const timer = setTimeout(() => setReminderWaited(true), 4000);
    return () => clearTimeout(timer);
  }, [fromReminder, chatFound]);
  const reminderGone = useRef(false);
  const listLoaded = state.chats.length > 0;
  useEffect(() => {
    if (reminderGone.current || !reminderChatGone({ fromReminder, found: chatFound, listLoaded, waited: reminderWaited })) return;
    reminderGone.current = true;
    if (id) chatFocus.take(id);
    app.toast(t('chat.noLongerExists'));
    leave();
  }, [fromReminder, chatFound, listLoaded, reminderWaited, id, app, leave]);
  const messages = useMemo(() => (id ? state.messages[id] ?? [] : []), [state.messages, id]);
  // this chat's calls sit between the messages (WhatsApp's call bubbles), in time order
  const callLogs = state.callLogs;
  const callsDeleted = useCallDeletions();
  const withCalls = useMemo(() => {
    if (!chat) return messages;
    // plus "Call log deleted" where its deleted calls were
    const calls = [...callRowsFor(chat, callLogs), ...callsDeletedRow(chat.id, callsDeleted[chat.id])].sort((a, b) => a.createdAt - b.createdAt);
    return calls.length ? labelDays(mergeByTime(messages, calls), nowMs()) : messages;
  }, [messages, chat, callLogs, callsDeleted]);
  // consecutive photos from one person show as a WhatsApp-style album
  const rows = useMemo(() => groupAlbums(withCalls), [withCalls]);
  /** the photo / video a reply quotes, for its small picture */
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const quotedOf = (m: Message) => (m.replyTo?.kind === 'image' || m.replyTo?.kind === 'video' ? byId.get(m.replyTo.id) : undefined);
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
  const listHeight = useRef(0);
  const contentHeight = useRef(0);
  const [showJump, setShowJump] = useState(false);
  /** messages from others that arrived while scrolled up (the ↓ button's badge) */
  const [newBelow, setNewBelow] = useState(0);
  // after an automatic scroll to the end, keep following it briefly: a bubble that grows as it lays out stays in view
  const pinUntil = useRef(0);
  const toEnd = (animated: boolean, holdMs = 900) => { pinUntil.current = Math.max(pinUntil.current, Date.now() + holdMs); atBottom.current = true; listRef.current?.scrollToEnd({ animated }); };
  const scrollToNewest = () => {
    toEnd(true);
    setNewBelow(0);
    setShowJump(false);
  };
  /** Search in chat (⋮ › Search): the query, its hits (oldest first) and the one shown */
  // Contact / group info › Search opens the chat with its search bar
  const [searchQ, setSearchQ] = useState<string | null>(() => (params.search === '1' ? '' : null));
  const [hit, setHit] = useState(0);
  /** the search text whose matches are being stepped through (the first ↑ goes to the newest) */
  const stepping = useRef<string | null>(null);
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
  // a reply typed into a notification that couldn't be sent from there waits here too
  const [text, setText] = useState(() => (id ? [chatDrafts.get(id), nativeNotify.consumeReplyDraft(id)].filter(Boolean).join('\n') : ''));
  const [attachOpen, setAttachOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Chat lock: a locked chat opened any other way (a link, a notification…) asks first; while it's
  // open it keeps locked chats unlocked, and leaving it (or the app going to the background) locks again
  const lockState = useChatLock();
  const isLockedChat = !!id && lockState.locked.has(id);
  // cold start from a link: the locked list may not be loaded yet, so show nothing until it is
  const lockKnown = chatLock.known(app.callControls.myId, app.state.live);
  useEffect(() => {
    if (id && isLockedChat && !lockState.unlocked && !embedded) router.replace({ pathname: '/chat-unlock', params: { then: id } });
  }, [id, isLockedChat, lockState.unlocked, embedded]);
  // (when it locks again while open, the effect above sends the user to the check)
  useLockHold(isLockedChat && lockState.unlocked, () => {});
  const lang = useLanguageActions(app.toast, app.setTranscript);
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
  // "Show in chat" / a search hit / a quote: an older message is loaded first, then scrolled to
  const loadingFor = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId || !id) return;
    // let the viewer / search page close first, then scroll
    const timer = setTimeout(() => {
      if (jumpTo(focusId)) return void chatFocus.take(id);
      if (loadingFor.current === focusId) return;
      loadingFor.current = focusId;
      void app.loadUntil(id, focusId).catch(() => false).then((loaded) => {
        loadingFor.current = null;
        // loaded: the longer list runs this effect again, which then finds it
        if (loaded || chatFocus.peek(id) !== focusId) return;
        chatFocus.take(id);
        app.toast(t('chat.notOnPhone'));
      });
    }, 350);
    return () => clearTimeout(timer);
    // app is stable enough; re-running on it would only re-arm the same timer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, id, jumpTo]);
  /** scroll to a message, loading it first when it's an older one */
  const goTo = (msgId: string) => { if (id && !jumpTo(msgId)) chatFocus.request(id, msgId); };
  const idsOf = (m: Message, album?: Message[]) => (album ? album.map((x) => x.id) : [m.id]);
  const togglePick = (m: Message, album?: Message[]) => setPicked((p) => (p ? toggleSelection(p, idsOf(m, album)) : p));
  // messages that vanished meanwhile (deleted for everyone…) drop out; nothing left = selection over
  const pickedMsgs = useMemo(() => (picked ? selectedInOrder(messages, picked) : []), [messages, picked]);
  const selecting = pickedMsgs.length > 0;
  const endSelection = () => { setPicked(null); setDeleteOpen(false); setSelMenuOpen(false); setAnchor(null); };
  // Android back: clear the selection first instead of leaving the chat
  useFocusEffect(useCallback(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setPicked(null); setAnchor(null); setSelMenuOpen(false); return true; });
    return () => sub.remove();
  }, [selecting]));
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  /** "Reply privately": the group the quoted message came from */
  const [replyFrom, setReplyFrom] = useState<{ chatId: string; title: string } | null>(null);
  const [remindFor, setRemindFor] = useState<Message | null>(null);
  const searchInput = useRef<TextInputInstance>(null);
  const searchIncognito = useIncognitoInput(searchInput);
  const slowWait = useSlowModeWait(id ?? '', chat?.type === 'group' ? chat.slowModeSeconds : 0, !!chat?.adminIds?.includes('me'));
  // opened by "Reply privately" on a group message: it's quoted here
  useEffect(() => {
    if (!chat || chat.type !== 'direct' || chat.isSelf) return;
    const r = privateReply.take(chat.avatarId);
    if (!r) return;
    setReplyTo(r.message); // eslint-disable-line react-hooks/set-state-in-effect
    setReplyFrom({ chatId: r.fromChatId, title: r.fromTitle });
  }, [chat?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [editing, setEditing] = useState<Message | null>(null);
  const [typingPhase, setTypingPhase] = useState(false);
  const [confirm, setConfirm] = useState<'clear' | 'delete' | 'exit' | null>(null);
  const [keepStarred, setKeepStarred] = useState(true);
  const composer = useMediaComposer(id);
  const share = useShareComposer(id ?? '');

  useEffect(() => { if (id) app.openChat(id); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // read receipts: on open and whenever a new message lands while the chat is on screen
  const lastId = messages.at(-1)?.id;
  const appLocked = useAppLock().locked;
  const seeing = canMarkRead({ focused: useIsFocused(), active: useAppActive(), chatLocked: isLockedChat && !lockState.unlocked, appLocked });
  useEffect(() => { if (id && seeing) app.markRead(id); }, [id, lastId, seeing]); // eslint-disable-line react-hooks/exhaustive-deps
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
  /** close the edit bar and bring back the unsent text it covered */
  const stopEditing = () => {
    if (!editing) return;
    setEditing(null);
    setText(id ? chatDrafts.get(id) : '');
  };
  // whole-history search runs a moment after typing stops; the loaded messages match at once
  const [found, setFound] = useState<{ q: string; hits: { id: string; createdAt: number }[] } | null>(null);
  const searchTerm = searchQ?.trim() ?? '';
  useEffect(() => {
    if (!id || !searchTerm) return;
    let current = true;
    const t = setTimeout(() => {
      app.searchChat(id, searchTerm)
        .then((list) => { if (current) setFound({ q: searchTerm, hits: list.map((m) => ({ id: m.id, createdAt: m.createdAt })) }); })
        .catch(() => {});
    }, 250);
    return () => { current = false; clearTimeout(t); };
  }, [id, searchTerm]); // eslint-disable-line react-hooks/exhaustive-deps
  const onChangeText = (v: string) => {
    setText(v);
    if (id && v && !editing) app.typing(id);
  };

  const isGroup = chat?.type === 'group';
  // groups: who "@" can mention (everyone but me, as I saved them)
  const mentionable = isGroup && chat ? chat.memberIds.filter((m) => m !== 'me').map((m) => { const p = getPerson(m); return { id: m, name: p.name, username: p.username }; }) : undefined;
  const history = id ? state.history[id] : undefined;
  const isSelf = !!chat?.isSelf;
  const partnerId = chat && !isGroup && !isSelf ? chat.avatarId : undefined;
  const blocked = !!partnerId && state.blocked.includes(partnerId);

  /** typed: the box's newest text (the screen may not have redrawn with the last keystrokes yet) */
  const send = (typed?: string) => {
    if (!chat) return;
    const body = typed ?? text;
    if (editing) {
      // the 15-minute edit window is checked again on save (the edit bar may have been open a while);
      // other phones reject a late edit as well
      if (nowMs() - editing.createdAt >= EDIT_WINDOW_MS) {
        app.toast(t('chat.cantEditAnymore'));
        stopEditing();
        return;
      }
      // unchanged text: just close the edit bar (no "Edited" label, nothing sent)
      if (body.trim() !== (editing.text ?? '').trim()) app.editMessage(chat.id, editing.id, body);
      stopEditing();
      return;
    }
    const quote = replyTo ? { ...quoteOf(replyTo), ...(replyFrom ? { fromChatId: replyFrom.chatId, fromTitle: replyFrom.title } : {}) } : undefined;
    if (app.sendMessage(chat.id, body, quote, { linkPreview: extras.previewFor(body) })) {
      setReplyTo(null);
      setReplyFrom(null);
      setText('');
      extras.clear();
      setTimeout(scrollToNewest, 80);
    }
  };
  // link preview card, sticker and GIF tabs
  const extras = useComposerExtras(id, text, {
    sticker: (uri, mimeType, width, height, pack) => { if (chat && app.sendMedia(chat.id, { kind: 'image', uri, mimeType, width, height, sticker: pack ? { pack } : {} })) setTimeout(scrollToNewest, 80); },
    gif: (uri, width, height) => { if (chat && app.sendMedia(chat.id, { kind: 'video', uri, mimeType: 'video/mp4', width, height, gif: true })) setTimeout(scrollToNewest, 80); },
  });
  const scheduledHere = useScheduled().filter((x) => x.chatId === id);
  const request = isMessageRequest(chat, (u) => !!savedNameOf(u)) && !blocked;
  /** hold Send: pick a time for this text */
  const scheduleText = () => {
    if (!chat || editing || !text.trim()) return;
    const quote = replyTo ? { ...quoteOf(replyTo), ...(replyFrom ? { fromChatId: replyFrom.chatId, fromTitle: replyFrom.title } : {}) } : undefined;
    composerSchedule.open(chat.id, quote);
    nav.push({ pathname: '/schedule-message', params: { chatId: chat.id, text: text.slice(0, 4096), fromComposer: '1' } });
  };
  // scheduled from here: the text and the reply quote went with it, so they leave the composer
  useEffect(() => composerSchedule.onDone((done) => {
    if (done !== id) return;
    setText('');
    setReplyTo(null);
    setReplyFrom(null);
    extras.clear();
  }), [id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** sticker suggestion tapped: send that emoji straight away (as a reply, if one is open) */
  const quickSend = (emoji: string) => {
    if (!chat || editing) return;
    const quote = replyTo ? { ...quoteOf(replyTo), ...(replyFrom ? { fromChatId: replyFrom.chatId, fromTitle: replyFrom.title } : {}) } : undefined;
    if (app.sendMessage(chat.id, emoji, quote)) {
      setReplyTo(null);
      setReplyFrom(null);
      setText('');
      setTimeout(scrollToNewest, 80);
    }
  };
  if (!chat) {
    return (
      <Screen>
        <Header title={t('chat.chat')} />
        <EmptyState icon={MessageCircleOff} title={t('chat.unavailableTitle')} sub={t('chat.unavailableSub')} />
      </Screen>
    );
  }
  // a locked chat opened without unlocking: render nothing while the effect above redirects to the check
  if (!lockKnown) return <Screen>{null}</Screen>;
  if (isLockedChat && !lockState.unlocked) return embedded ? <LockedPane id={chat.id} /> : <Screen>{null}</Screen>;

  const other = getPerson(chat.avatarId);
  const pending = queuedCount(messages);
  const call = (media: 'voice' | 'video', personId = chat.avatarId) => {
    if (chat.left) return app.toast(t('chat.cantCallLeft'));
    if (blocked) return app.toast(t('chat.unblockToCall', { name: firstName(chat.avatarId) }));
    startCall(personId, media);
  };

  // live: real typing / presence events; demo: simulated
  const live = state.live;
  const seen = live && partnerId ? state.presence[partnerId] : undefined;
  const online = live ? !!seen?.online : !!other.online;
  const lastSeen = online ? t('common.online') : !live ? t('chat.lastSeenDemo') : seen?.lastSeenAt ? t('chat.lastSeen', { time: formatStamp(seen.lastSeenAt, nowMs()) }) : '';
  const groupTyping = live ? (chat.typing && chat.typingUserId ? t('chat.isTyping', { name: firstName(chat.typingUserId) }) : null) : typingPhase ? t('chat.isTyping', { name: 'Rohan' }) : null;
  const members = chat.memberIds.filter((m) => m !== 'me');
  const senderTag = (uid: string) => memberTag(chat, uid);
  // Group permissions › Send new messages: Only admins
  const canPost = !(isGroup && chat.adminOnlyMessages && !chat.adminIds?.includes('me'));
  const sel = selectionActions(pickedMsgs, nowMs(), {
    canSend: !chat.left && !blocked,
    canReply: canPost,
    // group admins / moderators delete others' messages for everyone
    moderate: isGroup && !chat.left ? (m) => canModerate(roleOf(chat, 'me'), roleOf(chat, m.senderId)) : undefined,
  });
  const presence = blocked || chat.left ? null : isGroup
    ? groupTyping
      ? <TypingText prefix={groupTyping} variant="caption" />
      : <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{members.length ? t('chat.membersAndYou', { names: members.slice(0, 4).map(firstName).join(', ') }) : t('chat.tapGroupInfo')}</AppText>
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
  const startReply = (m: Message) => { stopEditing(); setReplyTo(m); setReplyFrom(null); };
  /** a group message: answer its sender in your 1-to-1 chat, quoting it */
  const selReplyPrivately = async () => {
    const m = pickedMsgs[0];
    endSelection();
    privateReply.set(m.senderId, { message: m, fromChatId: chat.id, fromTitle: chat.title });
    const dm = await app.openChatWith(m.senderId).catch(() => null);
    if (dm) nav.push({ pathname: '/chat/[id]', params: { id: dm } });
    else { privateReply.take(m.senderId); app.toast(t('chat.couldntOpenChat')); }
  };
  const selRemind = () => { const m = pickedMsgs[0]; endSelection(); setRemindFor(m); };
  const remindAt = async (m: Message, at: number) => {
    setRemindFor(null);
    if (!validReminderTime(at, nowMs())) return app.toast(t('chat.pickMinuteAhead'));
    const ok = await scheduleMessageReminder({
      chatId: chat.id, messageId: m.id, at, chatTitle: isSelf ? t('chat.messageYourself') : chat.title,
      sender: m.senderId === 'me' ? t('common.you') : firstName(m.senderId), kind: m.kind, text: m.text ? plainPreview(m.text) : undefined, caption: m.caption ? plainPreview(m.caption) : undefined,
      expiresAt: m.expiresAt,
    });
    if (ok === 'expires') return app.toast(t('chat.reminderAfterExpiry'));
    app.toast(ok ? t('chat.willRemind', { time: fmtDate(at, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }) : t('chat.allowNotifReminders'));
  };
  const remindCustom = (m: Message) => {
    setRemindFor(null);
    const opened = openNativePicker({
      value: new Date(nowMs() + 3_600_000), mode: 'date', minimumDate: new Date(),
      onPick: (day) => openNativePicker({
        value: new Date(nowMs() + 3_600_000), mode: 'time',
        onPick: (t) => void remindAt(m, new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.getHours(), t.getMinutes()).getTime()),
      }),
    });
    if (!opened) app.toast(t('chat.pickShownTime'));
  };
  const selKeep = async () => {
    const m = pickedMsgs[0];
    endSelection();
    const keep = !m.kept;
    if (await app.keepMessage(chat.id, m.id, keep)) app.toast(keep ? t('chat.keptToast') : t('chat.unkeptToast'));
    else app.toast(keep ? t('chat.cantKeep') : t('chat.cantUnkeep'));
  };
  const selReply = () => { const m = pickedMsgs[0]; endSelection(); startReply(m); };
  const selStar = () => {
    const star = sel.star === 'star';
    for (const m of pickedMsgs) if (!m.deleted && !!m.starred !== star) app.toggleStar(chat.id, m.id);
    app.toast(star ? t('chat.starredAdded') : t('chat.starredRemoved'));
    endSelection();
  };
  const selCopy = async () => {
    const text = copyText(pickedMsgs, (id) => (id === 'me' ? state.profile.name || t('common.you') : getPerson(id).name));
    await Clipboard.setStringAsync(text);
    app.toast(pickedMsgs.length > 1 ? t('chat.messagesCopied', { count: pickedMsgs.length }) : t('common.copied'));
    endSelection();
  };
  /** the one forward path: selection bar and the quick ↪ beside media (encrypted again for each chat) */
  const forwardIds = (ids: string[]) => {
    if (ids.length > MAX_FORWARD) return app.toast(t('chat.forwardMax', { max: MAX_FORWARD }));
    nav.push({ pathname: '/forward', params: { from: chat.id, ids: ids.join(',') } });
  };
  const selForward = () => { forwardIds(pickedMsgs.map((m) => m.id)); endSelection(); };
  const selDelete = (everyone: boolean) => {
    const n = pickedMsgs.length;
    for (const m of pickedMsgs) app.deleteMessage(chat.id, m.id, everyone);
    app.toast(everyone ? t('chat.deletedForEveryone', { count: n }) : t('chat.deletedForYou', { count: n }));
    endSelection();
  };
  const nameOf = (uid: string) => (uid === 'me' ? state.profile.name || t('common.you') : getPerson(uid).name);
  const selReact = (m: Message, emoji: string) => { app.react(chat.id, m.id, emoji); endSelection(); };
  const selInfo = () => { const m = pickedMsgs[0]; endSelection(); nav.push({ pathname: '/message-info', params: { chatId: chat.id, id: m.id } }); };
  const selShare = async () => {
    const list = pickedMsgs;
    endSelection();
    try {
      const r = await shareMessages(list, nameOf);
      if (r === 'not_downloaded') app.toast(t('chat.downloadFirst'));
      else if (r === 'unavailable') app.toast(t('chat.sharingUnavailable'));
    } catch {
      app.toast(t('chat.couldntShare'));
    }
  };
  const selPin = () => {
    const m = pickedMsgs[0];
    endSelection();
    if (pinnedId === m.id) {
      pinnedMessages.set(chat.id, null);
      app.toast(t('chat.unpinned'));
    } else setPinFor(m); // → "Choose how long your pin lasts"
  };
  const pinWithDuration = (d: PinDuration) => {
    if (!pinFor) return;
    pinnedMessages.set(chat.id, pinFor.id, d);
    setPinFor(null);
    // pins aren't part of the encrypted protocol yet: say plainly that only this phone shows it
    app.toast(t('chat.pinnedFor', { duration: PIN_DURATIONS.find((x) => x.value === d)?.label ?? t('chat.days', { count: 7 }) }));
  };
  /** block / unblock needs the server: offline it would only look blocked on this phone */
  const doBlock = () => {
    setBlockAsk(false);
    if (!partnerId) return;
    if (!state.online) return app.toast(t('common.offline'));
    app.toggleBlock(partnerId);
    app.toast(blocked ? t('chat.unblockedToast', { name: firstName(partnerId) }) : t('chat.blockedToast', { name: firstName(partnerId) }));
  };
  /* ---------------- search in chat ---------------- */
  const localHits = searchTerm ? new Set(searchChat(messages, searchTerm)) : null;
  const hits = localHits ? mergeHits(messages.filter((m) => localHits.has(m.id)), found?.q === searchTerm ? found.hits : []) : [];
  /** `n` counts back from the newest match (0 = newest), wrapping around */
  const showHit = (n: number) => {
    if (!hits.length) return;
    const k = ((n % hits.length) + hits.length) % hits.length;
    setHit(k);
    stepping.current = searchTerm;
    goTo(hits[hits.length - 1 - k]);
  };
  const endSearch = () => { setSearchQ(null); setHit(0); stepping.current = null; };
  // a stranger's first messages: "not in your contacts" card with Block / Report (WhatsApp's safety tools)
  const stranger = !strangerOk && live && !!partnerId && !blocked && !savedNameOf(partnerId) && chat.accepted !== false
    && messages.some((m) => m.senderId === partnerId) && !messages.some((m) => m.senderId === 'me' && m.kind !== 'system');
  const selEdit = () => { const m = pickedMsgs[0]; endSelection(); setReplyTo(null); setEditing(m); setText(m.text ?? ''); };
  const one = pickedMsgs.length === 1 ? pickedMsgs[0] : undefined;
  const liveMsg = !!one && !one.deleted && one.kind !== 'system' && one.kind !== 'call';
  const canKeep = liveMsg && !isSelf && (one!.kept ? mayUnkeep(one!, 'me', !!chat.adminIds?.includes('me')) : !!one!.expiresAt);
  const selMenu: MenuItem[] = [
    ...(sel.info ? [{ label: t('common.info'), onPress: selInfo }] : []),
    ...(liveMsg ? lang.menuItems(one, endSelection) : []),
    ...(liveMsg && isGroup && one!.senderId !== 'me' && one!.senderId !== 'system' && !blocked ? [{ label: t('chat.replyPrivately'), onPress: () => void selReplyPrivately() }] : []),
    ...(liveMsg && !one!.viewOnce ? [{ label: t('chat.remindMe'), onPress: selRemind }] : []),
    ...(canKeep ? [{ label: one!.kept ? t('chat.unkeep') : t('chat.keepInChat'), onPress: () => void selKeep() }] : []),
    ...(sel.edit ? [{ label: t('common.edit'), onPress: selEdit }] : []),
    ...(sel.share ? [{ label: t('common.share'), onPress: () => void selShare() }] : []),
    ...(sel.pin ? [{ label: pinnedId === pickedMsgs[0]?.id ? t('common.unpin') : t('common.pin'), onPress: selPin }] : []),
    // report what someone else sent (the selected messages are attached from this phone)
    ...(!isSelf && pickedMsgs.some((m) => m.senderId !== 'me') ? [{ label: t('common.report'), onPress: () => {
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
      ? { label: t('chat.groupInfo'), icon: Users, onPress: () => nav.push({ pathname: '/group-info/[id]', params: { id: chat.id } }) }
      : { label: t('chat.viewContact'), icon: Info, onPress: () => nav.push({ pathname: '/contact-info/[id]', params: { id: chat.id } }) }]),
    { label: chat.muted ? t('chat.unmuteNotifications') : t('chat.muteNotifications'), icon: chat.muted ? Bell : BellOff, onPress: () => (chat.muted ? app.muteChats([chat.id], false) : setMuteAsk(true)) },
    { label: t('common.search'), icon: Search, onPress: () => { setSearchQ(''); setHit(0); } },
    // this chat's starred messages (the list filters by chatId)
    { label: t('chat.starredMessages'), icon: Star, onPress: () => nav.push({ pathname: '/starred', params: { chatId: chat.id } }) },
    ...(live && !isSelf && !chat.left && !blocked ? [{ label: scheduledHere.length ? t('misc.scheduledMessagesCount', { count: scheduledHere.length }) : t('misc.scheduledMessages'), icon: Timer, onPress: () => nav.push({ pathname: '/scheduled', params: { chatId: chat.id } }) }] : []),
    { label: t('chat.disappearingMessages'), icon: Timer, onPress: () => nav.push({ pathname: '/disappearing', params: { chatId: chat.id } }) },
    ...(chat.disappearingSeconds || messages.some((m) => m.kept) ? [{ label: t('chat.keptMessages'), icon: Bookmark, onPress: () => nav.push({ pathname: '/starred', params: { chatId: chat.id, kept: '1' } }) }] : []),
    { label: t('chat.wallpaper'), icon: Palette, onPress: () => nav.push({ pathname: '/wallpaper', params: { chatId: chat.id } }) },
    ...(wall.override ? [{ label: t('chat.resetWallpaper'), icon: Eraser, onPress: () => { void wallpaperStore.setChat(chat.id, null); app.toast(t('chat.wallpaperReset')); } }] : []),
    { label: t('chat.mediaLinksDocs'), icon: Info, onPress: () => nav.push({ pathname: '/chat-media', params: { chatId: chat.id } }) },
    ...(live ? [] : [{ label: state.online ? t('chat.simulateOffline') : t('chat.goOnline'), icon: state.online ? WifiOff : Wifi, onPress: () => app.setOnline(!state.online) }]),
    { label: chat.archived ? t('chat.unarchiveChat') : t('chat.archiveChat'), icon: chat.archived ? ArchiveRestore : Archive, onPress: () => app.archiveChats([chat.id], !chat.archived) },
    { label: exporting ? t('chat.exporting') : t('chat.exportChat'), icon: Share2, onPress: () => void exportChat(chat) },
    { label: t('chat.clearChat'), icon: Eraser, onPress: () => setConfirm('clear') },
    // blocking asks first (WhatsApp); unblocking is immediate
    ...(partnerId ? [{ label: blocked ? t('chat.unblockName', { name: firstName(partnerId) }) : t('chat.blockName', { name: firstName(partnerId) }), icon: Ban, danger: !blocked, onPress: () => (blocked ? doBlock() : setBlockAsk(true)) }] : []),
    ...(isSelf ? [] : [{
      label: isGroup ? t('chat.reportGroup') : t('chat.reportName', { name: firstName(partnerId!) }),
      icon: Flag,
      danger: true,
      onPress: () => setReport({ type: isGroup ? 'group' : 'user', chatId: chat.id, userId: partnerId, name: isGroup ? chat.title : firstName(partnerId!), messages }),
    }]),
    isGroup && !chat.left
      ? { label: t('chat.exitGroup'), icon: LogOut, danger: true, onPress: () => setConfirm('exit') }
      : { label: isGroup ? t('chat.deleteGroup') : t('chat.deleteChat'), icon: Trash2, danger: true, onPress: () => setConfirm('delete') },
  ];
  const deleteAndLeave = () => {
    const chatId = chat.id;
    setConfirm(null);
    leave();
    // delete after the pop animation starts, so this screen never flashes "Chat not found"
    setTimeout(() => app.deleteChats([chatId]), 250);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {/* Header */}
      <View style={{ paddingTop: insets.top, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        {selecting ? (
          <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
            <IconButton icon={ArrowLeft} label={t('chat.clearSelection')} onPress={endSelection} />
            <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 19, marginLeft: 6 }} accessibilityLiveRegion="polite" accessibilityLabel={t('common.selected', { count: sel.count })}>
              {String(sel.count)}
            </AppText>
            {sel.reply ? <IconButton icon={Reply} label={t('common.reply')} onPress={selReply} /> : null}
            {sel.star ? <IconButton icon={sel.star === 'star' ? Star : StarOff} label={sel.star === 'star' ? t('common.star') : t('common.unstar')} onPress={selStar} /> : null}
            {sel.copy ? <IconButton icon={Copy} label={t('common.copy')} onPress={() => void selCopy()} /> : null}
            <IconButton icon={Trash2} label={t('common.delete')} onPress={() => setDeleteOpen(true)} />
            {sel.forward ? <IconButton icon={Forward} label={t('common.forward')} onPress={selForward} /> : null}
            {sel.count === 1 && selMenu.length ? <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setSelMenuOpen(true)} /> : null}
          </View>
        ) : searchQ !== null ? (
          <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
            <IconButton icon={ArrowLeft} label={t('chat.closeSearch')} onPress={endSearch} />
            <TextInput
              ref={searchInput}
              autoFocus
              onFocus={searchIncognito.onFocus}
              autoCorrect={searchIncognito.autoCorrect}
              value={searchQ}
              onChangeText={(q) => { setSearchQ(q); setHit(0); }}
              onSubmitEditing={() => showHit(hit)}
              placeholder={t('common.searchEllipsis')}
              placeholderTextColor={colors.textSecondary}
              selectionColor={colors.accentText}
              returnKeyType="search"
              accessibilityLabel={t('chat.searchInChat')}
              style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingHorizontal: 6 }}
            />
            {searchQ.trim() ? (
              <AppText variant="caption" color={colors.textSecondary} accessibilityLiveRegion="polite">
                {hits.length ? t('chat.hitOf', { n: hit + 1, total: hits.length }) : t('chat.noResults')}
              </AppText>
            ) : null}
            {/* hits run newest → oldest from the bottom, like WhatsApp: ↑ goes further back */}
            <IconButton icon={ChevronUp} label={t('chat.olderMatch')} onPress={() => showHit(stepping.current === searchTerm ? hit + 1 : hit)} />
            <IconButton icon={ChevronDown} label={t('chat.newerMatch')} onPress={() => showHit(hit - 1)} />
          </View>
        ) : (
        <View style={{ height: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
          {embedded ? <View style={{ width: 8 }} /> : <IconButton icon={ArrowLeft} label={t('common.back')} onPress={leave} />}
          <Pressable
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 }}
            accessibilityRole="button"
            accessibilityLabel={isGroup ? t('chat.groupInfoA11y', { name: chat.title }) : t('chat.contactInfoA11y', { name: chat.title })}
            onPress={() => nav.push(isGroup ? { pathname: '/group-info/[id]', params: { id: chat.id } } : { pathname: '/contact-info/[id]', params: { id: chat.id } })}
          >
            <View>
              <Avatar id={chat.avatarId} size={40} online={!isGroup && online && !blocked} bg={colors.surface} />
              {/* disappearing messages on: a small timer badge on the photo, like WhatsApp */}
              {chat.disappearingSeconds ? (
                <View accessibilityLabel={t('chat.disappearingA11y', { timer: timerLabel(chat.disappearingSeconds) })} style={{ position: 'absolute', left: -2, bottom: -2, width: 18, height: 18, borderRadius: 9, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}>
                  <Timer size={10} color="#fff" strokeWidth={2.4} />
                </View>
              ) : null}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16, flexShrink: 1 }} numberOfLines={1}>{isSelf ? t('chat.selfTitle', { name: state.profile.name }) : chat.title}</AppText>
                {chat.muted ? <BellOff size={14} color={colors.textSecondary} accessibilityLabel={t('chat.muted')} /> : null}
              </View>
              {isSelf ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{t('chat.messageYourself')}</AppText> : presence}
            </View>
          </Pressable>
          {isSelf || chat.left ? null : <IconButton icon={Video} label={t('chat.videoCall')} onPress={() => call('video')} />}
          {isSelf || chat.left ? null : <IconButton icon={Phone} label={t('chat.voiceCall')} onPress={() => call('voice')} />}
          <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenuOpen(true)} />
        </View>
        )}
      </View>

      {pinnedMsg ? (
        <Pressable onPress={jumpToPinned} accessibilityRole="button" accessibilityLabel={t('chat.pinnedA11y', { text: quoteText(pinnedMsg) })}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 16, paddingRight: 4, paddingVertical: 6, backgroundColor: pressed ? colors.raised : colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border })}>
          <Pin size={16} color={colors.accentText} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5 }} color={colors.accentText}>{pinnedMsg.senderId === 'me' ? t('common.you') : firstName(pinnedMsg.senderId)}</AppText>
            <AppText numberOfLines={1} style={{ fontSize: 14 }} color={colors.textSecondary}>
              {plainPreview(pinnedMsg.text || pinnedMsg.caption || '') || (pinnedMsg.kind === 'image' ? `📷 ${t('common.photo')}` : pinnedMsg.kind === 'video' ? `🎥 ${t('common.video')}` : pinnedMsg.kind === 'document' ? `📄 ${pinnedMsg.media?.fileName ?? t('common.document')}` : pinnedMsg.kind === 'voice' ? `🎤 ${t('common.voiceMessage')}` : pinnedMsg.kind === 'poll' ? `📊 ${t('common.poll')}` : pinnedMsg.kind === 'contact' ? `👤 ${contactLabel(pinnedMsg.contact)}` : pinnedMsg.kind === 'location' ? `📍 ${t('common.location')}` : t('common.message'))}
            </AppText>
          </View>
          <IconButton icon={X} label={t('common.unpin')} onPress={() => { pinnedMessages.set(chat.id, null); app.toast(t('chat.unpinned')); }} />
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
            onContentSizeChange={(_w, h) => {
              const grew = h > contentHeight.current;
              contentHeight.current = h;
              const newestMsg = messages.at(-1);
              const newest = newestMsg?.id;
              // a photo or link card got taller once loaded: stay at the end if we were there
              // still opening (rows render in batches): jump, don't glide
              if (newest === scrolledTo.current) { if (grew && atBottom.current && newest) toEnd(Date.now() >= pinUntil.current); return; }
              const seenTo = scrolledTo.current;
              const first = seenTo === undefined;
              scrolledTo.current = newest;
              if (first) {
                // opened with unread messages: start at the "N unread messages" divider, not the very end
                const at = dividerId ? rows.findIndex((r) => r.message.id === dividerId || r.album?.some((x) => x.id === dividerId)) : -1;
                // a few unread fit on screen: just show the end (jumping to unmeasured rows can land too high)
                if (at > 0 && rows.length - at > 6) setTimeout(() => listRef.current?.scrollToIndex({ index: at, viewPosition: 0.15, animated: false }), 0);
                else {
                  // later batches of rows make it taller: keep following the end until the user drags
                  toEnd(false, 2_500);
                  for (const ms of [150, 500, 1_000]) setTimeout(() => { if (Date.now() < pinUntil.current) listRef.current?.scrollToEnd({ animated: false }); }, ms);
                }
                return;
              }
              // reading older messages: a new one doesn't yank the list down — the ↓ button counts it instead
              if (atBottom.current || newestMsg?.senderId === 'me') {
                // the reply bar closing / a quote measuring late changes the layout right after: keep following
                toEnd(true, newestMsg?.senderId === 'me' ? 1_500 : 900);
                return;
              }
              // several may have come at once
              const came = messages.slice(messages.findIndex((x) => x.id === seenTo) + 1).filter((x) => x.senderId !== 'me' && x.kind !== 'system').length;
              if (came) setNewBelow((n) => n + (messages.some((x) => x.id === seenTo) ? came : 1));
            }}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            // the keyboard (or a taller input) made the list shorter: the newest message stays in view
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              const shorter = h < listHeight.current;
              listHeight.current = h;
              if ((shorter && atBottom.current) || Date.now() < pinUntil.current) requestAnimationFrame(() => toEnd(false));
            }}
            onScroll={(e) => {
              const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
              if (contentOffset.y < 120 && history?.hasMore) app.loadOlder(chat.id);
              const near = isNearBottom(contentOffset.y, layoutMeasurement.height, contentSize.height);
              atBottom.current = near || Date.now() < pinUntil.current;
              // the ↓ button shows a screen or so above the end
              const far = contentSize.height - (contentOffset.y + layoutMeasurement.height) > layoutMeasurement.height * 0.6;
              if (far !== showJump) setShowJump(far);
              if (near && newBelow) setNewBelow(0);
            }}
            scrollEventThrottle={120}
            onScrollBeginDrag={() => { pinUntil.current = 0; setAnchor(null); }}
            onScrollToIndexFailed={(info) => {
              listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
              setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.4, animated: true }), 250);
            }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            ListHeaderComponent={
              <View style={{ paddingTop: 4 }}>
                {history?.loading ? (
                  <View style={{ alignItems: 'center', paddingVertical: 10 }} accessibilityLabel={t('chat.loadingEarlier')}>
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
                <AppText variant="bodyStrong">{chat.isSelf ? t('chat.selfEmpty') : t('chat.sayHi', { name: chat.type === 'group' ? chat.title : firstName(chat.avatarId) })}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>{t('chat.emptySub')}</AppText>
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
                    <CallBubble m={item} first={first} onCall={(pid, media) => call(media, pid)} />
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
                        {t('chat.unreadDivider', { count: unreadAtOpen })}
                      </AppText>
                    </View>
                  ) : null}
                  <MessageBubble
                    message={item}
                    album={row.album}
                    isGroup={isGroup}
                    senderTag={isGroup && first ? senderTag(item.senderId) : undefined}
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
                    onSwipeReply={chat.left || blocked || !canPost ? undefined : startReply}
                    quoted={quotedOf(row.album?.at(-1) ?? item)}
                    // a reply to a status quotes the status, which isn't a message in this chat
                    onQuotePress={(qid) => {
                      if (qid.startsWith('status-')) return app.toast(t('chat.statusNotMessage'));
                      // "Reply privately": the quote is in the group it came from
                      const from = (row.album?.at(-1) ?? item).replyTo?.fromChatId;
                      if (from && from !== chat.id) {
                        if (!state.chats.some((c) => c.id === from)) return app.toast(t('chat.groupNotOnPhone'));
                        chatFocus.request(from, qid);
                        return nav.push({ pathname: '/chat/[id]', params: { id: from } });
                      }
                      goTo(qid);
                    }}
                    onOpenMedia={(m, uri) => nav.push({ pathname: '/media-viewer', params: { uri, mime: m.media?.mimeType ?? 'image/jpeg', title: m.senderId === 'me' ? t('common.you') : firstName(m.senderId), chatId: m.chatId, id: m.id } })}
                  />
                </View>
              );
            }}
          />
          {showJump || newBelow ? (
            <Pressable
              onPress={scrollToNewest}
              accessibilityRole="button"
              accessibilityLabel={newBelow ? t('chat.newBelowA11y', { count: newBelow }) : t('chat.scrollNewest')}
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
                {t('chat.strangerNotice', { name: firstName(partnerId!) })}
              </AppText>
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 18 }}>
              <Pressable onPress={() => setBlockAsk(true)} accessibilityRole="button" hitSlop={8}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.danger}>{t('common.block')}</AppText>
              </Pressable>
              <Pressable onPress={() => setReport({ type: 'user', chatId: chat.id, userId: partnerId, name: firstName(partnerId!), messages })} accessibilityRole="button" hitSlop={8}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.danger}>{t('common.report')}</AppText>
              </Pressable>
              <Pressable onPress={() => setStrangerOk(true)} accessibilityRole="button" hitSlop={8}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.accentText}>{t('common.ok')}</AppText>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Offline queue banner */}
        {!state.online ? (
          <View style={{ alignItems: 'center', paddingTop: 6, backgroundColor: colors.bg }}>
            <Pressable
              onPress={() => { app.setOnline(true); if (!live) app.toast(t('chat.reconnectedToast')); }}
              accessibilityRole="button"
              accessibilityLabel={t('chat.offlineReconnectA11y')}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 })}
            >
              <WifiOff size={14} color={colors.accentText} />
              <AppText variant="caption" color={colors.textSecondary}>
                {pending ? t('chat.offlineQueued', { count: pending }) : t('chat.offlineBanner')} ·{' '}
                <AppText variant="caption" color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('chat.reconnect')}</AppText>
              </AppText>
            </Pressable>
          </View>
        ) : pending ? (
          <View style={{ alignItems: 'center', paddingTop: 6, backgroundColor: colors.bg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Wifi size={13} color={colors.success} />
              <AppText variant="caption" color={colors.textSecondary}>{t('chat.sendingQueued', { count: pending })}</AppText>
            </View>
          </View>
        ) : null}

        {composer.recording ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }} accessibilityLiveRegion="polite">
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger }} />
            <AppText style={{ flex: 1, fontFamily: fonts.medium }} numberOfLines={1}>
              {Math.floor(composer.recordingSec / 60)}:{String(composer.recordingSec % 60).padStart(2, '0')}
              {holding
                ? HOLD_HINT[micHoldAction(holding.dx, holding.dy)][0] + t(HOLD_HINT[micHoldAction(holding.dx, holding.dy)][1])
                : `  · ${t('composer.tapToSend')}`}
            </AppText>
            {holding ? null : (
              <>
                <IconButton icon={Trash2} label={t('composer.deleteRecording')} color={colors.danger} onPress={() => void composer.cancelRecording()} />
                <IconButton icon={Square} label={t('composer.stopAndListen')} color={colors.textSecondary} onPress={() => void composer.stopForReview()} />
              </>
            )}
          </View>
        ) : composer.draft ? (
          // stopped to listen first: play it back, then send or delete
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 8, paddingBottom: (kbVisible ? 0 : insets.bottom) + 8, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>
            <IconButton icon={Trash2} label={t('composer.deleteVoice')} color={colors.danger} onPress={composer.discardDraft} />
            <View style={{ flex: 1 }}>
              <LiveVoiceNote id={`draft-${composer.draft.uri}`} senderId="me" bubbleColor={colors.surface} uri={composer.draft.uri} durationSec={composer.draft.ms / 1000} />
            </View>
            <Pressable onPress={composer.sendDraft} accessibilityRole="button" accessibilityLabel={t('composer.sendVoice')}
              style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
              <Send size={20} color={colors.white} />
            </Pressable>
          </View>
        ) : null}
        {chat.left ? (
          <View style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: (kbVisible ? 0 : insets.bottom) + 14, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, alignItems: 'center', gap: 10 }}>
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>
              {t('chat.leftGroupNotice')}
            </AppText>
            <Pressable onPress={() => setConfirm('delete')} accessibilityRole="button" hitSlop={8}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.danger}>{t('chat.deleteGroup')}</AppText>
            </Pressable>
          </View>
        ) : request ? (
          <RequestBar name={firstName(chat.avatarId)} bottomInset={kbVisible ? 0 : insets.bottom}
            onAccept={() => void app.acceptRequest(chat.id)}
            onDelete={() => setConfirm('delete')}
            onBlockReport={() => setReport({ type: 'user', chatId: chat.id, userId: partnerId, name: firstName(partnerId!), messages })} />
        ) : !canPost ? (
          // Group permissions › Send new messages: Only admins
          <View style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: (kbVisible ? 0 : insets.bottom) + 14, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border, alignItems: 'center', gap: 6 }}>
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>
              {t('chat.onlyAdminsCanSend').split('{admins}')[0]}<AppText variant="caption" color={colors.accentText} style={{ fontFamily: fonts.semibold }} onPress={() => nav.push({ pathname: '/group-info/[id]', params: { id: chat.id } })}>{t('chat.admins')}</AppText>{t('chat.onlyAdminsCanSend').split('{admins}')[1] ?? ''}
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
          recording={composer.recording}
          attachOpen={attachOpen}
          replyTo={replyTo}
          editing={editing}
          onCancelContext={() => { setReplyTo(null); setReplyFrom(null); stopEditing(); }}
          members={mentionable}
          canMentionEveryone={isGroup && !!chat.adminIds?.includes('me')}
          slowWait={slowWait}
          replyFromTitle={replyFrom?.title}
          bottomInset={kbVisible ? 0 : insets.bottom}
          blockedName={blocked ? firstName(chat.avatarId) : undefined}
          onUnblock={doBlock}
          onQuickSend={quickSend}
          aboveInput={extras.above}
          panelTabs={extras.panelTabs}
          onSendLongPress={live && !isSelf ? scheduleText : undefined}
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
        title={t('chat.deleteMessagesTitle', { count: sel.count })}
        message={sel.deleteForEveryone ? undefined : t('chat.removedThisPhone')}
        choices={[
          ...(sel.deleteForEveryone ? [{ label: t('chat.deleteForEveryone'), onPress: () => selDelete(true), danger: true }] : []),
          { label: t('chat.deleteForMe'), onPress: () => selDelete(false), danger: !sel.deleteForEveryone },
        ]}
        onCancel={() => setDeleteOpen(false)}
      />
      <ConfirmDialog
        visible={confirm === 'clear'}
        title={t('chat.clearTitle')}
        message={t('chat.clearMessage')}
        option={{ label: t('chat.keepStarred'), value: keepStarred, onChange: setKeepStarred }}
        confirmLabel={t('chat.clearChat')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { app.clearChat(chat.id, keepStarred); setReplyTo(null); setConfirm(null); }}
      />
      <ConfirmDialog
        visible={confirm === 'delete'}
        title={isGroup ? t('chat.deleteGroupTitle', { name: chat.title }) : t('chat.deleteChatTitle', { name: chat.title })}
        message={t('chat.deleteChatMessage')}
        confirmLabel={isGroup ? t('chat.deleteGroup') : t('chat.deleteChat')}
        onCancel={() => setConfirm(null)}
        onConfirm={deleteAndLeave}
      />
      <ConfirmDialog
        visible={confirm === 'exit'}
        title={t('chat.exitTitle', { name: chat.title })}
        message={t('chat.exitMessage')}
        confirmLabel={t('chat.exitGroup')}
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
          else if (k === 'contact') share.pickContact();
          else if (k === 'location') share.pickLocation();
        }}
      />
      {share.sheet}
      <MuteChatDialog visible={muteAsk} onPick={(until) => { setMuteAsk(false); app.muteChat(chat.id, until); }} onCancel={() => setMuteAsk(false)} />
      <ChoiceDialog
        visible={!!remindFor}
        title={t('chat.remindTitle')}
        message={t('chat.remindMessage')}
        choices={remindFor ? [
          ...reminderChoices(nowMs()).map((c) => ({ label: c.label, onPress: () => void remindAt(remindFor, c.at) })),
          { label: t('chat.custom'), onPress: () => remindCustom(remindFor) },
        ] : []}
        onCancel={() => setRemindFor(null)}
      />
      <ChoiceDialog
        visible={!!pinFor}

        title={t('chat.pinTitle')}
        message={t('chat.pinMessage')}
        choices={PIN_DURATIONS.map((d) => ({ label: d.label, onPress: () => pinWithDuration(d.value) }))}
        onCancel={() => setPinFor(null)}
      />
      <ConfirmDialog
        visible={blockAsk}
        title={partnerId ? t('chat.blockTitle', { name: firstName(partnerId) }) : t('chat.blockTitleNoName')}
        message={t('chat.blockMessage')}
        confirmLabel={t('common.block')}
        onCancel={() => setBlockAsk(false)}
        onConfirm={doBlock}
      />
      <ReportSheet target={report} onClose={() => setReport(null)} />
      {lang.overlays}
    </View>
  );
}
