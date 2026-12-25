import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, FlatList, Keyboard, KeyboardAvoidingView, PanResponder, Pressable, TextInput, View, useAnimatedValue, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import * as Sharing from 'expo-sharing';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, CircleFadingPlus, Download, EllipsisVertical, Forward, Plus, SendHorizontal } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { DrillMenu, type DrillItem } from '@/components/DrillMenu';
import { IconButton } from '@/components/IconButton';
import { LightStatusBar } from '@/components/Screen';
import { useLocalMedia, useMediaLoader } from '@/components/MediaBits';
import { VideoPage } from '@/components/VideoPage';
import { MediaLoader } from '@/components/MediaLoader';
import { EmojiPickerSheet } from '@/components/ReactionBar';
import { quoteOf } from '@/components/screenLogic';
import { ChoiceDialog } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import type { Message } from '@/data/types';
import { chatFocus } from '@/lib/chatExtras';
import { setPhotoWallpaper } from '@/lib/wallpaperStore';
import { rotatedCopy } from '@/lib/imagePrep';
import { rotateCw } from '@/lib/imageSize';
import { nav } from '@/lib/nav';
import { openWithDefaultApp } from '@/lib/openFile';
import { setPendingCrop, setPendingPhotos } from '@/lib/pendingMedia';
import { selectionActions } from '@/lib/selection';
import { localFileOf } from '@/lib/shareMessages';
import { getMediaStore, log } from '@/lib/storage/expo';
import { isInsidePingUp } from '@/lib/storage/paths';
import { nowMs } from '@/lib/time';
import { LIMITS } from '@/lib/validation';
import { viewerTime } from '@/services/api/mappers';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';
import { withSystemUi } from '@/lib/appLock';

const MAX_ZOOM = 4;
const DOUBLE_TAP_MS = 280;

/** Pinch / drag / double-tap zoom, kept outside React: the gesture's numbers live in this closure and only drive
 *  Animated values (nothing re-renders while a finger moves). */
function createZoom(v: { scale: Animated.Value; tx: Animated.Value; ty: Animated.Value }, size: { width: number; height: number }, onZoom: (zoomed: boolean) => void, onSingleTap?: () => void) {
  const g = { s: 1, x: 0, y: 0, d0: 0, s0: 1, x0: 0, y0: 0, lastTap: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined };
  const set = (s: number, x: number, y: number) => {
    const max = ((s - 1) * Math.max(size.width, size.height)) / 2;
    g.s = s;
    g.x = Math.max(-max, Math.min(max, x));
    g.y = Math.max(-max, Math.min(max, y));
    v.scale.setValue(g.s);
    v.tx.setValue(g.x);
    v.ty.setValue(g.y);
  };
  const reset = (zoomIn: boolean) => {
    const target = zoomIn ? 2.5 : 1;
    g.s = target;
    g.x = 0;
    g.y = 0;
    Animated.parallel([
      Animated.spring(v.scale, { toValue: target, useNativeDriver: true, speed: 20, bounciness: 0 }),
      Animated.spring(v.tx, { toValue: 0, useNativeDriver: true, speed: 20, bounciness: 0 }),
      Animated.spring(v.ty, { toValue: 0, useNativeDriver: true, speed: 20, bounciness: 0 }),
    ]).start();
    onZoom(zoomIn);
  };
  const dist = (t: readonly { pageX: number; pageY: number }[]) => Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY);
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: (e) => e.nativeEvent.touches.length === 2 || g.s > 1,
    onMoveShouldSetPanResponder: (e) => e.nativeEvent.touches.length === 2 || g.s > 1,
    onPanResponderGrant: (e) => {
      g.s0 = g.s;
      g.x0 = g.x;
      g.y0 = g.y;
      g.d0 = e.nativeEvent.touches.length === 2 ? dist(e.nativeEvent.touches) : 0;
    },
    onPanResponderMove: (e, gs) => {
      const t = e.nativeEvent.touches;
      if (t.length === 2) {
        if (!g.d0) { g.d0 = dist(t); g.s0 = g.s; }
        set(Math.max(1, Math.min(MAX_ZOOM, (g.s0 * dist(t)) / g.d0)), g.x, g.y);
        onZoom(true);
      } else if (g.s > 1) set(g.s, g.x0 + gs.dx, g.y0 + gs.dy);
    },
    onPanResponderRelease: () => {
      if (g.s <= 1.05) reset(false);
    },
    onPanResponderTerminationRequest: () => g.s <= 1,
  });
  const tap = () => {
    const t = Date.now();
    if (t - g.lastTap < DOUBLE_TAP_MS) {
      g.lastTap = 0;
      clearTimeout(g.timer);
      reset(g.s <= 1);
    } else {
      g.lastTap = t;
      // a single tap shows / hides the bars — only once it's clearly not a double tap
      clearTimeout(g.timer);
      g.timer = setTimeout(() => onSingleTap?.(), DOUBLE_TAP_MS);
    }
  };
  return { panHandlers: responder.panHandlers, tap };
}

/** Swipe down (at 1×) to close: the photo follows the finger and the black fades out. */
function createSwipeDown(dy: Animated.Value, close: () => void) {
  const st = { zoomed: false };
  const r = PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => !st.zoomed && g.dy > 12 && Math.abs(g.dy) > Math.abs(g.dx) * 1.6,
    onPanResponderMove: (_, g) => dy.setValue(Math.max(0, g.dy)),
    onPanResponderRelease: (_, g) => {
      if (g.dy > 140 || g.vy > 1.1) {
        Animated.timing(dy, { toValue: 900, duration: 160, useNativeDriver: true }).start(close);
      } else Animated.spring(dy, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
    },
    onPanResponderTerminate: () => Animated.spring(dy, { toValue: 0, useNativeDriver: true }).start(),
  });
  return { panHandlers: r.panHandlers, setZoomed: (z: boolean) => { st.zoomed = z; } };
}

/** Pinch to zoom (2 fingers), drag when zoomed, double-tap to zoom in/out; `rotation` turns it smoothly. */
function Zoomable({ uri, width, height, rotation = 0, onZoom, onTap }: { uri: string; width: number; height: number; rotation?: number; onZoom: (zoomed: boolean) => void; onTap?: () => void }) {
  const scale = useAnimatedValue(1);
  const tx = useAnimatedValue(0);
  const ty = useAnimatedValue(0);
  const turn = useAnimatedValue(rotation);
  const shown = useRef(rotation);
  useEffect(() => {
    // opening a photo doesn't turn it: only a tap on Rotate does
    if (shown.current === rotation) return;
    shown.current = rotation;
    // 270 → 0 keeps turning clockwise (to 360) instead of spinning back
    Animated.timing(turn, { toValue: rotation === 0 ? 360 : rotation, duration: 220, useNativeDriver: true }).start(() => { if (rotation === 0) turn.setValue(0); });
  }, [rotation, turn]);
  const zoom = useMemo(() => createZoom({ scale, tx, ty }, { width, height }, onZoom, onTap), [scale, tx, ty, width, height, onZoom, onTap]);
  // a quarter turn swaps the box so "contain" still fits the screen
  const sideways = rotation % 180 !== 0;
  const boxW = sideways ? height : width;
  const boxH = sideways ? width : height;
  const rotate = turn.interpolate({ inputRange: [0, 360], outputRange: ['0deg', '360deg'] });
  return (
    <Pressable onPress={zoom.tap} style={{ width, height, overflow: 'hidden' }} accessibilityHint={t('msgScreens.zoomHint')}>
      <Animated.View {...zoom.panHandlers} style={{ width, height, alignItems: 'center', justifyContent: 'center', transform: [{ translateX: tx }, { translateY: ty }, { scale }] }}>
        <Animated.Image source={{ uri }} style={{ width: boxW, height: boxH, transform: [{ rotate }] }} resizeMode="contain" accessibilityLabel={t('common.photo')} />
      </Animated.View>
    </Pressable>
  );
}

function Page({ m, width, height, rotation, onZoom, onTap, active }: { m: Message; width: number; height: number; rotation: number; onZoom: (z: boolean) => void; onTap: () => void; active: boolean }) {
  const local = useLocalMedia(m);
  const loader = useMediaLoader(m, local);
  if (!local.uri) {
    return (
      <Pressable onPress={onTap} style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
        {loader ? <MediaLoader state={loader} /> : <AppText color={colors.textSecondary}>{local.expired ? t(m.kind === 'video' ? 'msgScreens.videoGone' : 'msgScreens.photoGone') : t('common.loading')}</AppText>}
      </Pressable>
    );
  }
  if (m.kind === 'video') return <VideoPage uri={local.uri} gif={m.media?.gif} active={active} width={width} height={height} onTap={onTap} />;
  return <Zoomable uri={local.uri} width={width} height={height} rotation={rotation} onZoom={onZoom} onTap={onTap} />;
}

/* ------------------------------------------------------------------ */


/** Full-screen photos (WhatsApp): sender + time, Save, Forward, Add to status and a ⋮ menu that drills down (More ›
 *  Set as ›); at the bottom the caption, a Reply box and quick reactions. */
export default function MediaViewer() {
  const params = useLocalSearchParams<ViewerParams>();
  const { state, loadUntil } = useApp();
  const { chatId, id } = params;
  // opened from All media: an older photo's messages are loaded first, so it can be swiped, replied to and shown in chat
  const [ready, setReady] = useState(() => !chatId || !id || !!state.messages[chatId]?.some((m) => m.id === id));
  useEffect(() => {
    if (ready || !chatId || !id) return;
    let live = true;
    void loadUntil(chatId, id).catch(() => false).then(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [ready, chatId, id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (ready) return <Viewer params={params} />;
  return (
    <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' }}>
      <LightStatusBar />
      <ActivityIndicator color={colors.white} size="large" accessibilityLabel={t('common.loading')} />
    </View>
  );
}

type ViewerParams = { uri?: string; mime?: string; title?: string; chatId?: string; id?: string };

function Viewer({ params }: { params: ViewerParams }) {
  const app = useApp();
  const { state, toast } = app;
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [busy, setBusy] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [menu, setMenu] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [picker, setPicker] = useState(false);
  const [reply, setReply] = useState('');
  /** per photo: quarter turns shown in the viewer (saved / shared as a rotated copy) */
  const [rotation, setRotation] = useState<Record<string, number>>({});
  const store = getMediaStore();
  const root = store?.rootUri;
  const toggleChrome = useCallback(() => setChrome((c) => !c), []);
  const fade = useAnimatedValue(1);
  useEffect(() => {
    Animated.timing(fade, { toValue: chrome ? 1 : 0, duration: 180, useNativeDriver: true }).start();
  }, [chrome, fade]);
  const dy = useAnimatedValue(0);
  const swipe = useMemo(() => createSwipeDown(dy, nav.back), [dy]);
  const onZoom = useCallback((z: boolean) => { swipe.setZoomed(z); setZoomed(z); }, [swipe]);
  const bgOpacity = dy.interpolate({ inputRange: [0, 400], outputRange: [1, 0.2], extrapolate: 'clamp' });

  const chat = params.chatId ? state.chats.find((c) => c.id === params.chatId) : undefined;
  // every photo of this chat, oldest → newest (just the one photo when opened without a chat)
  const loaded = params.chatId ? state.messages[params.chatId] : undefined;
  // (a photo that couldn't be found is shown on its own, never another one in its place)
  const [known] = useState(() => !params.id || !!loaded?.some((m) => m.id === params.id));
  const chatMsgs = known ? loaded : undefined;
  const target = chatMsgs?.find((m) => m.id === params.id);
  /** a view-once photo opens alone, with nothing to save / forward, and is gone once closed */
  const onceId = target?.viewOnce && target.senderId !== 'me' && !target.opened ? target.id : undefined;
  /** kept as it was: once opened, the chat's copy no longer has the file's details */
  const [onceMsg] = useState(onceId ? target : undefined);
  const onceShown = onceMsg?.id;
  const photos = useMemo(
    () => (onceMsg && target && !target.deleted ? [onceMsg] : (chatMsgs ?? []).filter((m) => (m.kind === 'image' || m.kind === 'video') && !m.deleted && !!m.media && !m.viewOnce)),
    [chatMsgs, onceMsg, target],
  );
  const markOpened = app.markViewOnceOpened;
  const onceChat = params.chatId;
  useEffect(() => {
    if (onceShown && onceChat) markOpened(onceChat, onceShown);
  }, [onceShown, onceChat, markOpened]);
  // on its own: the store's actions change with every message, and the file must stay while it shows
  useEffect(() => {
    if (!onceShown) return;
    return () => void getMediaStore()?.removeForMessage(onceShown).catch(() => {});
  }, [onceShown]);
  const start = Math.max(0, photos.findIndex((m) => m.id === params.id));
  const [index, setIndex] = useState(start);
  const current: Message | undefined = photos[Math.min(index, photos.length - 1)];
  const rot = current ? rotation[current.id] ?? 0 : 0;
  const now = nowMs();

  // only our own private files (or the media URL the chat already showed) are ever opened here
  const safe = !!params.uri && ((!!root && isInsidePingUp(params.uri, root)) || /^https:\/\//.test(params.uri) || params.uri.startsWith('file:'));
  const fileOf = (m?: Message) => (m ? localFileOf(m) : params.uri?.startsWith('file:') ? params.uri : undefined);
  const mime = current?.media?.mimeType ?? params.mime ?? 'image/jpeg';

  const partnerId = chat?.type === 'direct' && !chat.isSelf ? chat.memberIds.find((x) => x !== 'me') : undefined;
  const blocked = !!partnerId && state.blocked.includes(partnerId);
  const isGroup = chat?.type === 'group';
  const amAdmin = !!chat?.adminIds?.includes('me');
  const canReact = !!chat && !chat.left && !blocked;
  // a group where only admins send: others can react, not reply or send the photo again
  const canSend = canReact && !(isGroup && chat.adminOnlyMessages && !amAdmin);
  const myReaction = current?.reactions?.find((r) => r.mine)?.emoji;

  /** the file to save / share / reuse: rotated copy when turned in the viewer */
  const fileForUse = async (): Promise<string | null> => {
    const f = fileOf(current);
    if (!f) {
      toast(t('msgScreens.stillDownloading'));
      return null;
    }
    if (!rot) return f;
    const turned = await rotatedCopy(f, rot);
    if (!turned) toast(t('msgScreens.rotateNeedsUpdate'));
    return turned ?? f;
  };

  const saveToGallery = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const f = await fileForUse();
      if (!f) return;
      const perm = await withSystemUi(() => requestPermissionsAsync(true));
      if (!perm.granted) return toast(t('msgScreens.allowGallerySave'));
      await Asset.create(f);
      toast(t('msgScreens.saved'));
    } catch (e) {
      log.warn('save_to_gallery_failed', { err: e });
      toast(t('msgScreens.saveGalleryFailed'));
    } finally {
      setBusy(false);
    }
  };
  const share = async () => {
    const f = await fileForUse();
    if (!f) return;
    try {
      if (!(await Sharing.isAvailableAsync())) return toast(t('msgScreens.sharingUnavailable'));
      await withSystemUi(() => Sharing.shareAsync(f, { mimeType: rot ? 'image/jpeg' : mime, dialogTitle: t(current?.kind === 'video' ? 'msgScreens.shareVideo' : 'msgScreens.sharePhoto') }));
    } catch (e) {
      log.warn('share_failed', { err: e });
    }
  };
  const forward = () => {
    if (!current || !chat) return;
    nav.push({ pathname: '/forward', params: { from: chat.id, ids: current.id } });
  };
  const addToStatus = async () => {
    const f = await fileForUse();
    if (f) nav.push({ pathname: '/new-status', params: { uri: f, mime: rot ? 'image/jpeg' : mime } });
  };
  const edit = async () => {
    // WhatsApp's editor = the send preview: caption, HD, (rotation from here), then send again
    const f = await fileForUse();
    if (!f || !chat || !current) return;
    const sideways = rot % 180 !== 0;
    setPendingPhotos(chat.id, [{ uri: f, mimeType: rot ? 'image/jpeg' : mime, width: sideways ? current.media?.height : current.media?.width, height: sideways ? current.media?.width : current.media?.height }]);
    nav.replace({ pathname: '/media-preview', params: { chatId: chat.id } });
  };
  const showInChat = () => {
    if (!current || !chat) return;
    chatFocus.request(chat.id, current.id);
    // back to the chat itself, also from All media or Contact info
    router.dismissTo({ pathname: '/chat/[id]', params: { id: chat.id } });
  };
  const viewInGallery = async () => {
    const f = await fileForUse();
    if (!f) return;
    const r = await openWithDefaultApp(f, rot ? 'image/jpeg' : mime);
    if (r === 'no_app') toast(t('msgScreens.noGalleryApp'));
    else if (r === 'error') toast(t('msgScreens.openPhotoFailed'));
  };
  const setAs = async (what: 'profile' | 'group' | 'wallpaper') => {
    const f = await fileForUse();
    if (!f || !current) return;
    const sideways = rot % 180 !== 0;
    const size = { width: sideways ? current.media?.height : current.media?.width, height: sideways ? current.media?.width : current.media?.height };
    if (what === 'wallpaper') {
      if (!chat) return;
      toast((await setPhotoWallpaper(f, chat.id)) ? t('msgScreens.wallpaperSet') : t('msgScreens.wallpaperFailed'));
    } else if (what === 'profile') {
      // crop to a square first (Cancel / ⟳ / Done), then it's set
      setPendingCrop({ uri: f, ...size, target: 'profile' });
      nav.push('/avatar-crop');
    } else if (chat) {
      setPendingCrop({ uri: f, ...size, target: 'group', chatId: chat.id });
      nav.push('/avatar-crop');
    }
  };
  const sendReply = () => {
    const text = reply.trim();
    if (!text || !current || !chat || !canSend) return;
    if (app.sendMessage(chat.id, text, quoteOf(current))) {
      setReply('');
      Keyboard.dismiss();
      toast(t('msgScreens.replySent'));
    }
  };
  const react = (emoji: string) => {
    if (!current || !chat) return;
    app.react(chat.id, current.id, emoji);
  };
  const del = (everyone: boolean) => {
    if (!current || !chat) return;
    setDeleteOpen(false);
    app.deleteMessage(chat.id, current.id, everyone);
    toast(t(everyone ? 'msgScreens.deletedForEveryone' : 'msgScreens.deletedForYou'));
    if (photos.length <= 1) nav.back();
  };

  const title = current ? (current.senderId === 'me' ? t('common.you') : getPerson(current.senderId).name) : params.title ?? (params.mime?.startsWith('video/') ? t('common.video') : t('common.photo'));
  const when = current ? viewerTime(current.createdAt, now) : undefined;
  const rules = current ? selectionActions([current], now, { canSend }) : null;
  const inChat = !!current && !!chat && !onceShown;

  const isVideo = current?.kind === 'video';
  const groupIconItem: DrillItem = !isGroup
    ? { label: t('msgScreens.groupIcon'), disabled: true, note: t('msgScreens.onlyInGroups') }
    // the server decides (admins only when the group says so) and explains if it refuses
    : { label: t('msgScreens.groupIcon'), note: amAdmin ? undefined : t('msgScreens.ifMembersCanEdit'), onPress: () => void setAs('group') };
  const menuItems: DrillItem[] = inChat
    ? [
        ...(canSend && !isVideo ? [{ label: t('common.edit'), note: t('msgScreens.captionSendAgain'), onPress: () => void edit() }] : []),
        { label: t('common.share'), onPress: () => void share() },
        { label: current!.starred ? t('common.unstar') : t('common.star'), onPress: () => { app.toggleStar(chat!.id, current!.id); toast(t(current!.starred ? 'msgScreens.removedFromStarred' : 'msgScreens.addedToStarred')); } },
        { label: t('msgScreens.showInChat'), onPress: showInChat },
        { label: t('common.delete'), danger: true, onPress: () => setDeleteOpen(true) },
        {
          label: t('msgScreens.more'),
          sub: [
            { label: t('msgScreens.allMedia'), onPress: () => nav.push({ pathname: '/chat-media', params: { chatId: chat!.id } }) },
            { label: t('msgScreens.viewInGallery'), onPress: () => void viewInGallery() },
            ...(isVideo ? [] : [
              { label: t('msgScreens.rotate'), keepOpen: true, onPress: () => setRotation((r) => ({ ...r, [current!.id]: rotateCw(r[current!.id] ?? 0) })) },
              {
                label: t('msgScreens.setAs'),
                sub: [
                  { label: t('msgScreens.myProfilePicture'), onPress: () => void setAs('profile') },
                  groupIconItem,
                  { label: t('msgScreens.wallpaper'), note: t('msgScreens.forThisChat'), onPress: () => void setAs('wallpaper') },
                ],
              },
            ]),
          ],
        },
      ]
    : [
        { label: t('common.share'), onPress: () => void share() },
        { label: t('msgScreens.saveToGallery'), onPress: () => void saveToGallery() },
      ];

  return (
    <View style={{ flex: 1 }}>
      <LightStatusBar />
      <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000', opacity: bgOpacity }} />
      <Animated.View {...swipe.panHandlers} style={{ flex: 1, transform: [{ translateY: dy }] }}>
        {photos.length ? (
          <FlatList
            data={photos}
            horizontal
            pagingEnabled
            scrollEnabled={!zoomed}
            initialScrollIndex={start}
            // only this page and its neighbours: every video page holds a player
            initialNumToRender={1}
            maxToRenderPerBatch={2}
            windowSize={3}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            keyExtractor={(m) => m.id}
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
            renderItem={({ item }) => <Page m={item} width={width} height={height} rotation={rotation[item.id] ?? 0} onZoom={onZoom} onTap={toggleChrome} active={item.id === current?.id} />}
            style={{ flex: 1 }}
          />
        ) : safe && params.uri ? (
          <Zoomable uri={params.uri} width={width} height={height} onZoom={onZoom} onTap={toggleChrome} />
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <AppText color={colors.textSecondary}>{t('msgScreens.photoUnavailable')}</AppText>
          </View>
        )}
      </Animated.View>

      {/* top bar: ← · sender + time · Save · Forward · Add to status · ⋮ (tap the photo to hide / show) */}
      <Animated.View pointerEvents={chrome ? 'box-none' : 'none'} style={{ position: 'absolute', top: 0, left: 0, right: 0, opacity: fade }}>
        <LinearGradient colors={['rgba(0,0,0,0.78)', 'rgba(0,0,0,0)']} style={{ paddingTop: insets.top, paddingBottom: 18, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
          <IconButton icon={ArrowLeft} label={t('common.back')} onPress={nav.back} color={colors.white} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={colors.white} numberOfLines={1}>{title}</AppText>
            {when ? <AppText variant="caption" color="rgba(255,255,255,0.75)" numberOfLines={1}>{when}</AppText> : null}
          </View>
          {onceShown ? <AppText variant="caption" color="rgba(255,255,255,0.8)" style={{ paddingRight: 14 }}>{t('msgScreens.viewOnce')}</AppText> : <IconButton icon={Download} label={t('msgScreens.saveToGallery')} onPress={() => void saveToGallery()} color={colors.white} />}
          {inChat ? <IconButton icon={Forward} label={t('common.forward')} onPress={forward} color={colors.white} /> : null}
          {inChat && current?.kind !== 'video' ? <IconButton icon={CircleFadingPlus} label={t('msgScreens.addToStatus')} onPress={() => void addToStatus()} color={colors.white} /> : null}
          {onceShown ? null : <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenu(true)} color={colors.white} />}
        </LinearGradient>
      </Animated.View>

      {/* bottom: caption, then Reply… + quick reactions (lifts above the keyboard) */}
      <KeyboardAvoidingView behavior="padding" pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
        <Animated.View pointerEvents={chrome ? 'box-none' : 'none'} style={{ opacity: fade }}>
          <LinearGradient colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.82)']} style={{ paddingTop: 36, paddingBottom: insets.bottom + 10, gap: 10 }}>
            {current?.caption ? (
              <AppText style={{ textAlign: 'center', fontSize: 15.5, lineHeight: 21, paddingHorizontal: 20 }} color={colors.white} numberOfLines={6}>{current.caption}</AppText>
            ) : null}
            {inChat && canReact ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 10 }}>
                {canSend ? <View style={{ flex: 1, minHeight: 46, borderRadius: 23, backgroundColor: 'rgba(40,40,46,0.92)', paddingHorizontal: 16, justifyContent: 'center' }}>
                  <TextInput
                    value={reply}
                    onChangeText={(v) => setReply(v.slice(0, LIMITS.message.max))}
                    placeholder={t('msgScreens.replyPlaceholder')}
                    placeholderTextColor="rgba(255,255,255,0.55)"
                    multiline
                    style={{ color: colors.white, fontFamily: fonts.regular, fontSize: 15.5, maxHeight: 96, paddingVertical: 10 }}
                    accessibilityLabel={current?.senderId === 'me' ? t(isVideo ? 'msgScreens.replyToYourVideo' : 'msgScreens.replyToYourPhoto') : t(isVideo ? 'msgScreens.replyToTheirVideo' : 'msgScreens.replyToTheirPhoto', { name: title })}
                  />
                </View> : null}
                {canSend && reply.trim() ? (
                  <Pressable onPress={sendReply} accessibilityRole="button" accessibilityLabel={t('msgScreens.sendReply')}
                    style={({ pressed }) => ({ width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.accentHover : colors.accent })}>
                    <SendHorizontal size={20} color={colors.white} />
                  </Pressable>
                ) : (
                  <>
                    {['❤️', '👍'].map((e) => (
                      <Pressable key={e} onPress={() => react(e)} hitSlop={4} accessibilityRole="button" accessibilityLabel={t('msgScreens.reactWith', { emoji: e })} accessibilityState={{ selected: myReaction === e }}
                        style={({ pressed }) => ({ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: myReaction === e ? 'rgba(255,255,255,0.24)' : pressed ? 'rgba(255,255,255,0.16)' : 'rgba(40,40,46,0.92)' })}>
                        <AppText style={{ fontSize: 21, lineHeight: 27 }}>{e}</AppText>
                      </Pressable>
                    ))}
                    <Pressable onPress={() => setPicker(true)} hitSlop={4} accessibilityRole="button" accessibilityLabel={t('msgScreens.moreReactions')}
                      style={({ pressed }) => ({ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: myReaction && myReaction !== '❤️' && myReaction !== '👍' ? 'rgba(255,255,255,0.24)' : pressed ? 'rgba(255,255,255,0.16)' : 'rgba(40,40,46,0.92)' })}>
                      {myReaction && myReaction !== '❤️' && myReaction !== '👍' ? <AppText style={{ fontSize: 21, lineHeight: 27 }}>{myReaction}</AppText> : <Plus size={20} color={colors.white} />}
                    </Pressable>
                  </>
                )}
              </View>
            ) : null}
          </LinearGradient>
        </Animated.View>
      </KeyboardAvoidingView>

      <DrillMenu visible={menu} onClose={() => setMenu(false)} items={menuItems} top={insets.top + 8} />
      <EmojiPickerSheet visible={picker} current={myReaction} onPick={(e) => { react(e); setPicker(false); }} onClose={() => setPicker(false)} />
      <ChoiceDialog
        visible={deleteOpen && !!current}
        title={t(current?.kind === 'video' ? (current.media?.gif ? 'msgScreens.deleteGif' : 'msgScreens.deleteVideo') : 'msgScreens.deletePhoto')}
        message={rules?.deleteForEveryone ? undefined : t('msgScreens.removedThisPhoneOnly')}
        choices={[
          ...(rules?.deleteForEveryone ? [{ label: t('msgScreens.deleteForEveryone'), onPress: () => del(true), danger: true }] : []),
          { label: t('msgScreens.deleteForMe'), onPress: () => del(false), danger: !rules?.deleteForEveryone },
        ]}
        onCancel={() => setDeleteOpen(false)}
      />
    </View>
  );
}
