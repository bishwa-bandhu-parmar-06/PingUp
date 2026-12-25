import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, KeyboardAvoidingView, PanResponder, Pressable, TextInput, View, useWindowDimensions, type TextInputInstance } from 'react-native';
import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useEventListener } from 'expo';
import * as ImagePicker from 'expo-image-picker';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import type { VideoPlayer } from 'expo-video';
import { ArrowRight, AtSign, Download, ImagePlus, Music, Pencil, Scissors, SendHorizontal, Sticker, Trash2, Undo2, Video as VideoIcon, Volume2, VolumeX, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EditCanvas, editId, emptyEdit, hasMarks, setEditorScreenHeight, useLatest, type Overlay, type PhotoEdit } from '@/components/editor/EditCanvas';
import { BrushBar, ColorSlider, EDIT_ACCENT, EditorButton, TextComposer } from '@/components/editor/EditorParts';
import { SHAPE_COLORS, StickerPicker, type StickerPick } from '@/components/editor/Stickers';
import { mustKeepMarks, partPostedText, waitForPictures } from '@/components/screenLogic';
import { ConfirmDialog } from '@/components/Sheets';
import { MusicPicker } from '@/components/status/MusicPicker';
import { MAX_STATUS_VIDEO_SEC } from '@/components/status/StatusCamera';
import { StatusMusicLoop } from '@/components/status/StatusPlayback';
import { StatusShareBar, StatusShareSheet, statusPostedSignal, useStatusShare } from '@/components/status/StatusShare';
import { getPerson } from '@/data/people';
import { nav } from '@/lib/nav';
import { BRUSH_WIDTH, colorAt, fitContain, type BrushId } from '@/lib/editorMath';
import { flattenView } from '@/lib/flatten';
import { photoMime, PICK_CHAT, setOutgoing, takePendingVideo, type OutgoingMedia, type PickedVideo } from '@/lib/pendingMedia';
import { log } from '@/lib/storage/expo';
import { formatBytes } from '@/lib/storage/paths';
import { dataSettings } from '@/lib/dataSettings';
import { nextUploadQuality, type UploadQuality } from '@/lib/dataSettingsCore';
import { LIMITS } from '@/lib/validation';
import { nowMs } from '@/lib/time';
import { LightStatusBar } from '@/components/Screen';
import { MAX_STATUS_PHOTOS } from '@/lib/statusEditor';
import { fileBytes, frameAt, getTrimmer, getVideoKit, inlineThumb, prepareVideo } from '@/lib/videoKit';
import { capTrim, clipTime, estimateBytes, GIF_MAX_SEC, isTrimmed, MAX_VIDEO_BYTES, moveHandle, sentBytes, timelineTimes, type Trim } from '@/lib/videoMath';
import { MAX_BATCH_PHOTOS, useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { useIncognitoInput } from '@/lib/incognitoKeyboard';
import type { StatusMusicPick } from '@/store/live';
import { useLeaveGuard } from '@/components/leaveGuard';
import { colors, fonts } from '@/theme';
import { withSystemUi } from '@/lib/appLock';

const FRAMES = 9;
const STRIP_H = 56;
const HANDLE_W = 16;

/** expo-video players are mutable objects: set them through these (outside render). */
function setMuted(p: VideoPlayer, muted: boolean) {
  p.muted = muted;
}
function seekTo(p: VideoPlayer, sec: number) {
  p.currentTime = sec;
}
/** The hidden sticker-layer view (one editor is open at a time), saved as a PNG when posting. */
let layerView: React.ComponentRef<typeof View> | null = null;
const attachLayer = (v: React.ComponentRef<typeof View> | null) => { layerView = v; };
const captureLayer = (px: { width: number; height: number }) => flattenView(layerView, px, 'png');
function setPlaying(p: VideoPlayer, on: boolean) {
  if (on) p.play();
  else p.pause();
}
function setup(p: VideoPlayer) {
  p.loop = true;
  p.timeUpdateEventInterval = 0.1;
  p.play();
}

interface Extra { key: string; uri: string; video: boolean; width?: number; height?: number; durationSec?: number; mimeType?: string | null }

/** Send preview for a video: looping preview, trim timeline, mute, Video / GIF, HD, caption, view once. The clip is
 *  cut and compressed on the phone, then sent through the same encrypted upload as photos. */
export default function VideoPreview() {
  const { chatId, target } = useLocalSearchParams<{ chatId: string; target?: string }>();
  const [picked] = useState(() => (chatId ? takePendingVideo(chatId) : null));
  const kit = getVideoKit();
  if (!picked || !chatId) return <Message text={t('msgScreens.noVideoSelected')} />;
  if (!kit || !getTrimmer()) return <Message text={t('msgScreens.videoNeedsUpdate')} />;
  return <Editor chatId={chatId} picked={picked} kit={kit} isStatus={target === 'status'} />;
}

function Message({ text }: { text: string }) {
  return (
    <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32 }}>
      <LightStatusBar />
      <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{text}</AppText>
      <Pressable onPress={nav.back} accessibilityRole="button"><AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('common.back')}</AppText></Pressable>
    </View>
  );
}

function Editor({ chatId, picked, kit, isStatus }: { chatId: string; picked: PickedVideo; kit: NonNullable<ReturnType<typeof getVideoKit>>; isStatus: boolean }) {
  const { VideoView, useVideoPlayer } = kit;
  const captionInput = useRef<TextInputInstance>(null);
  const captionIncognito = useIncognitoInput(captionInput);
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const { state, sendMedia, sendMediaBatch, postStatus, toast } = useApp();
  const isPick = chatId === PICK_CHAT;
  const share = useStatusShare();
  /** status: ✂ shows the trim timeline, ✎ draws */
  const [tool, setTool] = useState<'main' | 'trim' | 'draw'>('main');
  const [edit, setEdit] = useState<PhotoEdit>(emptyEdit);
  const [music, setMusicState] = useState<StatusMusicPick | undefined>();
  const [musicOpen, setMusicOpen] = useState(false);
  const [stickers, setStickers] = useState(false);
  const [text, setText] = useState<{ id?: string } | null>(null);
  const [drag, setDrag] = useState<null | { overTrash: boolean }>(null);
  const [brush, setBrush] = useState<BrushId>('medium');
  const [colorT, setColorT] = useState(0.3);
  const [layer, setLayer] = useState<{ width: number; height: number } | null>(null);
  const [posted, setPosted] = useState(false);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const maxLen = isStatus ? MAX_STATUS_VIDEO_SEC : Infinity;
  const player = useVideoPlayer(picked.uri, setup);
  const [total, setTotal] = useState(picked.durationSec ?? 0);
  const [size, setSize] = useState({ width: picked.width, height: picked.height });
  const [trim, setTrim] = useState<Trim>({ start: 0, end: Math.min(picked.durationSec ?? 0, isStatus ? MAX_STATUS_VIDEO_SEC : Infinity) });
  const [pos, setPos] = useState(0);
  const [mute, setMute] = useState(false);
  const [gif, setGif] = useState(false);
  // starts from Settings › Storage and data › Media upload quality (like the photo preview); the button cycles
  // Standard → HD → Original. Original sends the video as recorded; the photos added with + use the same choice.
  const [quality, setQuality] = useState<UploadQuality>(() => (isStatus ? 'standard' : dataSettings.get().uploadQuality));
  const hd = quality !== 'standard';
  const photoQuality = quality;
  const [viewOnce, setViewOnce] = useState(false);
  const [caption, setCaption] = useState('');
  const [frames, setFrames] = useState<(string | null)[]>([]);
  const [stripW, setStripW] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [extras, setExtras] = useState<Extra[]>([]);
  const [rawBytes] = useState(() => picked.size ?? fileBytes(picked.uri));

  const chat = state.chats.find((c) => c.id === chatId);
  const to = chat ? (chat.isSelf ? t('common.you') : chat.type === 'direct' ? getPerson(chat.avatarId).name : chat.title) : '';

  useEventListener(player, 'sourceLoad', (e) => {
    if (e.duration > 0) {
      setTotal(e.duration);
      setTrim((t) => (t.end <= 0 || t.end > e.duration ? { start: Math.min(t.start, e.duration), end: Math.min(e.duration, t.start + maxLen) } : t));
      if (e.duration > maxLen + 0.5) {
        toast(t('msgScreens.statusVideoMaxDrag', { count: MAX_STATUS_VIDEO_SEC }));
        setTool('trim');
      }
    }
    const track = e.availableVideoTracks[0];
    if (track?.size?.width) setSize((s) => (s.width ? s : { width: track.size.width, height: track.size.height }));
  });
  // play only the kept part, in a loop
  const latest = useLatest({ trim, player });
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    const { trim: t, player: p } = latest();
    if (t.end > 0 && (currentTime >= t.end || currentTime < t.start - 0.25)) seekTo(p, t.start);
    setPos(currentTime);
  });
  useEffect(() => setMuted(player, mute || gif), [player, mute, gif]);
  // "Send to…" / mentions opened on top: the preview (and its sound) waits
  const focused = useIsFocused();
  useEffect(() => setPlaying(player, focused), [player, focused]);

  // the frame strip along the timeline
  useEffect(() => {
    if (total <= 0) return;
    let live = true;
    void (async () => {
      const out: (string | null)[] = [];
      for (const t of timelineTimes(total, FRAMES)) {
        out.push(await frameAt(picked.uri, t, 120));
        if (!live) return;
        setFrames([...out]);
      }
    })();
    return () => { live = false; };
  }, [picked.uri, total]);

  const len = Math.max(0, trim.end - trim.start);
  const bytes = sentBytes(estimateBytes(rawBytes, total, trim), len, quality);

  // drag the trim handles (seconds per pixel = total / usable width)
  const usable = Math.max(1, stripW - HANDLE_W * 2);
  const handles = useLatest({ trim, total, usable, gif, player, maxLen });
  const makeResponder = useMemo(() => (which: 'start' | 'end') => {
    const g = { base: { start: 0, end: 0 } as Trim };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => { g.base = handles().trim; },
      onPanResponderMove: (_, s) => {
        const h = handles();
        const next = moveHandle(g.base, which, (s.dx / h.usable) * h.total, h.total, h.gif ? GIF_MAX_SEC : h.maxLen);
        setTrim(next);
        seekTo(h.player, which === 'start' ? next.start : Math.max(next.start, next.end - 0.5));
      },
      onPanResponderRelease: () => { const h = handles(); seekTo(h.player, h.trim.start); },
    });
  }, [handles]);
  const startResponder = useMemo(() => makeResponder('start'), [makeResponder]);
  const endResponder = useMemo(() => makeResponder('end'), [makeResponder]);

  function toggleGif(next: boolean) {
    if (next === gif) return;
    setGif(next);
    if (next) {
      const capped = capTrim(trim, GIF_MAX_SEC);
      if (capped.end !== trim.end) toast(t('msgScreens.gifMax', { count: GIF_MAX_SEC }));
      setTrim(capped);
      setViewOnce(false);
    }
  }

  /* ---------------- status: stickers, text, drawing, music ---------------- */
  /** which send is running: Back while it prepares moves on, and the old one then sends nothing more */
  const run = useRef(0);
  const changed = !!caption.trim() || extras.length > 0 || mute || gif || trim.start > 0 || isTrimmed(trim, total);
  // ("Send to…" closes this screen itself, so a chat still to be picked only guards the preparing)
  useLeaveGuard(!posted && (isStatus || !!busy || (changed && !isPick)), (repeat) => {
    if (busy) {
      run.current += 1;
      setBusy(t('msgScreens.stopping'));
    } else if (isStatus && tool !== 'main') setTool('main');
    else setLeave(() => repeat);
  });
  useEffect(() => {
    if (posted) nav.back();
  }, [posted]);
  /** the main video is already up (a second try posts only the extras left) */
  const mainPosted = useRef(false);
  useEffect(() => setEditorScreenHeight(winH), [winH]);
  const areaH = winH - insets.top - insets.bottom;
  const box = fitContain(size.width ?? 9, size.height ?? 16, winW, areaH);
  const color = colorAt(colorT);
  /** undo history: the edit before each change (stickers, text and drawing alike) */
  const [history, setHistory] = useState<PhotoEdit[]>([]);
  /** a continuous gesture (dragging / pinching one sticker) is one undo step, not one per frame */
  const lastPush = useRef<{ tag: string; at: number } | null>(null);
  const editNow = useLatest(edit);
  const patchEdit = useCallback((f: (e: PhotoEdit) => PhotoEdit, tag?: string) => {
    const at = nowMs();
    const merge = !!tag && lastPush.current?.tag === tag && at - lastPush.current.at < 1000;
    lastPush.current = tag ? { tag, at } : null;
    if (!merge) {
      const prev = editNow();
      setHistory((h) => [...h.slice(-30), prev]);
    }
    setEdit(f);
  }, [editNow]);
  const undo = () => {
    const prev = history.at(-1);
    if (!prev) return;
    lastPush.current = null;
    // the music chip follows the music pick, not the undo history
    const isMusic = (o: Overlay) => o.type === 'card' && o.card === 'music';
    setEdit((e) => ({ ...prev, overlays: [...prev.overlays.filter((o) => !isMusic(o)), ...e.overlays.filter(isMusic)] }));
    setHistory((h) => h.slice(0, -1));
  };
  const onOverlayChange = useCallback((id: string, p: Partial<Overlay>) => patchEdit((e) => ({ ...e, overlays: e.overlays.map((o) => (o.id === id ? { ...o, ...p } : o)) }), `o:${id}`), [patchEdit]);
  const onOverlayDelete = useCallback((id: string) => patchEdit((e) => ({ ...e, overlays: e.overlays.filter((o) => o.id !== id) })), [patchEdit]);
  const onOverlayTap = useCallback((id: string) => {
    const o = edit.overlays.find((x) => x.id === id);
    if (o?.type === 'text') setText({ id });
    if (o?.type === 'shape') onOverlayChange(id, { color: SHAPE_COLORS[(SHAPE_COLORS.indexOf(o.color) + 1) % SHAPE_COLORS.length] });
    if (o?.type === 'card' && o.card === 'music') setMusicOpen(true);
  }, [edit, onOverlayChange]);
  const addSticker = (p: StickerPick) => {
    setStickers(false);
    const base = { id: editId('o'), x: 0.5, y: 0.45, scale: 1, rotate: 0, color: '#fff', style: 0 as const, text: '' };
    const o: Overlay = p.type === 'emoji' ? { ...base, type: 'emoji', text: p.text }
      : p.type === 'shape' ? { ...base, type: 'shape', shape: p.shape, color: SHAPE_COLORS[0] }
        : p.type === 'card' ? { ...base, type: 'card', card: p.card, text: p.text, y: 0.35 }
          : { ...base, type: 'image', uri: p.uri, aspect: p.aspect };
    patchEdit((e) => ({ ...e, overlays: [...e.overlays, o] }));
  };
  const editingText = text?.id ? edit.overlays.find((o) => o.id === text.id) ?? null : null;
  const finishText = (t: Pick<Overlay, 'text' | 'color' | 'style' | 'font' | 'align'>) => {
    const id = text?.id;
    setText(null);
    patchEdit((e) => ({
      ...e,
      overlays: id ? e.overlays.map((o) => (o.id === id ? { ...o, ...t } : o)) : [...e.overlays, { id: editId('o'), type: 'text', x: 0.5, y: 0.4, scale: 1, rotate: 0, ...t }],
    }));
  };
  const setMusic = (m: StatusMusicPick | undefined) => {
    const label = m ? [m.title, m.artist].filter(Boolean).join(' · ') : '';
    setMusicState(m);
    setEdit((e) => {
      const others = e.overlays.filter((o) => !(o.type === 'card' && o.card === 'music'));
      const old = e.overlays.find((o) => o.type === 'card' && o.card === 'music');
      const chip: Overlay[] = m ? [{ ...(old ?? { id: editId('o'), x: 0.5, y: 0.2, scale: 1, rotate: 0, color: '#fff', style: 0 }), type: 'card', card: 'music', text: label }] : [];
      return { ...e, overlays: [...others, ...chip] };
    });
    if (m && !mute) {
      setMute(true);
      toast(t('msgScreens.musicMutesVideo'));
    }
  };
  /** the stickers / text / drawing as a see-through PNG, the video's own size (≤1080 px) */
  const layerPictures = useRef<(id: string) => void>(() => {});
  const renderLayer = async (): Promise<string | null> => {
    const w = size.width || 720;
    const h = size.height || 1280;
    const k = Math.min(1, 1080 / Math.max(w, h));
    const px = { width: Math.round(w * k), height: Math.round(h * k) };
    const pictures = waitForPictures(edit.overlays.filter((o) => o.type === 'image').map((o) => o.id), 8000);
    layerPictures.current = pictures.loaded;
    setLayer(box);
    try {
      // let it mount and draw; a picture that never loads means no layer (and so no post)
      if (!(await pictures.ready)) return null;
      await new Promise((r) => setTimeout(r, 350));
      return await captureLayer(px);
    } finally {
      setLayer(null);
    }
  };

  const save = async () => {
    if (busy) return;
    setBusy(t('msgScreens.saving'));
    try {
      const perm = await withSystemUi(() => requestPermissionsAsync(true));
      if (!perm.granted) return toast(t('msgScreens.allowGallerySaveAny'));
      // save what's on screen: the trimmed part, without sound when muted (full quality, no re-encode)
      const edited = isTrimmed(trim, total) || mute;
      let uri = picked.uri;
      if (edited) {
        const out = await prepareVideo(picked.uri, { trim, total, mute, hd: true, quality: 'original', width: size.width, height: size.height }).catch((e: unknown) => {
          log.warn('video_save_export_failed', { err: e });
          return null;
        });
        if (out) uri = out;
      }
      await Asset.create(uri);
      toast(edited && uri === picked.uri ? t('msgScreens.savedWithoutEdits') : t('msgScreens.saved'));
    } catch (e) {
      log.warn('video_save_failed', { err: e });
      toast(t('msgScreens.saveGalleryFailed'));
    } finally {
      setBusy(null);
    }
  };

  const addMore = async () => {
    const cap = isStatus ? MAX_STATUS_PHOTOS : MAX_BATCH_PHOTOS;
    const room = cap - 1 - extras.length;
    if (room <= 0) return toast(t(isStatus ? 'msgScreens.maxAddAtOnce' : 'msgScreens.maxSendAtOnce', { count: cap }));
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: room, quality: 1, exif: false })).catch(() => null);
    if (!r || r.canceled) return;
    if (isStatus && r.assets.slice(0, room).some((a) => a.type === 'video' && (a.duration ?? 0) / 1000 > MAX_STATUS_VIDEO_SEC + 0.5)) {
      toast(t('msgScreens.statusVideoCut', { count: MAX_STATUS_VIDEO_SEC }));
    }
    setExtras((list) => [...list, ...r.assets.slice(0, room).map((a, i) => ({
      key: `${a.uri}-${list.length + i}`, uri: a.uri, video: a.type === 'video', width: a.width, height: a.height,
      durationSec: a.duration ? a.duration / 1000 : undefined, mimeType: a.mimeType,
    }))]);
    setViewOnce(false);
  };

  const send = async () => {
    if (busy) return;
    if (total > 0 && len < 0.5) return toast(t('msgScreens.videoTooShort'));
    setBusy(t(quality === 'original' ? 'msgScreens.preparingOriginal' : hd ? 'msgScreens.preparingHd' : 'msgScreens.preparingVideo'));
    const mine = ++run.current;
    const stopped = () => run.current !== mine;
    try {
      const out = await prepareVideo(picked.uri, { trim, total, mute: mute || gif, hd, quality, width: size.width, height: size.height });
      if (stopped()) return;
      if (!out) return toast(t('msgScreens.videoNeedsUpdateShort'));
      const outBytes = fileBytes(out);
      if (outBytes > MAX_VIDEO_BYTES) return toast(t(quality === 'original' ? 'msgScreens.videoTooBigOrHd' : hd ? 'msgScreens.videoTooBigOrStandard' : 'msgScreens.videoTooBig', { size: formatBytes(MAX_VIDEO_BYTES) }));
      const thumb = await inlineThumb(out);
      // everything is prepared first, so stopping half-way sends nothing at all
      const list: OutgoingMedia[] = [{
        kind: 'video', uri: out, mimeType: 'video/mp4', width: size.width, height: size.height, durationSec: len || total,
        caption: caption.trim() || undefined, viewOnce: viewOnce && !gif && !extras.length, thumb: thumb?.dataUri, gif,
      }];
      let tooBig = 0;
      for (const x of extras) {
        if (stopped()) return;
        if (!x.video) {
          list.push({ kind: 'image', uri: x.uri, width: x.width, height: x.height, mimeType: photoMime(x.mimeType ?? undefined), hd, quality: photoQuality });
          continue;
        }
        setBusy(t('msgScreens.preparingVideos'));
        const dur = x.durationSec ?? 0;
        const vOut = await prepareVideo(x.uri, { trim: { start: 0, end: dur }, total: dur, mute: false, hd, quality, width: x.width, height: x.height });
        if (!vOut || fileBytes(vOut) > MAX_VIDEO_BYTES) {
          tooBig += 1;
          continue;
        }
        list.push({ kind: 'video', uri: vOut, mimeType: 'video/mp4', width: x.width, height: x.height, durationSec: dur || undefined, thumb: (await inlineThumb(vOut))?.dataUri });
      }
      if (stopped()) return;
      if (tooBig) toast(t('msgScreens.videosLeftOut', { count: tooBig, size: formatBytes(MAX_VIDEO_BYTES) }));
      if (isPick) {
        // Chats tab camera: "Send to…" picks the chats
        setOutgoing(list);
        nav.push({ pathname: '/send-to', params: { depth: '2' } });
        return;
      }
      if (list.length === 1 ? sendMedia(chatId, list[0]) : sendMediaBatch(chatId, list)) setPosted(true);
    } catch (e) {
      log.warn('video_prepare_failed', { err: e });
      if (!stopped()) toast(t('msgScreens.prepareFailed'));
    } finally {
      setBusy(null);
    }
  };

  /** status: cut + compress, add the sticker layer, post (extra photos / videos become their own statuses) */
  const postAsStatus = async () => {
    if (busy || !share.checkMentions()) return;
    if (total > 0 && len < 1) return toast(t('msgScreens.videoTooShort'));
    if (len > MAX_STATUS_VIDEO_SEC + 0.5) {
      setTool('trim');
      return toast(t('msgScreens.statusVideoMaxTrim', { count: MAX_STATUS_VIDEO_SEC }));
    }
    setBusy(t('msgScreens.preparingVideo'));
    const mine = ++run.current;
    const stopped = () => run.current !== mine;
    const who = { audience: share.audience, allowShare: share.allowShare, scheduleAt: share.scheduleAt };
    const again = mainPosted.current;
    const failed: Extra[] = [];
    let tooBig = 0;
    let count = 0;
    try {
      if (!again) {
        const out = await prepareVideo(picked.uri, { trim, total, mute, hd: false, width: size.width, height: size.height });
        if (stopped()) return;
        if (!out) return toast(t('msgScreens.postVideoNeedsUpdate'));
        if (fileBytes(out) > MAX_VIDEO_BYTES) return toast(t('msgScreens.statusVideoTooBig', { size: formatBytes(MAX_VIDEO_BYTES) }));
        let overlayUri: string | undefined;
        if (hasMarks(edit)) {
          setBusy(t('msgScreens.addingOverlays'));
          overlayUri = (await renderLayer()) ?? undefined;
          if (stopped()) return;
          // a drawing or sticker may cover something private: never post the bare video
          if (!overlayUri && mustKeepMarks(edit)) return toast(t('msgScreens.videoEditsNotPosted'));
        }
        setBusy(t('msgScreens.posting'));
        const ok = await postStatus({ kind: 'video', uri: out, mimeType: 'video/mp4', caption: caption.trim() || undefined, durationSec: len || total, music, overlayUri, mentions: share.mentions, ...who });
        if (!ok) return;
        mainPosted.current = true;
        count = 1;
      }
      for (const x of extras) {
        if (stopped()) { failed.push(x); continue; }
        try {
          if (!x.video) {
            if (await postStatus({ kind: 'image', uri: x.uri, mimeType: photoMime(x.mimeType ?? undefined), ...who })) count += 1;
            else failed.push(x);
            continue;
          }
          const dur = Math.min(x.durationSec ?? 0, MAX_STATUS_VIDEO_SEC);
          setBusy(t('msgScreens.postingVideos'));
          const vOut = await prepareVideo(x.uri, { trim: { start: 0, end: dur }, total: x.durationSec ?? dur, mute: false, hd: false, width: x.width, height: x.height });
          if (vOut && fileBytes(vOut) > MAX_VIDEO_BYTES) {
            tooBig += 1;
            failed.push(x);
          } else if (vOut && !stopped() && await postStatus({ kind: 'video', uri: vOut, mimeType: 'video/mp4', durationSec: dur || undefined, ...who })) count += 1;
          else failed.push(x);
        } catch (e) {
          log.warn('status_extra_failed', { err: e });
          failed.push(x);
        }
      }
      if (failed.length) {
        // only what still has to be posted stays here
        setExtras(failed);
        toast(tooBig ? t('msgScreens.partPostedTooBig', { posted: partPostedText(count, failed.length), count: tooBig, size: formatBytes(MAX_VIDEO_BYTES) }) : partPostedText(count, failed.length));
        return;
      }
      share.postedToast(count || 1);
      statusPostedSignal.raise();
      setPosted(true);
    } catch (e) {
      log.warn('status_video_failed', { err: e });
      if (!stopped()) toast(t('msgScreens.prepareFailed'));
    } finally {
      setBusy(null);
    }
  };

  const left = total > 0 ? (trim.start / total) * usable : 0;
  const right = total > 0 ? (trim.end / total) * usable : usable;
  const head = total > 0 ? (Math.min(Math.max(pos, trim.start), trim.end) / total) * usable : 0;

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <LightStatusBar />
      {/* status: the hidden full-size sticker layer being saved as a PNG */}
      {layer ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0 }}>
          <View ref={attachLayer} collapsable={false}>
            <EditCanvas uri="" box={layer} edit={edit} onStickerLoad={(id) => layerPictures.current(id)} />
          </View>
        </View>
      ) : null}
      {isStatus ? (
        <View style={{ position: 'absolute', left: 0, right: 0, top: insets.top, bottom: insets.bottom, alignItems: 'center', justifyContent: 'center' }}>
          <VideoView player={player} nativeControls={false} contentFit="contain" style={{ width: box.width, height: box.height }} />
          <View style={{ position: 'absolute', width: box.width, height: box.height }}>
            <EditCanvas
              uri=""
              box={box}
              edit={edit}
              mode={tool === 'draw' ? 'draw' : text || stickers ? 'none' : 'move'}
              brush={brush}
              color={color}
              onStroke={(st) => patchEdit((e) => ({ ...e, strokes: [...e.strokes, st] }))}
              onOverlayChange={onOverlayChange}
              onOverlayDelete={onOverlayDelete}
              onOverlayTap={onOverlayTap}
              onOverlayDrag={setDrag}
            />
          </View>
        </View>
      ) : (
        <VideoView player={player} nativeControls={false} contentFit="contain" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
      )}

      {/* status: drawing tools */}
      {isStatus && tool === 'draw' ? (
        <>
          <View style={{ position: 'absolute', top: insets.top + 10, left: 12, right: 12, flexDirection: 'row', alignItems: 'center' }}>
            <Pressable onPress={() => setTool('main')} accessibilityRole="button" accessibilityLabel={t('msgScreens.doneDrawing')}
              style={({ pressed }) => ({ height: 42, paddingHorizontal: 18, borderRadius: 21, justifyContent: 'center', backgroundColor: pressed ? 'rgba(60,60,66,0.95)' : 'rgba(22,22,26,0.72)' })}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={colors.white}>{t('common.done')}</AppText>
            </Pressable>
            <View style={{ flex: 1 }} />
            {history.length ? (
              <View style={{ marginRight: 10 }}>
                <EditorButton label={t('store.undo')} onPress={undo}><Undo2 size={21} color={colors.white} /></EditorButton>
              </View>
            ) : null}
            <EditorButton label={t('msgScreens.drawing')} onPress={() => setTool('main')} active><Pencil size={20} color={colors.white} /></EditorButton>
          </View>
          <View style={{ position: 'absolute', right: 14, top: insets.top + 72 }}>
            <ColorSlider t={colorT} onChange={setColorT} brushPx={Math.max(BRUSH_WIDTH[brush] * box.width, 8)} />
          </View>
          <View style={{ position: 'absolute', left: 8, right: 8, bottom: insets.bottom + 14 }}>
            <BrushBar value={brush} onChange={setBrush} />
          </View>
        </>
      ) : null}
      {drag ? (
        <View pointerEvents="none" style={{ position: 'absolute', bottom: insets.bottom + 34, alignSelf: 'center', width: drag.overTrash ? 64 : 54, height: drag.overTrash ? 64 : 54, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: drag.overTrash ? colors.danger : 'rgba(22,22,26,0.8)' }}>
          <Trash2 size={24} color={colors.white} />
        </View>
      ) : null}

      {/* top bar */}
      {isStatus && (tool === 'draw' || drag) ? null : isStatus ? (
        <View style={{ position: 'absolute', top: insets.top + 10, left: 10, right: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <EditorButton label={t('common.close')} onPress={nav.back}><X size={22} color={colors.white} /></EditorButton>
          <View style={{ flex: 1 }} />
          <EditorButton label={music ? t('msgScreens.musicChange', { title: music.title }) : t('msgScreens.addMusic')} onPress={() => setMusicOpen(true)} active={!!music}><Music size={20} color={colors.white} /></EditorButton>
          {history.length ? <EditorButton label={t('store.undo')} onPress={undo}><Undo2 size={20} color={colors.white} /></EditorButton> : null}
          <EditorButton label={t(tool === 'trim' ? 'msgScreens.doneTrimming' : 'msgScreens.trimVideo')} onPress={() => setTool((t) => (t === 'trim' ? 'main' : 'trim'))} active={tool === 'trim'}><Scissors size={20} color={colors.white} /></EditorButton>
          <EditorButton label={t('msgScreens.addSticker')} onPress={() => setStickers(true)}><Sticker size={20} color={colors.white} /></EditorButton>
          <EditorButton label={t('msgScreens.addText')} onPress={() => setText({})}><AppText style={{ fontFamily: fonts.semibold, fontSize: 19 }} color={colors.white}>Aa</AppText></EditorButton>
          <EditorButton label={t('msgScreens.draw')} onPress={() => setTool('draw')}><Pencil size={20} color={colors.white} /></EditorButton>
        </View>
      ) : (
      <View style={{ position: 'absolute', top: insets.top + 10, left: 10, right: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <EditorButton label={t('common.close')} onPress={nav.back}><X size={22} color={colors.white} /></EditorButton>
        <View style={{ flex: 1 }} />
        <EditorButton label={t('msgScreens.saveToGallery')} onPress={() => void save()}><Download size={20} color={colors.white} /></EditorButton>
        <EditorButton
          label={t(quality === 'original' ? 'msgScreens.qualityOriginalChange' : hd ? 'msgScreens.qualityHdChange' : 'msgScreens.qualityStandardChange')}
          onPress={() => {
            const next = nextUploadQuality(quality);
            setQuality(next);
            toast(t(next === 'original' ? 'msgScreens.qualityOriginalVideoToast' : next === 'hd' ? 'msgScreens.qualityHd' : 'msgScreens.qualityStandard'));
          }}
          active={hd}
        >
          <View style={{ borderWidth: 1.6, borderColor: colors.white, borderRadius: 4, paddingHorizontal: 3, opacity: hd ? 1 : 0.65 }}>
            <AppText style={{ fontFamily: fonts.headingBold, fontSize: 10.5, lineHeight: 14 }} color={colors.white}>{quality === 'original' ? 'ORIG' : 'HD'}</AppText>
          </View>
        </EditorButton>
        {/* (stickers, text and drawing can't be burned into a chat video on the phone yet → no buttons that only say so) */}
      </View>
      )}

      {/* trim timeline + controls (status: under ✂) */}
      {isStatus && tool !== 'trim' ? null : (
      <View style={{ position: 'absolute', top: insets.top + 66, left: 12, right: 12 }}>
        <View onLayout={(e) => setStripW(e.nativeEvent.layout.width)} style={{ height: STRIP_H, justifyContent: 'center' }}>
          <View style={{ position: 'absolute', left: HANDLE_W, right: HANDLE_W, top: 4, bottom: 4, flexDirection: 'row', overflow: 'hidden', backgroundColor: colors.raised }}>
            {Array.from({ length: FRAMES }, (_, i) => (
              frames[i] ? <Image key={i} source={{ uri: frames[i]! }} style={{ flex: 1, height: '100%' }} resizeMode="cover" /> : <View key={i} style={{ flex: 1 }} />
            ))}
          </View>
          {/* dim what's cut off */}
          <View pointerEvents="none" style={{ position: 'absolute', left: HANDLE_W, width: left, top: 4, bottom: 4, backgroundColor: 'rgba(0,0,0,0.6)' }} />
          <View pointerEvents="none" style={{ position: 'absolute', left: HANDLE_W + right, right: HANDLE_W, top: 4, bottom: 4, backgroundColor: 'rgba(0,0,0,0.6)' }} />
          {/* the kept part: white frame */}
          <View pointerEvents="none" style={{ position: 'absolute', left: HANDLE_W + left, width: Math.max(0, right - left), top: 2, bottom: 2, borderTopWidth: 2.5, borderBottomWidth: 2.5, borderColor: colors.white }} />
          <View pointerEvents="none" style={{ position: 'absolute', left: HANDLE_W + head - 1, top: 0, bottom: 0, width: 3, borderRadius: 2, backgroundColor: colors.white }} />
          <View {...startResponder.panHandlers} accessibilityLabel={t('msgScreens.trimStart', { time: clipTime(trim.start) })} hitSlop={{ left: 12, right: 8, top: 8, bottom: 8 }}
            style={{ position: 'absolute', left: left, width: HANDLE_W, top: 2, bottom: 2, backgroundColor: colors.white, borderTopLeftRadius: 6, borderBottomLeftRadius: 6, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 3, height: 18, borderRadius: 2, backgroundColor: '#555' }} />
          </View>
          <View {...endResponder.panHandlers} accessibilityLabel={t('msgScreens.trimEnd', { time: clipTime(trim.end) })} hitSlop={{ left: 8, right: 12, top: 8, bottom: 8 }}
            style={{ position: 'absolute', left: HANDLE_W + right, width: HANDLE_W, top: 2, bottom: 2, backgroundColor: colors.white, borderTopRightRadius: 6, borderBottomRightRadius: 6, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 3, height: 18, borderRadius: 2, backgroundColor: '#555' }} />
          </View>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 10, gap: 8 }}>
          <Pressable onPress={() => { if (gif) return toast(t('msgScreens.gifNoSound')); setMute((m) => !m); }} accessibilityRole="switch" accessibilityLabel={t('msgScreens.sound')} accessibilityState={{ checked: !(mute || gif) }} hitSlop={6}
            style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(22,22,26,0.72)', alignItems: 'center', justifyContent: 'center' }}>
            {mute || gif ? <VolumeX size={20} color={colors.white} /> : <Volume2 size={20} color={colors.white} />}
          </Pressable>
          <View style={{ borderRadius: 16, backgroundColor: 'rgba(22,22,26,0.72)', paddingHorizontal: 12, paddingVertical: 7 }}>
            <AppText style={{ fontSize: 14 }} color={colors.white}>{`${clipTime(len || total)}${bytes ? ` • ${formatBytes(bytes)}` : ''}`}</AppText>
          </View>
          <View style={{ flex: 1 }} />
          {isStatus ? (
            <Pressable onPress={() => setTool('main')} accessibilityRole="button" style={{ borderRadius: 18, backgroundColor: colors.accent, paddingHorizontal: 16, paddingVertical: 8 }}>
              <AppText style={{ fontFamily: fonts.semibold }} color={colors.white}>{t('common.done')}</AppText>
            </Pressable>
          ) : (
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', borderRadius: 18, overflow: 'hidden', backgroundColor: 'rgba(22,22,26,0.72)' }}>
            <Pressable onPress={() => toggleGif(false)} accessibilityRole="radio" accessibilityLabel={t('msgScreens.sendAsVideo')} accessibilityState={{ checked: !gif }}
              style={{ paddingHorizontal: 14, paddingVertical: 8, backgroundColor: gif ? 'transparent' : colors.accent }}>
              <VideoIcon size={18} color={colors.white} />
            </Pressable>
            <Pressable onPress={() => toggleGif(true)} accessibilityRole="radio" accessibilityLabel={t('msgScreens.sendAsGif')} accessibilityState={{ checked: gif }}
              style={{ paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center', backgroundColor: gif ? colors.accent : 'transparent' }}>
              <View style={{ borderWidth: 1.5, borderColor: colors.white, borderRadius: 3, paddingHorizontal: 2 }}>
                <AppText style={{ fontFamily: fonts.bold, fontSize: 9, lineHeight: 12 }} color={colors.white}>GIF</AppText>
              </View>
            </Pressable>
          </View>
          )}
        </View>
        {isStatus && total > MAX_STATUS_VIDEO_SEC ? (
          <AppText style={{ fontSize: 13, marginTop: 8 }} color="rgba(255,255,255,0.8)">{t('msgScreens.statusVideoMax', { count: MAX_STATUS_VIDEO_SEC })}</AppText>
        ) : null}
      </View>
      )}

      {/* bottom: extra media, caption + view once, recipient + send */}
      {isStatus && (tool === 'draw' || drag) ? null : (
      <KeyboardAvoidingView behavior="padding" pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
        {isStatus ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 6 }}>
            <Pressable onPress={() => setMute((m) => !m)} accessibilityRole="switch" accessibilityLabel={t('msgScreens.videoSound')} accessibilityState={{ checked: !mute }} hitSlop={6}
              style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(22,22,26,0.72)', alignItems: 'center', justifyContent: 'center' }}>
              {mute ? <VolumeX size={20} color={colors.white} /> : <Volume2 size={20} color={colors.white} />}
            </Pressable>
            <Pressable onPress={() => setTool('trim')} accessibilityRole="button" accessibilityLabel={t('msgScreens.lengthTrim', { time: clipTime(len || total) })}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 16, backgroundColor: 'rgba(22,22,26,0.72)', paddingHorizontal: 12, paddingVertical: 7 }}>
              <Scissors size={14} color={colors.white} />
              <AppText style={{ fontSize: 14 }} color={colors.white}>{clipTime(len || total)}</AppText>
            </Pressable>
            {music ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 4, height: 34, borderRadius: 17, backgroundColor: 'rgba(0,0,0,0.55)', flexShrink: 1 }}>
                <Music size={14} color={colors.white} />
                <AppText numberOfLines={1} style={{ fontSize: 13.5, flexShrink: 1 }} color={colors.white}>{[music.title, music.artist].filter(Boolean).join(' · ')}</AppText>
                <Pressable onPress={() => setMusic(undefined)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('msgScreens.removeMusic')} style={{ padding: 4 }}><X size={14} color={colors.white} /></Pressable>
              </View>
            ) : null}
          </View>
        ) : null}
        {isStatus ? share.mentionChips : null}
        {extras.length ? (
          <FlatList
            data={extras}
            horizontal
            keyExtractor={(x) => x.key}
            contentContainerStyle={{ paddingHorizontal: 12, gap: 6 }}
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0, paddingVertical: 8 }}
            renderItem={({ item }) => (
              <Pressable onPress={() => setExtras((l) => l.filter((x) => x.key !== item.key))} accessibilityRole="button" accessibilityLabel={t(item.video ? 'msgScreens.removeVideo' : 'msgScreens.removePhoto')}
                style={{ width: 52, height: 52, borderRadius: 8, overflow: 'hidden', borderWidth: 2, borderColor: EDIT_ACCENT }}>
                <Image source={{ uri: item.uri }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
                <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center' }}><Trash2 size={16} color={colors.white} /></View>
              </Pressable>
            )}
          />
        ) : null}
        <View style={{ paddingHorizontal: 10, paddingTop: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 50, borderRadius: 25, backgroundColor: 'rgba(30,30,35,0.95)', paddingLeft: 6, paddingRight: 8 }}>
            <Pressable onPress={() => void addMore()} hitSlop={6} accessibilityRole="button" accessibilityLabel={t('msgScreens.addMorePhotosVideos')} style={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center' }}>
              <ImagePlus size={21} color={colors.white} />
            </Pressable>
            <TextInput
              ref={captionInput}
              onFocus={captionIncognito.onFocus}
              autoCorrect={captionIncognito.autoCorrect}
              value={caption}
              onChangeText={(v) => setCaption(v.slice(0, isStatus ? LIMITS.caption.max : LIMITS.message.max))}
              maxLength={isStatus ? LIMITS.caption.max : LIMITS.message.max}
              placeholder={t('msgScreens.addCaption')}
              placeholderTextColor="rgba(255,255,255,0.7)"
              multiline
              style={{ flex: 1, color: colors.white, fontFamily: fonts.regular, fontSize: 17, maxHeight: 110, paddingVertical: 12, paddingHorizontal: 6 }}
              accessibilityLabel={t('msgScreens.caption')}
            />
            {isStatus ? (
              <Pressable onPress={share.openMentions} hitSlop={6} accessibilityRole="button" accessibilityLabel={share.mentions.length ? t('msgScreens.mentionsEdit', { count: share.mentions.length }) : t('msgScreens.mentionSomeone')}
                style={{ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: share.mentions.length ? EDIT_ACCENT : 'transparent' }}>
                <AtSign size={22} color={colors.white} />
              </Pressable>
            ) : !extras.length && !gif ? (
              <Pressable onPress={() => { setViewOnce((v) => !v); toast(t(viewOnce ? 'msgScreens.viewOnceOff' : 'msgScreens.viewOnceVideoOn')); }} hitSlop={6}
                accessibilityRole="switch" accessibilityLabel={t('msgScreens.viewOnce')} accessibilityState={{ checked: viewOnce }}
                style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderStyle: viewOnce ? 'solid' : 'dashed', borderColor: viewOnce ? EDIT_ACCENT : colors.white, backgroundColor: viewOnce ? EDIT_ACCENT : 'transparent' }}>
                <AppText style={{ fontFamily: fonts.headingBold, fontSize: 14, lineHeight: 18 }} color={colors.white}>1</AppText>
              </Pressable>
            ) : null}
          </View>
        </View>
        {isStatus ? (
          <View style={{ marginTop: 10, backgroundColor: 'rgba(12,12,15,0.9)' }}>
            <StatusShareBar share={share} canPost={!busy} posting={!!busy} onPost={() => void postAsStatus()} bottomInset={insets.bottom} />
          </View>
        ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingTop: 10, paddingBottom: insets.bottom + 10, backgroundColor: 'rgba(12,12,15,0.9)', marginTop: 10 }}>
          {to || isPick ? (
            <View style={{ maxWidth: '70%', paddingHorizontal: 16, paddingVertical: 9, borderRadius: 20, backgroundColor: 'rgba(40,40,46,0.95)' }}>
              <AppText numberOfLines={1} style={{ fontSize: 15 }} color={isPick ? 'rgba(255,255,255,0.75)' : colors.white}>{isPick ? t('msgScreens.chooseWhoNext') : to}</AppText>
            </View>
          ) : null}
          <View style={{ flex: 1 }} />
          <Pressable onPress={() => void send()} disabled={!!busy} accessibilityRole="button" accessibilityLabel={isPick ? t('msgScreens.nextChooseChats') : t(gif ? (viewOnce ? 'msgScreens.sendGifViewOnce' : 'msgScreens.sendGif') : viewOnce ? 'msgScreens.sendVideoViewOnce' : 'msgScreens.sendVideo')}
            style={({ pressed }) => ({ width: 56, height: 56, borderRadius: 28, backgroundColor: pressed ? colors.accentHover : colors.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 })}>
            {isPick ? <ArrowRight size={24} color={colors.white} /> : <SendHorizontal size={24} color={colors.white} />}
            {extras.length ? (
              <View style={{ position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 11 }} color="#000">{extras.length + 1}</AppText>
              </View>
            ) : null}
          </Pressable>
        </View>
        )}
      </KeyboardAvoidingView>
      )}

      {isStatus ? (
        <>
          <StickerPicker visible={stickers} onPick={addSticker} onMusic={() => setMusicOpen(true)} onClose={() => setStickers(false)} />
          {text ? <TextComposer initial={editingText} boxW={box.width} onDone={finishText} onCancel={() => setText(null)} /> : null}
          <MusicPicker visible={musicOpen} onClose={() => setMusicOpen(false)} onPick={(m) => { setMusicOpen(false); setMusic(m); }} />
          {music && !musicOpen && !busy ? <StatusMusicLoop key={music.uri + music.startSec} music={music} paused={!focused} /> : null}
          <StatusShareSheet share={share} canPost={!busy} onPost={() => void postAsStatus()} />
        </>
      ) : null}
      <ConfirmDialog
        visible={!!leave}
        title={t(isStatus ? 'msgScreens.discardStatus' : 'msgScreens.discardVideo')}
        message={t(isStatus ? 'msgScreens.discardStatusMsg' : 'msgScreens.discardVideoMsg')}
        confirmLabel={t('msgScreens.discard')}
        onConfirm={() => { const go = leave; setLeave(null); go?.(); }}
        onCancel={() => setLeave(null)}
      />

      {busy ? (
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <ActivityIndicator color={colors.white} size="large" />
          <AppText color={colors.white}>{busy}</AppText>
        </View>
      ) : null}
    </View>
  );
}
