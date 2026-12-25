import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, KeyboardAvoidingView, PixelRatio, Pressable, TextInput, View, useWindowDimensions, type TextInputInstance } from 'react-native';
import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import { ArrowRight, AtSign, Crop, Download, ImagePlus, Music, Pencil, SendHorizontal, Sticker, Trash2, Undo2, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EditCanvas, editId, emptyEdit, hasMarks, setEditorScreenHeight, useLatest, type Overlay, type PhotoEdit } from '@/components/editor/EditCanvas';
import { BrushBar, ColorSlider, CropStage, EditorButton, TextComposer, EDIT_ACCENT } from '@/components/editor/EditorParts';
import { SHAPE_COLORS, StickerPicker, type StickerPick } from '@/components/editor/Stickers';
import { mustKeepMarks, partPostedText, waitForPictures } from '@/components/screenLogic';
import { ConfirmDialog } from '@/components/Sheets';
import { MusicPicker } from '@/components/status/MusicPicker';
import { StatusMusicLoop } from '@/components/status/StatusPlayback';
import { StatusShareBar, StatusShareSheet, statusPostedSignal, useStatusShare } from '@/components/status/StatusShare';
import { getPerson } from '@/data/people';
import { BRUSH_WIDTH, colorAt, cropPoint, exportSize, fitContain, rectToPixels, rotatePointCw, type BrushId, type NormRect } from '@/lib/editorMath';
import { canFlatten, flattenView } from '@/lib/flatten';
import { canEditPhotos, cropRotate, pixelatedCopy } from '@/lib/imagePrep';
import { nav } from '@/lib/nav';
import { photoMime, PICK_CHAT, setOutgoing, takePendingPhotos, type PickedPhoto } from '@/lib/pendingMedia';
import { log } from '@/lib/storage/expo';
import { MAX_STATUS_PHOTOS } from '@/lib/statusEditor';
import { LIMITS } from '@/lib/validation';
import { nowMs } from '@/lib/time';
import { LightStatusBar } from '@/components/Screen';
import { MAX_BATCH_PHOTOS, useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { useIncognitoInput } from '@/lib/incognitoKeyboard';
import type { StatusMusicPick } from '@/store/live';
import { useLeaveGuard } from '@/components/leaveGuard';
import { colors, fonts } from '@/theme';
import { dataSettings } from '@/lib/dataSettings';
import { nextUploadQuality, type UploadQuality } from '@/lib/dataSettingsCore';
import { withSystemUi } from '@/lib/appLock';

interface Item extends PickedPhoto {
  key: string;
  caption: string;
  edit: PhotoEdit;
  /** blur brush mosaic for this photo; null = this build can't make one (solid band instead) */
  pixelUri?: string | null;
  /** status: a song that plays with this photo */
  music?: StatusMusicPick;
}
let seq = 0;
const noop = () => {};
/** resolves true when `start`'s callback runs, false after `ms` */
const loadedWithin = (ms: number, start: (done: () => void) => void) => new Promise<boolean>((r) => {
  start(() => r(true));
  setTimeout(() => r(false), ms);
});
const toItem = (p: PickedPhoto): Item => ({ ...p, key: `p${++seq}`, caption: '', edit: emptyEdit() });
const FULL: NormRect = { x: 0, y: 0, w: 1, h: 1 };
const isFull = (r: NormRect) => r.x <= 0.001 && r.y <= 0.001 && r.w >= 0.999 && r.h >= 0.999;
const frames = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

/** Move every mark along with the photo when it is turned / cut (sizes are fractions of its width). */
function moveMarks(e: PhotoEdit, map: (x: number, y: number) => [number, number], widthFactor: number, turn = 0): PhotoEdit {
  return {
    strokes: e.strokes.map((s) => {
      const points: number[] = [];
      for (let i = 0; i < s.points.length; i += 2) points.push(...map(s.points[i], s.points[i + 1]));
      return { ...s, points, width: s.width * widthFactor };
    }),
    overlays: e.overlays.map((o) => {
      const [x, y] = map(o.x, o.y);
      return { ...o, x, y, scale: o.scale * widthFactor, rotate: o.rotate + turn };
    }),
  };
}

/** Photo editor shown before photos are sent, and for "Edit" in the photo viewer. */
export default function MediaPreview() {
  const captionInput = useRef<TextInputInstance>(null);
  const captionIncognito = useIncognitoInput(captionInput);
  const { chatId, target } = useLocalSearchParams<{ chatId: string; target?: string }>();
  const isStatus = target === 'status';
  const { state, sendMediaBatch, postStatus, toast } = useApp();
  const share = useStatusShare();
  const [musicOpen, setMusicOpen] = useState(false);
  const [posted, setPosted] = useState(false);
  /** Mentions / Close friends opened on top: the song waits */
  const focused = useIsFocused();
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [items, setItems] = useState<Item[]>(() => takePendingPhotos(chatId ?? '').map(toItem));
  const [index, setIndex] = useState(0);
  // Starts from the Media upload quality setting; the HD button cycles Standard → HD → Original (a status stays at
  // most HD).
  const [quality, setQuality] = useState<UploadQuality>(() => {
    const q = dataSettings.get().uploadQuality;
    return isStatus && q === 'original' ? 'hd' : q;
  });
  const hd = quality !== 'standard';
  const [viewOnce, setViewOnce] = useState(false);
  const [mode, setMode] = useState<'main' | 'draw' | 'crop'>('main');
  const [brush, setBrush] = useState<BrushId>('medium');
  const [colorT, setColorT] = useState(2 / 7); // red
  const [text, setText] = useState<null | { id?: string }>(null);
  const [stickers, setStickers] = useState(false);
  const [drag, setDrag] = useState<null | { overTrash: boolean }>(null);
  const [crop, setCrop] = useState<NormRect>(FULL);
  const [busy, setBusy] = useState<string | null>(null);
  // a chat photo with drawings, stickers, text or a caption: ✕ / back asks before throwing the work away
  const [sent, setSent] = useState(false);
  const edited = !isStatus && chatId !== PICK_CHAT && items.some((x) => hasMarks(x.edit) || !!x.caption.trim());
  /** which send is running: Back while it prepares moves on, and the old one then sends nothing */
  const run = useRef(0);
  useLeaveGuard(!sent && !posted && (isStatus || edited || !!busy || mode !== 'main'), (repeat) => {
    if (busy) {
      run.current += 1;
      setBusy(t('msgScreens.stopping'));
    } else if (mode !== 'main') {
      setCrop(FULL);
      setMode('main');
    } else setLeave(() => repeat);
  });
  useEffect(() => { if (sent) nav.back(); }, [sent]);
  /** album strip: the photo waiting for "Remove this photo?" */
  const [removeAsk, setRemoveAsk] = useState<string | null>(null);
  /** the hidden full-size copy being flattened */
  const [exporting, setExporting] = useState<null | { item: Item; box: { width: number; height: number } }>(null);
  const exportRef = useRef<React.ComponentRef<typeof View>>(null);
  const exportLoaded = useRef<{ photo: () => void; mosaic: () => void; sticker: (id: string) => void }>({ photo: noop, mosaic: noop, sticker: noop });

  const chat = state.chats.find((c) => c.id === chatId);
  const to = chat ? (chat.isSelf ? t('common.you') : chat.type === 'direct' ? getPerson(chat.avatarId).name : chat.title) : '';
  const current = items[Math.min(index, items.length - 1)];
  const color = colorAt(colorT);

  useEffect(() => setEditorScreenHeight(height), [height]);

  // photos from some sources come without a size: read it once (the canvas needs the shape)
  const needSize = current && (!current.width || !current.height) ? current : null;
  useEffect(() => {
    if (!needSize) return;
    Image.getSize(needSize.uri, (w, h) => setItems((list) => list.map((x) => (x.key === needSize.key ? { ...x, width: w, height: h } : x))), () => {
      setItems((list) => list.map((x) => (x.key === needSize.key ? { ...x, width: 3, height: 4 } : x)));
    });
  }, [needSize]);

  // the blur brush needs a mosaic copy of the photo: made the first time it's picked
  const needPixel = current && current.pixelUri === undefined && (brush === 'blur' || current.edit.strokes.some((s) => s.brush === 'blur')) ? current : null;
  const [pixelKey, pixelSource] = needPixel ? [needPixel.key, needPixel.uri] : [];
  const latest = useLatest({ toast });
  // by key, not by item: a stroke or a store update must not start the copy again
  useEffect(() => {
    if (!pixelKey || !pixelSource) return;
    let alive = true;
    void pixelatedCopy(pixelSource).then((p) => {
      if (!alive) return;
      if (!p) latest().toast(t('msgScreens.blurNeedsUpdate'));
      setItems((list) => list.map((x) => (x.key === pixelKey ? { ...x, pixelUri: p } : x)));
    });
    return () => { alive = false; };
  }, [pixelKey, pixelSource, latest]);

  const patchCurrent = useCallback((f: (x: Item) => Item) => {
    if (!current) return;
    setItems((list) => list.map((x) => (x.key === current.key ? f(x) : x)));
  }, [current]);
  /** per-photo undo history: the edit before each change (stickers, text and drawing alike) */
  const [history, setHistory] = useState<Record<string, PhotoEdit[]>>({});
  /** a continuous gesture (dragging / pinching one sticker) is one undo step, not one per frame */
  const lastPush = useRef<{ tag: string; at: number } | null>(null);
  const patchEdit = useCallback((f: (e: PhotoEdit) => PhotoEdit, tag?: string) => {
    if (!current) return;
    const at = nowMs();
    const key = tag ? `${current.key}:${tag}` : null;
    const merge = !!key && lastPush.current?.tag === key && at - lastPush.current.at < 1000;
    lastPush.current = key ? { tag: key, at } : null;
    if (!merge) {
      const prev = current.edit;
      setHistory((h) => ({ ...h, [current.key]: [...(h[current.key] ?? []).slice(-30), prev] }));
    }
    patchCurrent((x) => ({ ...x, edit: f(x.edit) }));
  }, [current, patchCurrent]);
  const canUndo = !!current && !!history[current.key]?.length;
  const undo = () => {
    if (!current) return;
    const prev = history[current.key]?.at(-1);
    if (!prev) return;
    lastPush.current = null;
    // the music chip follows the music pick, not the undo history
    const isMusic = (o: Overlay) => o.type === 'card' && o.card === 'music';
    patchCurrent((x) => ({ ...x, edit: { ...prev, overlays: [...prev.overlays.filter((o) => !isMusic(o)), ...x.edit.overlays.filter(isMusic)] } }));
    setHistory((h) => ({ ...h, [current.key]: (h[current.key] ?? []).slice(0, -1) }));
  };
  /** crop / rotate move every mark: older undo steps no longer line up with the new photo */
  const forgetHistory = (key: string) => setHistory((h) => ({ ...h, [key]: [] }));

  /* ---------------- layout ---------------- */
  const areaW = width;
  const areaH = height - insets.top - insets.bottom;
  const box = current ? fitContain(current.width ?? 3, current.height ?? 4, areaW, areaH) : { width: areaW, height: areaH };
  const cropBox = current ? fitContain(current.width ?? 3, current.height ?? 4, areaW - 40, areaH - 170) : box;

  /* ---------------- flattening ---------------- */
  /** null: the edits couldn't be put on the photo, so it must not go out */
  const flatten = async (item: Item): Promise<{ uri: string; width?: number; height?: number; mimeType: string } | null> => {
    const base = { uri: item.uri, width: item.width, height: item.height, mimeType: photoMime(item.mimeType) };
    if (!hasMarks(item.edit)) return base;
    const without = mustKeepMarks(item.edit) ? null : base;
    if (!canFlatten()) return without;
    let pixelUri = item.pixelUri;
    if (pixelUri === undefined && item.edit.strokes.some((s) => s.brush === 'blur')) pixelUri = await pixelatedCopy(item.uri);
    const px = exportSize(item.width ?? 0, item.height ?? 0, quality);
    const ratio = PixelRatio.get();
    const stage = { item: { ...item, pixelUri }, box: { width: px.width / ratio, height: px.height / ratio } };
    const photo = loadedWithin(8000, (done) => { exportLoaded.current.photo = done; });
    const mosaic = loadedWithin(4000, (done) => { exportLoaded.current.mosaic = done; });
    const pictures = waitForPictures(item.edit.overlays.filter((o) => o.type === 'image').map((o) => o.id), 8000);
    exportLoaded.current.sticker = pictures.loaded;
    try {
      setExporting(stage);
      if (!(await photo) || !(await pictures.ready)) return without;
      // mosaic not drawn in time: the same strokes become a solid band, never the bare photo
      if (pixelUri && item.edit.strokes.some((s) => s.brush === 'blur') && !(await mosaic)) {
        setExporting({ ...stage, item: { ...item, pixelUri: null } });
        await frames();
      }
      // the mosaic is drawn a frame or two after it has loaded
      await frames();
      await frames();
      const uri = await flattenView(exportRef.current, px);
      return uri ? { uri, width: px.width, height: px.height, mimeType: 'image/jpeg' } : without;
    } finally {
      setExporting(null);
    }
  };

  const save = async () => {
    if (!current || busy) return;
    setBusy(t('msgScreens.saving'));
    try {
      const out = await flatten(current);
      if (!out) return toast(t('msgScreens.editsNotSaved'));
      const perm = await withSystemUi(() => requestPermissionsAsync(true));
      if (!perm.granted) return toast(t('msgScreens.allowGallerySave'));
      await Asset.create(out.uri);
      toast(t('msgScreens.saved'));
    } catch (e) {
      log.warn('editor_save_failed', { err: e });
      toast(t('msgScreens.saveGalleryFailed'));
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    if (!chatId || !items.length || busy) return;
    setBusy(items.some((x) => hasMarks(x.edit)) ? t('msgScreens.preparing') : null);
    const mine = ++run.current;
    try {
      const inputs = [];
      for (const x of items) {
        const out = await flatten(x);
        if (run.current !== mine) return;
        if (!out) return toast(t('msgScreens.editsNotSent'));
        inputs.push({ kind: 'image' as const, uri: out.uri, mimeType: out.mimeType, width: out.width, height: out.height, caption: x.caption.trim() || undefined, hd, quality, viewOnce: viewOnce && items.length === 1 });
      }
      // from the Chats tab camera: pick the chats next
      if (chatId === PICK_CHAT) {
        setOutgoing(inputs);
        nav.push({ pathname: '/send-to', params: { depth: '2' } });
        return;
      }
      if (sendMediaBatch(chatId, inputs)) setSent(true);
    } finally {
      setBusy(null);
    }
  };

  /** photos already posted from this editor (a second try goes on after them) */
  const postedSoFar = useRef(0);
  /** status: each photo becomes its own status (mentions go with the first) */
  const postAll = async () => {
    if (!items.length || busy || !share.checkMentions()) return;
    setBusy(items.length > 1 ? t('msgScreens.postingPhotos', { count: items.length }) : t('msgScreens.posting'));
    const mine = ++run.current;
    let done = 0;
    let unedited = false;
    try {
      for (const x of items) {
        const out = await flatten(x);
        if (run.current !== mine) break;
        if (!out) { unedited = true; break; }
        const ok = await postStatus({
          kind: 'image', uri: out.uri, mimeType: out.mimeType, caption: x.caption.trim() || undefined, music: x.music,
          audience: share.audience, mentions: postedSoFar.current === 0 ? share.mentions : [], allowShare: share.allowShare, scheduleAt: share.scheduleAt,
        });
        if (!ok) break;
        done += 1;
        postedSoFar.current += 1;
        if (run.current !== mine) break;
      }
    } finally {
      setBusy(null);
    }
    if (done === items.length) {
      share.postedToast(postedSoFar.current);
      statusPostedSignal.raise();
      setPosted(true);
      return;
    }
    // only what still has to be posted stays here
    if (done) {
      setItems(items.slice(done));
      setIndex(0);
    }
    if (unedited) toast(t('msgScreens.editsNotPosted'));
    else if (done) toast(partPostedText(done, items.length - done));
  };
  useEffect(() => {
    if (posted) nav.back();
  }, [posted]);

  /* ---------------- crop & rotate ---------------- */
  const rotate = async () => {
    if (!current || busy) return;
    if (!canEditPhotos()) return toast(t('msgScreens.cropNeedsUpdate'));
    setBusy(t('msgScreens.rotating'));
    const out = await cropRotate(current.uri, { rotate: 90 });
    setBusy(null);
    if (!out) return toast(t('msgScreens.rotateFailed'));
    const oldW = current.width ?? out.height;
    patchCurrent((x) => ({ ...x, uri: out.uri, width: out.width, height: out.height, mimeType: 'image/jpeg', pixelUri: undefined, edit: moveMarks(x.edit, rotatePointCw, oldW / (out.width || oldW), 90) }));
    forgetHistory(current.key);
    setCrop(FULL);
  };
  const applyCrop = async () => {
    if (!current) return;
    if (isFull(crop)) return setMode('main');
    if (!canEditPhotos()) return toast(t('msgScreens.cropNeedsUpdate'));
    setBusy(t('msgScreens.cropping'));
    const out = await cropRotate(current.uri, { crop: rectToPixels(crop, current.width ?? 0, current.height ?? 0) });
    setBusy(null);
    if (!out) return toast(t('msgScreens.cropFailed'));
    const r = crop;
    patchCurrent((x) => ({ ...x, uri: out.uri, width: out.width, height: out.height, mimeType: 'image/jpeg', pixelUri: undefined, edit: moveMarks(x.edit, (px, py) => cropPoint(px, py, r), 1 / r.w) }));
    forgetHistory(current.key);
    setCrop(FULL);
    setMode('main');
  };

  /* ---------------- stickers & text ---------------- */
  const addSticker = (p: StickerPick) => {
    setStickers(false);
    const base = { id: editId('o'), x: 0.5, y: 0.45, scale: 1, rotate: 0, color: '#fff', style: 0 as const, text: '' };
    const o: Overlay = p.type === 'emoji' ? { ...base, type: 'emoji', text: p.text }
      : p.type === 'shape' ? { ...base, type: 'shape', shape: p.shape, color: SHAPE_COLORS[0] }
        : p.type === 'card' ? { ...base, type: 'card', card: p.card, text: p.text, y: 0.35 }
          : { ...base, type: 'image', uri: p.uri, aspect: p.aspect };
    patchEdit((e) => ({ ...e, overlays: [...e.overlays, o] }));
  };
  /* ---------------- music (status) ---------------- */
  const setMusic = (m: StatusMusicPick | undefined) => {
    const label = m ? [m.title, m.artist].filter(Boolean).join(' · ') : '';
    patchCurrent((x) => {
      const others = x.edit.overlays.filter((o) => !(o.type === 'card' && o.card === 'music'));
      const old = x.edit.overlays.find((o) => o.type === 'card' && o.card === 'music');
      const chip: Overlay[] = m ? [{ ...(old ?? { id: editId('o'), x: 0.5, y: 0.2, scale: 1, rotate: 0, color: '#fff', style: 0 }), type: 'card', card: 'music', text: label }] : [];
      return { ...x, music: m, edit: { ...x.edit, overlays: [...others, ...chip] } };
    });
  };
  const editingText = text?.id ? current?.edit.overlays.find((o) => o.id === text.id) ?? null : null;
  const finishText = (t: Pick<Overlay, 'text' | 'color' | 'style' | 'font' | 'align'>) => {
    const id = text?.id;
    setText(null);
    patchEdit((e) => ({
      ...e,
      overlays: id ? e.overlays.map((o) => (o.id === id ? { ...o, ...t } : o)) : [...e.overlays, { id: editId('o'), type: 'text', x: 0.5, y: 0.4, scale: 1, rotate: 0, ...t }],
    }));
  };
  const onOverlayChange = useCallback((id: string, p: Partial<Overlay>) => patchEdit((e) => ({ ...e, overlays: e.overlays.map((o) => (o.id === id ? { ...o, ...p } : o)) }), `o:${id}`), [patchEdit]);
  const onOverlayDelete = useCallback((id: string) => patchEdit((e) => ({ ...e, overlays: e.overlays.filter((o) => o.id !== id) })), [patchEdit]);
  const onOverlayTap = useCallback((id: string) => {
    const o = current?.edit.overlays.find((x) => x.id === id);
    if (o?.type === 'text') setText({ id });
    // shapes: tap to try the next colour
    if (o?.type === 'shape') onOverlayChange(id, { color: SHAPE_COLORS[(SHAPE_COLORS.indexOf(o.color) + 1) % SHAPE_COLORS.length] });
    if (o?.type === 'card' && o.card === 'music') setMusicOpen(true);
  }, [current, onOverlayChange]);

  /* ---------------- album ---------------- */
  const remove = (key: string) => {
    const next = items.filter((x) => x.key !== key);
    if (!next.length) return nav.back();
    setItems(next);
    setIndex((i) => Math.min(i, next.length - 1));
  };
  const maxPhotos = isStatus ? MAX_STATUS_PHOTOS : MAX_BATCH_PHOTOS;
  const addMore = async () => {
    const room = maxPhotos - items.length;
    if (room <= 0) return toast(isStatus ? t('msgScreens.maxPostPhotos', { count: maxPhotos }) : t('store.maxBatchPhotos', { count: MAX_BATCH_PHOTOS }));
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: room, quality: 1, exif: false })).catch(() => null);
    if (!r || r.canceled) return;
    setItems((list) => [...list, ...r.assets.slice(0, room).map((a) => toItem({ uri: a.uri, width: a.width, height: a.height, mimeType: photoMime(a.mimeType) }))]);
    setViewOnce(false);
  };
  // a status caption is cut to 1,024 by the server: stop there instead of losing the end
  const captionMax = isStatus ? LIMITS.caption.max : LIMITS.message.max;
  const setCaption = (t: string) => patchCurrent((x) => ({ ...x, caption: t.slice(0, captionMax) }));

  if (!current) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        <LightStatusBar />
        <AppText color={colors.textSecondary}>{t('msgScreens.noPhotosSelected')}</AppText>
        <Pressable onPress={nav.back} accessibilityRole="button"><AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('common.back')}</AppText></Pressable>
      </View>
    );
  }

  const exportStage = exporting ? (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0 }}>
      <View ref={exportRef} collapsable={false}>
        <EditCanvas key={exporting.item.key} uri={exporting.item.uri} box={exporting.box} edit={exporting.item.edit} pixelUri={exporting.item.pixelUri}
          onImageLoad={() => exportLoaded.current.photo()} onStickerLoad={(id) => exportLoaded.current.sticker(id)} />
      </View>
      {/* says when the mosaic has loaded (react-native-svg's own onLoad stays silent for a cached picture) */}
      {exporting.item.pixelUri ? (
        <Image source={{ uri: exporting.item.pixelUri }} resizeMethod="scale" onLoad={() => exportLoaded.current.mosaic()} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} />
      ) : null}
    </View>
  ) : null;

  if (mode === 'crop') {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top + 12, paddingBottom: insets.bottom }}>
        <LightStatusBar />
        <CropStage uri={current.uri} box={cropBox} rect={crop} onRect={setCrop} busy={!!busy}
          onRotate={() => void rotate()} onReset={() => setCrop(FULL)} onCancel={() => { setCrop(FULL); setMode('main'); }} onDone={() => void applyCrop()} />
        {busy ? <ActivityIndicator color={colors.white} style={{ position: 'absolute', alignSelf: 'center', top: '48%' }} /> : null}
      </View>
    );
  }

  const drawing = mode === 'draw';
  const brushPx = BRUSH_WIDTH[brush] * box.width;

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <LightStatusBar />
      {exportStage}
      {/* the photo, centred edge to edge */}
      <View style={{ position: 'absolute', left: 0, right: 0, top: insets.top, bottom: insets.bottom, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' }}>
        <EditCanvas
          uri={current.uri}
          box={box}
          edit={current.edit}
          pixelUri={current.pixelUri}
          mode={drawing ? 'draw' : text || stickers ? 'none' : 'move'}
          brush={brush}
          color={color}
          onStroke={(s) => patchEdit((e) => ({ ...e, strokes: [...e.strokes, s] }))}
          onOverlayChange={onOverlayChange}
          onOverlayDelete={onOverlayDelete}
          onOverlayTap={onOverlayTap}
          onOverlayDrag={setDrag}
        />
      </View>

      {/* top bar */}
      {drag ? null : drawing ? (
        <View style={{ position: 'absolute', top: insets.top + 10, left: 12, right: 12, flexDirection: 'row', alignItems: 'center' }}>
          <Pressable onPress={() => setMode('main')} accessibilityRole="button" accessibilityLabel={t('msgScreens.doneDrawing')}
            style={({ pressed }) => ({ height: 42, paddingHorizontal: 18, borderRadius: 21, justifyContent: 'center', backgroundColor: pressed ? 'rgba(60,60,66,0.95)' : 'rgba(22,22,26,0.72)' })}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={colors.white}>{t('common.done')}</AppText>
          </Pressable>
          <View style={{ flex: 1 }} />
          {canUndo ? (
            <View style={{ marginRight: 10 }}>
              <EditorButton label={t('store.undo')} onPress={undo}><Undo2 size={21} color={colors.white} /></EditorButton>
            </View>
          ) : null}
          <EditorButton label={t('msgScreens.drawing')} onPress={() => setMode('main')} active><Pencil size={20} color={colors.white} /></EditorButton>
        </View>
      ) : (
        <View style={{ position: 'absolute', top: insets.top + 10, left: 10, right: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <EditorButton label={t('common.close')} onPress={nav.back}><X size={22} color={colors.white} /></EditorButton>
          <View style={{ flex: 1 }} />
          {isStatus ? (
            <EditorButton label={current.music ? t('msgScreens.musicChange', { title: current.music.title }) : t('msgScreens.addMusic')} onPress={() => setMusicOpen(true)} active={!!current.music}><Music size={20} color={colors.white} /></EditorButton>
          ) : null}
          {isStatus ? null : <EditorButton label={t('msgScreens.saveToGallery')} onPress={() => void save()}><Download size={20} color={colors.white} /></EditorButton>}
          {isStatus ? null : (
            <EditorButton
              label={t(quality === 'original' ? 'msgScreens.qualityOriginalChange' : hd ? 'msgScreens.qualityHdChange' : 'msgScreens.qualityStandardChange')}
              onPress={() => {
                const next = nextUploadQuality(quality);
                setQuality(next);
                toast(t(next === 'original' ? 'msgScreens.qualityOriginalToast' : next === 'hd' ? 'msgScreens.qualityHd' : 'msgScreens.qualityStandard'));
              }}
              active={hd}
            >
              <View style={{ borderWidth: 1.6, borderColor: colors.white, borderRadius: 4, paddingHorizontal: 3, opacity: hd ? 1 : 0.65 }}>
                <AppText style={{ fontFamily: fonts.headingBold, fontSize: 10.5, lineHeight: 14 }} color={colors.white}>{quality === 'original' ? 'ORIG' : 'HD'}</AppText>
              </View>
            </EditorButton>
          )}
          {canUndo ? <EditorButton label={t('store.undo')} onPress={undo}><Undo2 size={20} color={colors.white} /></EditorButton> : null}
          <EditorButton label={t('msgScreens.cropRotate')} onPress={() => { setCrop(FULL); setMode('crop'); }}><Crop size={20} color={colors.white} /></EditorButton>
          <EditorButton label={t('msgScreens.addSticker')} onPress={() => setStickers(true)}><Sticker size={20} color={colors.white} /></EditorButton>
          <EditorButton label={t('msgScreens.addText')} onPress={() => setText({})}><AppText style={{ fontFamily: fonts.semibold, fontSize: 19 }} color={colors.white}>Aa</AppText></EditorButton>
          <EditorButton label={t('msgScreens.draw')} onPress={() => setMode('draw')}><Pencil size={20} color={colors.white} /></EditorButton>
        </View>
      )}

      {drawing ? (
        <>
          <View style={{ position: 'absolute', right: 14, top: insets.top + 72 }}>
            <ColorSlider t={colorT} onChange={setColorT} brushPx={brush === 'blur' ? brushPx : Math.max(brushPx, 8)} />
          </View>
          <View style={{ position: 'absolute', left: 8, right: 8, bottom: insets.bottom + 14 }}>
            <BrushBar value={brush} onChange={setBrush} />
          </View>
        </>
      ) : null}

      {/* the bin while a sticker / text is dragged */}
      {drag ? (
        <View pointerEvents="none" style={{ position: 'absolute', bottom: insets.bottom + 34, alignSelf: 'center', width: drag.overTrash ? 64 : 54, height: drag.overTrash ? 64 : 54, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: drag.overTrash ? colors.danger : 'rgba(22,22,26,0.8)' }}>
          <Trash2 size={24} color={colors.white} />
        </View>
      ) : null}

      {/* bottom: album strip, caption + view once, recipient + send */}
      {!drawing && !drag ? (
        <KeyboardAvoidingView behavior="padding" pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
          {items.length > 1 ? (
            <FlatList
              data={items}
              horizontal
              keyExtractor={(x) => x.key}
              contentContainerStyle={{ paddingHorizontal: 12, gap: 6 }}
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0, paddingVertical: 8 }}
              renderItem={({ item, index: i }) => (
                <Pressable onPress={() => (i === index ? setRemoveAsk(item.key) : setIndex(i))} accessibilityRole="button"
                  accessibilityLabel={t(i === index ? 'msgScreens.removePhotoN' : 'msgScreens.photoN', { n: i + 1 })} accessibilityState={{ selected: i === index }}
                  style={{ width: 52, height: 52, borderRadius: 8, overflow: 'hidden', borderWidth: 2, borderColor: i === index ? EDIT_ACCENT : 'transparent' }}>
                  <Image source={{ uri: item.uri }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
                  {i === index ? <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' }}><Trash2 size={18} color={colors.white} /></View> : null}
                </Pressable>
              )}
            />
          ) : null}
          {isStatus ? share.mentionChips : null}
          {isStatus && current.music ? (
            <View style={{ alignItems: 'center', paddingTop: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 6, height: 34, borderRadius: 17, backgroundColor: 'rgba(0,0,0,0.55)', maxWidth: '80%' }}>
                <Music size={15} color={colors.white} />
                <AppText numberOfLines={1} style={{ fontSize: 13.5, flexShrink: 1 }} color={colors.white}>{[current.music.title, current.music.artist].filter(Boolean).join(' · ')} · {current.music.durationSec}s</AppText>
                <Pressable onPress={() => setMusic(undefined)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t('msgScreens.removeMusic')} style={{ padding: 4 }}><X size={15} color={colors.white} /></Pressable>
              </View>
            </View>
          ) : null}
          <View style={{ paddingHorizontal: 10, paddingTop: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 50, borderRadius: 25, backgroundColor: 'rgba(30,30,35,0.95)', paddingLeft: 6, paddingRight: 8 }}>
              {items.length < maxPhotos ? (
                <Pressable onPress={() => void addMore()} hitSlop={6} accessibilityRole="button" accessibilityLabel={t('msgScreens.addMorePhotos')} style={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center' }}>
                  <ImagePlus size={21} color={colors.white} />
                </Pressable>
              ) : <View style={{ width: 10 }} />}
              <TextInput
                ref={captionInput}
                onFocus={captionIncognito.onFocus}
                autoCorrect={captionIncognito.autoCorrect}
                value={current.caption}
                onChangeText={setCaption}
                maxLength={captionMax}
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
              ) : items.length === 1 ? (
                <Pressable onPress={() => { setViewOnce((v) => !v); toast(t(viewOnce ? 'msgScreens.viewOnceOff' : 'msgScreens.viewOncePhotoOn')); }} hitSlop={6}
                  accessibilityRole="switch" accessibilityLabel={t('msgScreens.viewOnce')} accessibilityState={{ checked: viewOnce }}
                  style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderStyle: viewOnce ? 'solid' : 'dashed', borderColor: viewOnce ? EDIT_ACCENT : colors.white, backgroundColor: viewOnce ? EDIT_ACCENT : 'transparent' }}>
                  <AppText style={{ fontFamily: fonts.headingBold, fontSize: 14, lineHeight: 18 }} color={colors.white}>1</AppText>
                </Pressable>
              ) : null}
            </View>
          </View>
          {isStatus ? (
            <View style={{ marginTop: 10, backgroundColor: 'rgba(12,12,15,0.9)' }}>
              <StatusShareBar share={share} canPost={!busy} posting={!!busy} onPost={() => void postAll()} bottomInset={insets.bottom} />
            </View>
          ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingTop: 10, paddingBottom: insets.bottom + 10, backgroundColor: 'rgba(12,12,15,0.9)', marginTop: 10 }}>
            {to || chatId === PICK_CHAT ? (
              <View style={{ maxWidth: '70%', paddingHorizontal: 16, paddingVertical: 9, borderRadius: 20, backgroundColor: 'rgba(40,40,46,0.95)' }}>
                <AppText numberOfLines={1} style={{ fontSize: 15 }} color={chatId === PICK_CHAT ? 'rgba(255,255,255,0.75)' : colors.white}>{chatId === PICK_CHAT ? t('msgScreens.chooseWhoNext') : to}</AppText>
              </View>
            ) : null}
            <View style={{ flex: 1 }} />
            <Pressable onPress={() => void send()} disabled={!!busy} accessibilityRole="button"
              accessibilityLabel={chatId === PICK_CHAT ? t('msgScreens.nextChooseChats') : viewOnce && items.length === 1 ? t('msgScreens.sendPhotoViewOnce') : t('msgScreens.sendPhotos', { count: items.length })}
              style={({ pressed }) => ({ width: 56, height: 56, borderRadius: 28, backgroundColor: pressed ? colors.accentHover : colors.accent, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 })}>
              {chatId === PICK_CHAT ? <ArrowRight size={24} color={colors.white} /> : <SendHorizontal size={24} color={colors.white} />}
              {items.length > 1 ? (
                <View style={{ position: 'absolute', top: -4, right: -4, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 11 }} color="#000">{items.length}</AppText>
                </View>
              ) : null}
            </Pressable>
          </View>
          )}
        </KeyboardAvoidingView>
      ) : null}

      <StickerPicker visible={stickers} onPick={addSticker} onMusic={isStatus ? () => setMusicOpen(true) : undefined} onClose={() => setStickers(false)} />
      {isStatus ? (
        <>
          <MusicPicker visible={musicOpen} onClose={() => setMusicOpen(false)} onPick={(m) => { setMusicOpen(false); setMusic(m); }} />
          {current.music && !musicOpen && !busy ? <StatusMusicLoop key={current.key + current.music.uri + current.music.startSec} music={current.music} paused={!focused} /> : null}
          <StatusShareSheet share={share} canPost={!busy} onPost={() => void postAll()} />
          <ConfirmDialog
            visible={!!leave}
            title={t('msgScreens.discardStatus')}
            message={t('msgScreens.discardStatusMsg')}
            confirmLabel={t('msgScreens.discard')}
            onConfirm={() => { const go = leave; setLeave(null); go?.(); }}
            onCancel={() => setLeave(null)}
          />
        </>
      ) : null}
      {!isStatus ? (
        <ConfirmDialog
          visible={!!leave}
          title={t('msgScreens.discardEdits')}
          message={t('msgScreens.discardEditsMsg')}
          confirmLabel={t('msgScreens.discard')}
          onConfirm={() => { const go = leave; setLeave(null); go?.(); }}
          onCancel={() => setLeave(null)}
        />
      ) : null}
      <ConfirmDialog
        visible={!!removeAsk}
        title={t('msgScreens.removeThisPhoto')}
        message={t(items.length > 1 ? 'msgScreens.removePhotoMsgMany' : 'msgScreens.removePhotoMsg')}
        confirmLabel={t('common.remove')}
        onConfirm={() => { const k = removeAsk; setRemoveAsk(null); if (k) remove(k); }}
        onCancel={() => setRemoveAsk(null)}
      />
      {text ? <TextComposer initial={editingText} boxW={box.width} onDone={finishText} onCancel={() => setText(null)} /> : null}
      {busy ? (
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: exporting ? '#000' : 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <ActivityIndicator color={colors.white} size="large" />
          <AppText color={colors.white}>{busy}</AppText>
        </View>
      ) : null}
    </View>
  );
}
